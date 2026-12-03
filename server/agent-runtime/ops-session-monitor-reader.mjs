// The Runtime binds conversation input to a transcript entry. Read task metadata only.
// Call evidence is independent of the three nullable usage counters. A generic
// provider_started/completed progress event describes a Runtime turn, not a request.
const modelCalledSql = `CASE
  WHEN e.request_count > 0 THEN 1
  WHEN t.status = 'timed_out' AND t.last_error_code IN (
    'provider_connect_timeout', 'provider_first_semantic_output_timeout',
    'provider_stream_idle_timeout', 'provider_request_total_timeout'
  ) THEN 1
  WHEN t.attempt_count = 0 AND t.started_at IS NULL THEN 0
  WHEN t.attempt_count = 1 AND t.status IN ('blocked', 'failed') AND t.last_error_code IN (
    'material_execution_deferred_c004', 'feishu_route_authorization_revoked',
    'execution_task_identity_revalidation_failed', 'runtime_safe_provenance_source_value_invalid'
  ) THEN 0
  WHEN t.attempt_count = 1 AND t.channel_id = 'feishu' AND t.events_pruned_through_seq = 0
    AND (t.status = 'completed' OR (t.status = 'blocked' AND t.last_error_code = 'tool_target_rejected'))
    AND EXISTS (SELECT 1 FROM execution_operation_receipts r
      WHERE r.tenant_scope = t.tenant_scope AND r.task_id = t.task_id
        AND r.tool_call_id GLOB 'confirmation:*' AND r.status IN ('succeeded','definitive_failed'))
    AND NOT EXISTS (SELECT 1 FROM execution_task_events v
      WHERE v.tenant_scope = t.tenant_scope AND v.task_id = t.task_id AND v.progress_stage = 'provider')
    THEN 0
  ELSE NULL END`;

const failedTaskSql = "status IN ('failed','timed_out','lost')";
const coverageKeys = ["reported", "not_requested", "unreported", "unknown"];

function modelCallState(called) {
  if (called === 1) return "requested";
  if (called === 0) return "not_requested";
  return "unknown";
}

export function createOpsSessionMonitorReader(database) {
  return function read({ tenantScope, employeeId, channelId, provider, basis, since, until,
    sessionRef, offset, limit, reference, view, day, coverage, outcome, scope }) {
    const dateColumn = basis === "submitted" ? "t.created_at" : "t.updated_at";
    const allTasks = scope === "allTasks";
    const conversation = "t.execution_input_kind = 'transcript_entry' AND nullif(t.session_id, '') IS NOT NULL";
    const filters = ["t.tenant_scope = ?", `${dateColumn} <= ?`];
    if (!allTasks) filters.push(conversation);
    const params = [tenantScope, until];
    if (since) { filters.push(`${dateColumn} >= ?`); params.push(since); }
    if (employeeId) { filters.push("t.employee_id = ?"); params.push(employeeId); }
    if (channelId) { filters.push("t.channel_id = ?"); params.push(channelId); }
    if (provider !== null) { filters.push("e.provider = ?"); params.push(provider); }
    const from = `FROM execution_tasks t LEFT JOIN execution_task_runtime_evidence e
      ON e.tenant_scope = t.tenant_scope AND e.task_id = t.task_id WHERE ${filters.join(" AND ")}`;
    const cohort = `WITH measured AS (
      SELECT t.employee_id, t.channel_id, CASE WHEN ${conversation} THEN t.session_id END AS session_id, t.task_id, t.status, t.enqueue_seq,
        t.created_at, t.updated_at, t.started_at, t.finished_at, e.provider, e.model,
        e.total_tokens, e.input_tokens, e.output_tokens, e.request_count, ${modelCalledSql} AS called,
        date(${dateColumn}, '+8 hours') AS day
      ${from}
    ), cohort AS (
      SELECT *, CASE WHEN total_tokens IS NOT NULL THEN 'reported' WHEN called = 0 THEN 'not_requested'
        WHEN called = 1 THEN 'unreported' ELSE 'unknown' END AS coverage FROM measured
    )`;
    if (view === "overview") {
      // A session may have multiple tasks on a day and may span several calendar days.
      const rows = database.prepare(`${cohort}, session_days AS (
        SELECT *, row_number() OVER (PARTITION BY day, employee_id, channel_id, session_id) AS sessionRow
        FROM cohort
      ) SELECT day, sum(sessionRow = 1 AND session_id IS NOT NULL) AS sessions, count(*) AS tasks, sum(${failedTaskSql}) AS failed,
        ${coverageKeys.map((key) => `sum(coverage = '${key}') AS ${key},
          sum(coverage = '${key}' AND ${failedTaskSql}) AS failed_${key}`).join(", ")}
        FROM session_days GROUP BY day ORDER BY day`).all(...params);
      const daily = rows.map(({ day, sessions, tasks, failed, ...counts }) => ({
        day, sessions, tasks, failed,
        ...Object.fromEntries(coverageKeys.map((key) => [key, counts[key]])),
        failedCoverage: Object.fromEntries(coverageKeys.map((key) => [key, counts["failed_" + key]])),
      }));
      return { daily, since: since ?? null, until };
    }
    const selection = outcome === "failed" ? [failedTaskSql] : [];
    if (day) { selection.push("day = ?"); params.push(day); }
    if (coverage) { selection.push("coverage = ?"); params.push(coverage); }
    const selected = `FROM cohort${selection.length ? " WHERE " + selection.join(" AND ") : ""}`;
    const refFor = (id, employee, channel) => reference(["session", tenantScope, employee, channel, id]);

    if (sessionRef || view === "standalone") {
      let detailClause = "session_id IS NULL";
      const detailParams = [...params];
      if (sessionRef) {
        const groups = database.prepare(`${cohort} SELECT DISTINCT session_id ${selected}`).iterate(...params);
        let sessionId;
        for (const group of groups) {
          if (group.session_id && refFor(group.session_id, employeeId, channelId) === sessionRef) {
            sessionId = group.session_id;
            break;
          }
        }
        if (!sessionId) return null;
        detailClause = "session_id = ?";
        detailParams.push(sessionId);
      }
      const rows = database.prepare(`${cohort} SELECT task_id, status, created_at AS createdAt,
        started_at AS startedAt, finished_at AS finishedAt, provider, model,
        called, request_count AS requestCount, input_tokens AS inputTokens,
        output_tokens AS outputTokens, total_tokens AS totalTokens
        ${selected} ${selection.length ? "AND" : "WHERE"} ${detailClause} ORDER BY created_at DESC, enqueue_seq DESC LIMIT ? OFFSET ?`)
        .all(...detailParams, limit + 1, offset);
      const tasks = rows.slice(0, limit).map(({ task_id, called, ...task }) => ({
        ...task, modelCallState: modelCallState(called), taskRef: reference(["session-task", tenantScope, task_id]),
      }));
      return { tasks, hasMore: rows.length > limit };
    }

    const sessionGroups = `${cohort}, ranked AS (
      SELECT *, row_number() OVER (PARTITION BY employee_id, channel_id, session_id ORDER BY updated_at DESC, enqueue_seq DESC) AS recent
      ${selected}
    ), sessions AS (
      SELECT session_id, employee_id AS employeeId, channel_id AS channelId, max(updated_at) AS lastActivityAt,
        max(CASE WHEN recent = 1 THEN status END) AS latestStatus, count(*) AS taskCount,
        sum(status = 'running') AS runningTasks, sum(status IN ('waiting','queued')) AS waitingTasks,
        sum(${failedTaskSql}) AS failedTasks, count(total_tokens) AS reportedTasks,
        sum(coverage = 'unreported') AS unreportedTasks, sum(coverage = 'unknown') AS unknownTasks,
        sum(request_count) AS requestCount, sum(total_tokens) AS totalTokens,
        CASE WHEN count(called) = count(*) THEN max(called) END AS called
      FROM ranked GROUP BY employee_id, channel_id, session_id
    ), counted AS (SELECT *, count(session_id) OVER () AS matched, sum(taskCount) OVER () AS matchedTasks, sum(${allTasks ? "runningTasks" : "runningTasks > 0"}) OVER () AS runningSessions,
      sum(${allTasks ? "waitingTasks" : "waitingTasks > 0"}) OVER () AS waitingSessions, sum(${allTasks ? "failedTasks" : "failedTasks > 0"}) OVER () AS failedSessions
      FROM sessions)`;
    const grouped = view === "employees";
    const projection = grouped ? `SELECT employeeId, max(lastActivityAt) AS lastActivityAt, count(session_id) AS sessionCount,
      ${allTasks ? "sum(CASE WHEN session_id IS NULL THEN taskCount ELSE 0 END) AS standaloneTasks," : ""}
      sum(taskCount) AS taskCount, sum(totalTokens) AS totalTokens, sum(reportedTasks) AS reportedTasks,
      sum(unreportedTasks) AS unreportedTasks, sum(unknownTasks) AS unknownTasks,
      CASE WHEN count(called) = count(*) THEN max(called) END AS called,
      max(matched) AS matched, max(matchedTasks) AS matchedTasks, max(runningSessions) AS runningSessions,
      max(waitingSessions) AS waitingSessions, max(failedSessions) AS failedSessions, count(*) OVER () AS employeeCount
      FROM counted GROUP BY employeeId ORDER BY lastActivityAt DESC, employeeId`
      : "SELECT * FROM counted ORDER BY lastActivityAt DESC, employeeId, channelId, session_id";
    const rows = database.prepare(`${sessionGroups} ${projection} LIMIT ? OFFSET ?`)
      .all(...params, limit + 1, offset);
    const first = rows[0];
    const counts = first ? { matched: first.matched, tasks: first.matchedTasks, running: first.runningSessions,
      waiting: first.waitingSessions, withFailures: first.failedSessions } : null;
    const items = rows.slice(0, limit).map(({ session_id, called, matched, matchedTasks, runningSessions,
      waitingSessions, failedSessions, employeeCount, ...row }) => ({
      ...row, modelCallState: modelCallState(called),
      ...(grouped ? {} : { sessionRef: session_id ? refFor(session_id, row.employeeId, row.channelId) : null }),
    }));
    if (grouped) return { employees: items, employeeCount: first?.employeeCount ?? 0, counts, hasMore: rows.length > limit };
    return { [allTasks ? "activities" : "sessions"]: items, counts, hasMore: rows.length > limit };
  };
}
