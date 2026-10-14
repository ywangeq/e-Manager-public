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
