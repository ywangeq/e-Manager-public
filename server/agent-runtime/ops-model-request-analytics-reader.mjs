import { opsAnalyticsWindow } from "./ops-task-analytics-reader.mjs";

const DAY_MS = 86_400_000;
const OFFSET_MS = 8 * 3_600_000;
const dateKey = (ms) => new Date(ms + OFFSET_MS).toISOString().slice(0, 10);
const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// Numeric, tenant-scoped projection of the existing canonical request evidence.
// Legacy timestamps are resolved here, never written over the original evidence.
export function createOpsModelRequestAnalyticsReader(database) {
  return function summarize({ tenantScope, days = 7, endDate = "", employeeId = "", windowMinutes = 5, asOf } = {}) {
    const window = opsAnalyticsWindow({ days, endDate, asOf });
    if (![5, 10].includes(Number(windowMinutes))) throw new Error("ops_model_window_invalid");
    const intervalMs = Number(windowMinutes) * 60_000;
    const since = Date.parse(window.since), until = Date.parse(window.until);
    const employees = new Map();
    let unavailableTimeCount = 0;
    const makeDays = () => new Map(window.dates.map((date) => {
      const start = Date.parse(`${date}T00:00:00+08:00`);
      const bucketCount = Math.min(DAY_MS / intervalMs, Math.floor((until - start) / intervalMs) + 1);
      return [date, { start, buckets: Array.from({ length: Math.max(0, bucketCount) }, () => ({ requests: 0, inputSum: 0, inputSamples: 0, estimated: 0 })) }];
    }));
    const totals = makeDays();
    function employee(id) {
      if (!employees.has(id)) employees.set(id, makeDays());
      return employees.get(id);
    }
    function record(id, ms, requests, inputTokens, estimated) {
      if (!Number.isFinite(ms)) { unavailableTimeCount += requests; return; }
      if (ms < since || ms > until) return;
      for (const day of [employee(id).get(dateKey(ms)), totals.get(dateKey(ms))]) {
        const bucket = day.buckets[Math.floor((ms - day.start) / intervalMs)];
        bucket.requests += requests;
        bucket.estimated += estimated ? requests : 0;
        if (Number.isSafeInteger(inputTokens) && inputTokens >= 0) {
          bucket.inputSum += inputTokens;
          bucket.inputSamples += 1;
        }
      }
    }
    const rows = database.prepare(`
      SELECT t.employee_id, t.created_at, e.request_count, e.request_metrics_json
      FROM execution_task_runtime_evidence e
      JOIN execution_tasks t ON t.task_id = e.task_id AND t.tenant_scope = e.tenant_scope
      WHERE e.tenant_scope = ? AND (? = '' OR t.employee_id = ?)
        AND t.created_at <= ? AND e.updated_at >= ?
    `).iterate(tenantScope, employeeId, employeeId, window.until, window.since);
    for (const row of rows) {
      const metrics = JSON.parse(row.request_metrics_json || "[]");
      if (!Array.isArray(metrics)) throw new Error("ops_model_evidence_invalid");
      const submitted = Date.parse(row.created_at);
      employee(row.employee_id);
      for (const metric of metrics) {
        const estimated = !Object.hasOwn(metric, "startedAt");
        record(row.employee_id, estimated ? submitted : Date.parse(metric.startedAt), 1, metric.inputTokens, estimated);
      }
      // Older tasks retained only 32 samples. Restore their known request count,
      // but never invent input Token samples for discarded calls.
      const missing = Math.max(0, row.request_count - metrics.length);
      if (missing) record(row.employee_id, submitted, missing, null, true);
    }
    const daily = [], dailyTotals = [];
    for (const [id, dates] of [...[...employees].sort(([a], [b]) => a.localeCompare(b)), [null, totals]]) {
      for (const [date, day] of dates) {
        const counts = day.buckets.map((bucket) => bucket.requests);
        const context = day.buckets.flatMap((bucket, index) => bucket.inputSamples ? [{ value: bucket.inputSum / bucket.inputSamples, index }] : []);
        const requestMax = Math.max(0, ...counts);
        const inputAverageMax = context.length ? Math.max(...context.map((item) => item.value)) : null;
        const requestPeakIndex = requestMax ? counts.indexOf(requestMax) : -1;
        const contextPeakIndex = context.find((item) => item.value === inputAverageMax)?.index ?? -1;
        const interval = (index) => index < 0 ? null : {
          start: new Date(day.start + index * intervalMs).toISOString(),
          end: new Date(Math.min(day.start + (index + 1) * intervalMs, until + 1)).toISOString(),
        };
        (id === null ? dailyTotals : daily).push({ ...(id === null ? {} : { employeeId: id }), date, requestCount: counts.reduce((sum, n) => sum + n, 0),
          requestMax, requestMedian: median(counts.filter((count) => count > 0)), requestPeak: interval(requestPeakIndex),
          inputAverageMax, inputAverageMedian: median(context.map((item) => item.value)), inputAveragePeak: interval(contextPeakIndex),
          windowCount: counts.length, activeWindowCount: counts.filter((count) => count > 0).length, contextWindowCount: context.length,
          tokenSampleCount: day.buckets.reduce((sum, bucket) => sum + bucket.inputSamples, 0),
          estimatedRequestCount: day.buckets.reduce((sum, bucket) => sum + bucket.estimated, 0),
        });
      }
    }
    return { contractVersion: "ops-model-request-analytics.v1", daily, dailyTotals,
      coverage: { ...window, dates: undefined, windowMinutes: Number(windowMinutes), employeeId,
        authority: "execution_task_runtime_evidence", unavailableTimeCount,
        historicalTimeSource: "task_created_at_estimate", contextMetric: "window_mean_input_tokens", requestMedianScope: "active_windows",
        retainedRecordsOnly: true,
      },
    };
  };
}
