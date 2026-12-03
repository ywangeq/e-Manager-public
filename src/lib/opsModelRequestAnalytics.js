import { opsSeriesColors } from "./opsTaskAnalytics.js";

export function buildModelRequestTrendSeries(rows = [], metric, names = new Map()) {
  const dates = [...new Set(rows.map((row) => row.date))].sort();
  const employees = new Map();
  for (const row of rows) {
    if (!employees.has(row.employeeId)) employees.set(row.employeeId, new Map());
    employees.get(row.employeeId).set(row.date, row);
  }
  return [...employees].filter(([, days]) => [...days.values()].some((day) => day.requestCount > 0))
    .sort(([a, daysA], [b, daysB]) => Math.max(...[...daysB.values()].map((day) => day.requestMax)) - Math.max(...[...daysA.values()].map((day) => day.requestMax)) || a.localeCompare(b))
    .slice(0, 12).map(([id, days], index) => ({ id, label: names.get(id) || id,
      color: opsSeriesColors[index], values: dates.map((date) => days.get(date)?.[metric] ?? null),
    }));
}

function tokenUsageTotals() {
  return { taskCount: 0, reportedTasks: 0, requestCount: 0, totalTokens: null, inputTokens: null, outputTokens: null,
    cachedInputTokens: null, cacheReportedRequests: 0, pairedInputTokens: null, pairedCachedTokens: null, cachePairedRequests: 0 };
}

function addTokenUsage(target, row) {
  for (const field of ["taskCount", "reportedTasks", "requestCount", "cacheReportedRequests", "cachePairedRequests"]) target[field] += row[field] ?? 0;
  for (const field of ["totalTokens", "inputTokens", "outputTokens", "cachedInputTokens", "pairedInputTokens", "pairedCachedTokens"]) {
    if (row[field] != null) target[field] = (target[field] ?? 0) + row[field];
  }
}

export function summarizeTokenUsage(rows, selectedProvider = null) {
  const totals = tokenUsageTotals();
  const employees = new Map();
  const daily = new Map();
  const models = new Map();
  const providers = new Map();
  for (const row of rows) {
    if (selectedProvider !== null && row.provider !== selectedProvider) continue;
    const modelKey = JSON.stringify([row.provider, row.model]);
    if (!models.has(modelKey)) models.set(modelKey, { ...tokenUsageTotals(), provider: row.provider, model: row.model });
    if (!employees.has(row.employeeId)) employees.set(row.employeeId, { ...tokenUsageTotals(), employeeId: row.employeeId });
    if (!providers.has(row.provider)) providers.set(row.provider, { ...tokenUsageTotals(), provider: row.provider });
    addTokenUsage(providers.get(row.provider), row);
    addTokenUsage(totals, row);
    if (row.day) {
      if (!daily.has(row.day)) daily.set(row.day, tokenUsageTotals());
      addTokenUsage(daily.get(row.day), row);
    }
    addTokenUsage(models.get(modelKey), row);
    addTokenUsage(employees.get(row.employeeId), row);
  }
  const descending = (a, b) => (b.totalTokens ?? -1) - (a.totalTokens ?? -1);
  return {
    totals, daily,
    providers: [...providers.values()].sort((a, b) => descending(a, b) || a.provider.localeCompare(b.provider)),
    models: [...models.values()].sort((a, b) => descending(a, b) || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model)),
    employees: [...employees.values()].sort((a, b) => descending(a, b) || a.employeeId.localeCompare(b.employeeId)),
  };
}
