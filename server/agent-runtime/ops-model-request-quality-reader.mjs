import { nearestRank } from "./ops-incident-diagnosis-sqlite-store.mjs";

const evidenceScope = `
  FROM execution_task_runtime_evidence e
  JOIN execution_tasks t ON e.tenant_scope = t.tenant_scope AND e.task_id = t.task_id
  WHERE e.tenant_scope = ? AND (? IS NULL OR t.created_at >= ?) AND t.created_at <= ?
    AND (? IS NULL OR e.provider = ?) AND (? IS NULL OR e.model = ?)`;

const validDuration = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function createOpsModelRequestQualityReader(db) {
  return function read({ tenantScope, since = null, until, provider = null, model = null,
    groupBy = "provider", view = "summary", offset = 0, limit = 50 }) {
    const params = [tenantScope, since, since, until, provider, provider, model, model];
    if (view === "failures") {
      const rows = db.prepare(`
        WITH scoped AS (SELECT t.task_id, t.employee_id, t.created_at, e.model, e.request_metrics_json ${evidenceScope})
        SELECT employee_id AS employeeId, model, created_at AS submittedAt,
               m.value ->> '$.startedAt' AS startedAt, m.value ->> '$.sequence' AS sequence,
               m.value ->> '$.durationMs' AS durationMs
        FROM scoped, json_each(request_metrics_json) m
        WHERE m.value ->> '$.status' = 'failed'
        ORDER BY coalesce(startedAt, created_at) DESC, task_id, m.key
        LIMIT ? OFFSET ?
      `).all(...params, limit + 1, offset);
      return { failures: rows.slice(0, limit).map((row) => ({ ...row, durationMs: validDuration(row.durationMs) })),
        offset, limit, hasMore: rows.length > limit };
    }
    const groups = new Map();
    for (const row of db.prepare(`SELECT e.provider, e.model, e.request_count, e.request_metrics_json ${evidenceScope}`).iterate(...params)) {
      const modelName = groupBy === "model" ? row.model : null;
      const key = JSON.stringify([row.provider, modelName]);
      if (!groups.has(key)) groups.set(key, { provider: row.provider, model: modelName, requestCount: 0, received: 0, failed: 0, durations: [] });
      const group = groups.get(key);
      group.requestCount += row.request_count;
      for (const sample of JSON.parse(row.request_metrics_json || "[]")) {
        if (sample.status !== "received" && sample.status !== "failed") continue;
        group[sample.status] += 1;
        if (validDuration(sample.durationMs) !== null) group.durations.push(sample.durationMs);
      }
    }
    const rows = [...groups.values()].map(({ durations, ...group }) => {
      durations.sort((a, b) => a - b);
      return { ...group, durationCount: durations.length, p95Ms: nearestRank(durations, 0.95) };
    }).sort((a, b) => (b.p95Ms ?? -1) - (a.p95Ms ?? -1) || a.provider.localeCompare(b.provider) || (a.model || "").localeCompare(b.model || ""));
    return { rows };
  };
}
