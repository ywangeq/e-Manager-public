import { normalizeExecutionTaskSubmission, executionTaskError, normalizedExecutionTaskNow, requiredExecutionTaskToken } from "./runtime-task-contract-v1.mjs";
import { isSameImmutableSubmission, assertSubmissionMatchesScheduleCancellationFence, runtimeTaskListOrder } from "./runtime-task-sqlite-lifecycle-support.mjs";
import { rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";
import { boundedPositiveInteger, boundedNonNegativeInteger } from "./runtime-task-sqlite-common-support.mjs";
import { readRuntimeSafeProvenanceForTasks, readRuntimeSafeProvenanceState } from "./runtime-safe-provenance-sqlite-store.mjs";
import { readRuntimeToolEfficiencyForTasks, readRuntimeToolEfficiencyState } from "./runtime-tool-efficiency-sqlite-store.mjs";
import { rowToTask } from "./sqlite-runtime-task-row-codecs.mjs";
import { listCurrentUserRuntimeTaskRows, reorderCurrentUserRuntimeTaskRows } from "./current-user-runtime-task-queue-sqlite-store.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteSubmission({ database, readScheduleCancellationFence, readScheduleCancellationFenceBySubmissionKey, appendStateEventInTransaction, readRuntimeEvidenceForTaskIds, readRuntimeActivitiesForTaskIds, efficiencyFingerprintKey, goalBindingAdmissionSql, readRuntimeEvidenceRow, readRuntimeActivityState }) {

  function assertSubmissionCompatible(value, { now = new Date() } = {}) {
    const submission = normalizeExecutionTaskSubmission(value, { now });
    const existing = readBySubmissionKey(submission.tenantScope, submission.submissionScope, submission.idempotencyKey) ||
      readByTaskId(submission.taskId, submission.tenantScope);
    if (existing && !isSameImmutableSubmission(existing, submission)) {
      throw executionTaskError(
        "execution_task_idempotency_conflict",
        "the execution task identity already belongs to a different immutable submission",
      );
    }
    return existing;
  }

  function submitOrGet(...args) {
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = submitOrGetInTransaction(...args);
      database.exec("COMMIT");
      return result;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function submitOrGetInTransaction(value, { now = new Date() } = {}) {
    const submission = normalizeExecutionTaskSubmission(value, { now });
    const nowIso = normalizedExecutionTaskNow(now);
    try {
      const existing = readBySubmissionKey(
        submission.tenantScope,
        submission.submissionScope,
        submission.idempotencyKey,
      );
      if (existing) {
        if (!isSameImmutableSubmission(existing, submission)) {
          throw executionTaskError(
            "execution_task_idempotency_conflict",
            "the execution task submission key was already used for a different immutable submission",
          );
        }
        return Object.freeze({ created: false, task: existing });
      }
      const taskCancellationFence = readScheduleCancellationFence(
        submission.tenantScope,
        submission.taskId,
      );
      const submissionCancellationFence = readScheduleCancellationFenceBySubmissionKey(
        submission.tenantScope,
        submission.submissionScope,
        submission.idempotencyKey,
      );
      if (taskCancellationFence && submissionCancellationFence &&
        taskCancellationFence.task_id !== submissionCancellationFence.task_id) {
        throw executionTaskError(
          "execution_task_schedule_cancel_fence_conflict",
          "Schedule cancellation task and submission identities resolve to different fences",
        );
      }
      const cancellationFence = taskCancellationFence || submissionCancellationFence;
      if (cancellationFence) assertSubmissionMatchesScheduleCancellationFence(submission, cancellationFence);
      const fenced = Boolean(cancellationFence);
      database.prepare(`
        INSERT INTO execution_tasks (
          task_id, contract_version, revision,
          tenant_scope, actor_issuer, actor_subject_digest,
          employee_id, employee_version, session_id,
          source_system_id, channel_id, task_type,
          submission_scope, idempotency_key, input_digest,
          execution_input_kind, execution_input_ref_id, workspace_ref,
          priority, queue_order, status, wait_reason_code, available_at,
          attempt_count, recovery_count, max_recoveries,
          execution_deadline_at, timeout_policy_version,
          timeout_connect_ms, timeout_first_output_ms, timeout_stream_idle_ms,
          timeout_request_total_ms, timeout_task_total_ms, fencing_token,
          created_at, queued_at, finished_at, updated_at, last_error_code
        ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0,
          ?, ?, ?, 0, 0, ?, NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
      `).run(
        submission.taskId,
        submission.contractVersion,
        submission.tenantScope,
        submission.actorIssuer,
        submission.actorSubjectDigest,
        submission.employeeId,
        submission.employeeVersion,
        submission.sessionId,
        submission.sourceSystemId,
        submission.channelId,
        submission.taskType,
        submission.submissionScope,
        submission.idempotencyKey,
        submission.inputDigest,
        submission.executionInputRef.kind,
        submission.executionInputRef.refId,
        submission.workspaceRef,
        submission.priority,
        fenced ? "canceled" : "queued",
        fenced ? null : "awaiting_worker",
        submission.availableAt,
        submission.maxRecoveries,
        submission.providerTimeoutPolicy.policyVersion,
        submission.providerTimeoutPolicy.connectMs,
        submission.providerTimeoutPolicy.firstSemanticOutputMs,
        submission.providerTimeoutPolicy.streamIdleMs,
        submission.providerTimeoutPolicy.requestTotalMs,
        submission.providerTimeoutPolicy.taskExecutionTotalMs,
        submission.createdAt,
        submission.createdAt,
        fenced ? nowIso : null,
        fenced ? nowIso : submission.createdAt,
        fenced ? "schedule_task_cancellation_fenced" : null,
      );
      const queued = database.prepare(`
        UPDATE execution_tasks SET queue_order = enqueue_seq
        WHERE tenant_scope = ? AND task_id = ? AND queue_order = 0
      `).run(submission.tenantScope, submission.taskId);
      if (queued.changes !== 1) {
        throw executionTaskError(
          "runtime_task_queue_order_conflict",
          "execution task queue order could not bind to its canonical enqueue sequence",
        );
      }
      appendStateEventInTransaction(readByTaskId(submission.taskId, submission.tenantScope), {
        code: fenced ? "task_canceled" : "task_submitted",
      });
      const task = readByTaskId(submission.taskId, submission.tenantScope);
      return Object.freeze({ created: true, task });
    } catch (error) {
      if (String(error?.message || "").includes("execution_tasks.task_id")) {
        throw executionTaskError("execution_task_id_conflict", "execution taskId already exists");
      }
      throw error;
    }
  }

  function get(taskId, { tenantScope } = {}) {
    return readByTaskId(
      requiredExecutionTaskToken(taskId, "taskId", 128),
      requiredExecutionTaskToken(tenantScope, "tenantScope", 160),
    );
  }

  function list({ tenantScope, employeeId = null, employeeIds = null, status = null, order = "queue", limit = 100, offset = 0 } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    if (employeeId !== null && employeeIds !== null) throw executionTaskError("execution_task_employee_filter_conflict");
    const safeEmployeeIds = employeeIds === null
      ? employeeId === null ? null : [requiredExecutionTaskToken(employeeId, "employeeId", 160)]
      : Array.from(new Set((Array.isArray(employeeIds) ? employeeIds : []).map((value) =>
        requiredExecutionTaskToken(value, "employeeId", 160)
      )));
    if (safeEmployeeIds !== null && safeEmployeeIds.length === 0) throw executionTaskError("execution_task_employee_filter_empty");
    const safeStatus = status === null ? null : requiredExecutionTaskToken(status, "status", 40);
    const orderBy = runtimeTaskListOrder(order);
    const safeLimit = boundedPositiveInteger(limit, "limit", 1, 500);
    const safeOffset = boundedNonNegativeInteger(offset, "offset", 10_000);
    const employeeClause = safeEmployeeIds === null
      ? ""
      : `AND employee_id IN (${safeEmployeeIds.map(() => "?").join(", ")})`;
    const rows = database.prepare(`
      SELECT *
      FROM execution_tasks
      WHERE tenant_scope = ?
        ${employeeClause}
        AND (? IS NULL OR status = ?)
      ORDER BY ${orderBy}
      LIMIT ?
      OFFSET ?
    `).all(
      safeTenantScope,
      ...(safeEmployeeIds || []),
      safeStatus,
      safeStatus,
      safeLimit,
      safeOffset,
    );
    const evidenceByTask = readRuntimeEvidenceForTaskIds(
      safeTenantScope,
      rows.map((row) => row.task_id),
    );
    const activitiesByTask = readRuntimeActivitiesForTaskIds(
      safeTenantScope,
      rows.map((row) => row.task_id),
    );
    const provenanceByTask = readRuntimeSafeProvenanceForTasks(database, rows);
    const efficiencyByTask = readRuntimeToolEfficiencyForTasks(database, rows, {
      fingerprintKey: efficiencyFingerprintKey,
    });
    return rows.map((row) => rowToTask(
      row,
      evidenceByTask.get(row.task_id) || null,
      activitiesByTask.get(row.task_id) || null,
      provenanceByTask.get(row.task_id) || null,
      efficiencyByTask.get(row.task_id) || null,
    ));
  }

  function listByActor({
    tenantScope,
    actorIssuer,
    actorSubjectDigest,
    employeeIds = null,
    statuses = null,
    excludedTaskTypes = [],
    order = "queue",
    limit = 100,
  } = {}) {
    const rows = listCurrentUserRuntimeTaskRows(database, {
      tenantScope,
      actorIssuer,
      actorSubjectDigest,
      employeeIds,
      statuses,
      excludedTaskTypes,
      order,
      limit,
    });
    const evidenceByTask = readRuntimeEvidenceForTaskIds(tenantScope, rows.map((row) => row.task_id));
    const activitiesByTask = readRuntimeActivitiesForTaskIds(tenantScope, rows.map((row) => row.task_id));
    const provenanceByTask = readRuntimeSafeProvenanceForTasks(database, rows);
    const efficiencyByTask = readRuntimeToolEfficiencyForTasks(database, rows, {
      fingerprintKey: efficiencyFingerprintKey,
    });
    return rows.map((row) => rowToTask(
      row,
      evidenceByTask.get(row.task_id) || null,
      activitiesByTask.get(row.task_id) || null,
      provenanceByTask.get(row.task_id) || null,
      efficiencyByTask.get(row.task_id) || null,
    ));
  }

  function reorderQueuedByActor({
    tenantScope,
    actorIssuer,
    actorSubjectDigest,
    employeeId,
    employeeIds = null,
    expectedRevision,
    orderedTaskIds,
  } = {}) {
    const result = reorderCurrentUserRuntimeTaskRows(database, {
      tenantScope,
      actorIssuer,
      actorSubjectDigest,
      employeeId,
      employeeIds,
      expectedRevision,
      orderedTaskIds,
    });
    return Object.freeze({
      changed: result.changed,
      revision: result.revision,
      tasks: Object.freeze(result.rows.map((row) => rowToTask(row))),
    });
  }

  function summarizeUsageByEmployee({ tenantScope, employeeId = null } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeEmployeeId = employeeId === null
      ? null
      : requiredExecutionTaskToken(employeeId, "employeeId", 160);
    return database.prepare(`
      SELECT
        employee_id,
        COUNT(*) AS total_tasks,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_tasks,
        SUM(CASE WHEN status = 'completed' AND channel_id = 'trigger' THEN 1 ELSE 0 END) AS trigger_completed_tasks,
        SUM(CASE WHEN status = 'completed' AND channel_id <> 'trigger' THEN 1 ELSE 0 END) AS non_trigger_completed_tasks,
        MAX(updated_at) AS updated_at
      FROM execution_tasks
      WHERE tenant_scope = ?
        AND (? IS NULL OR employee_id = ?)
      GROUP BY employee_id
      ORDER BY employee_id ASC
    `).all(safeTenantScope, safeEmployeeId, safeEmployeeId).map((row) => Object.freeze({
      employeeId: row.employee_id,
      totalTasks: Number(row.total_tasks || 0),
      completedTasks: Number(row.completed_tasks || 0),
      triggerCompletedTasks: Number(row.trigger_completed_tasks || 0),
      nonTriggerCompletedTasks: Number(row.non_trigger_completed_tasks || 0),
      updatedAt: row.updated_at || "",
    }));
  }

  function peekNextQueued({ tenantScope, employeeId } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeEmployeeId = requiredExecutionTaskToken(employeeId, "employeeId", 160);
    const row = database.prepare(`
      SELECT *
      FROM execution_tasks
      WHERE tenant_scope = ? AND employee_id = ? AND status = 'queued'
        ${goalBindingAdmissionSql}
      ORDER BY queue_order ASC, enqueue_seq ASC
      LIMIT 1
    `).get(safeTenantScope, safeEmployeeId);
    return row ? rowToTask(row) : null;
  }

  function readByTaskId(taskId, tenantScope) {
    const row = database.prepare(`
      SELECT * FROM execution_tasks WHERE tenant_scope = ? AND task_id = ?
    `).get(tenantScope, taskId);
    return row ? rowToTask(
      row,
      readRuntimeEvidenceRow(tenantScope, taskId),
      readRuntimeActivityState(tenantScope, taskId),
      readRuntimeSafeProvenanceState(database, row),
      readRuntimeToolEfficiencyState(database, row, { fingerprintKey: efficiencyFingerprintKey }),
    ) : null;
  }

  function readBySubmissionKey(tenantScope, submissionScope, idempotencyKey) {
    const row = database.prepare(`
      SELECT * FROM execution_tasks
      WHERE tenant_scope = ? AND submission_scope = ? AND idempotency_key = ?
    `).get(tenantScope, submissionScope, idempotencyKey);
    return row ? rowToTask(
      row,
      readRuntimeEvidenceRow(tenantScope, row.task_id),
      readRuntimeActivityState(tenantScope, row.task_id),
      readRuntimeSafeProvenanceState(database, row),
      readRuntimeToolEfficiencyState(database, row, { fingerprintKey: efficiencyFingerprintKey }),
    ) : null;
  }

  return { assertSubmissionCompatible, submitOrGet, submitOrGetInTransaction, get, list, listByActor, reorderQueuedByActor, summarizeUsageByEmployee, peekNextQueued, readByTaskId, readBySubmissionKey };
}
