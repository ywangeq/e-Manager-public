// Request samples own cache observations. Roll them up per task before joining
// cumulative evidence, so a task with several samples still contributes once.
export function createOpsModelTokenUsageReader(database) {
  return function summarize({ tenantScope, since = null, until, byDay = false }) {
    return database.prepare(`
      WITH scoped AS (
        SELECT t.task_id, t.employee_id, t.created_at, e.provider, e.model, e.request_count,
               e.input_tokens, e.output_tokens, e.total_tokens, e.request_metrics_json
        FROM execution_tasks t
        JOIN execution_task_runtime_evidence e
          ON t.tenant_scope = e.tenant_scope AND t.task_id = e.task_id
        WHERE t.tenant_scope = ? AND (? IS NULL OR t.created_at >= ?) AND t.created_at <= ?
      ), samples AS (
        SELECT s.task_id, m.value ->> '$.cachedInputTokens' AS cached,
               CASE WHEN json_type(m.value, '$.inputTokens') = 'integer' AND m.value ->> '$.inputTokens' >= 0
                    THEN m.value ->> '$.inputTokens' END AS input
        FROM scoped s, json_each(s.request_metrics_json) m
        WHERE m.value ->> '$.status' = 'received' AND json_type(m.value, '$.cachedInputTokens') = 'integer'
      ), cache AS (
        SELECT task_id, count(*) AS reported, sum(cached) AS cached,
               sum(input) AS pairedInput, sum(CASE WHEN input IS NOT NULL THEN cached END) AS pairedCached,
               count(input) AS paired
        FROM samples WHERE cached >= 0 AND (input IS NULL OR cached <= input)
        GROUP BY task_id
      )
      SELECT ${byDay ? "date(s.created_at, '+8 hours') AS day," : ""} s.employee_id AS employeeId, s.provider, s.model,
             count(*) AS taskCount, count(s.total_tokens) AS reportedTasks,
             sum(s.request_count) AS requestCount, sum(s.input_tokens) AS inputTokens,
             sum(s.output_tokens) AS outputTokens, sum(s.total_tokens) AS totalTokens,
             sum(c.cached) AS cachedInputTokens, coalesce(sum(c.reported), 0) AS cacheReportedRequests,
             sum(c.pairedInput) AS pairedInputTokens, sum(c.pairedCached) AS pairedCachedTokens,
             coalesce(sum(c.paired), 0) AS cachePairedRequests
      FROM scoped s LEFT JOIN cache c ON c.task_id = s.task_id
      GROUP BY ${byDay ? "day," : ""} s.employee_id, s.provider, s.model
    `).all(tenantScope, since, since, until);
  };
}
