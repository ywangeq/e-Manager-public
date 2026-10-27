// Canonical execution outcomes own the score; governance and cancellation are
// separate counts. Summing counts first gives a task-weighted overall score.
export function runtimeTaskHealth(tasks = {}, status = "ready") {
  const succeeded = tasks.succeeded || 0;
  const failed = tasks.failed || 0;
  const evaluated = succeeded + failed;
  const failureRate = evaluated ? failed / evaluated : null;
  const deduction = evaluated ? Math.round(failureRate * 1000) / 10 : null;
  const score = status === "ready" && evaluated ? Math.round((100 - deduction) * 10) / 10 : null;
  let label = "暂无评分", riskLevel = "watch";
  if (status === "error") { label = "评分读取失败"; riskLevel = "danger"; }
  else if (status !== "ready") label = "评分读取中";
  else if (score !== null) {
    label = score >= 90 ? "稳定" : score >= 75 ? "观察" : "需介入";
    riskLevel = score >= 90 ? "stable" : score >= 75 ? "watch" : "danger";
  }
  return { succeeded, failed, evaluated, failureRate, deduction, score, label, riskLevel, ready: status === "ready" };
}

export function aggregateRuntimeSummaries(summaries = []) {
  const byEmployee = new Map();
  for (const summary of summaries) {
    const current = byEmployee.get(summary.employeeId) || {
      employeeId: summary.employeeId, taskCount: 0, completedCount: 0,
      failedCount: 0, blockedCount: 0, canceledCount: 0, activeCount: 0, latestTaskAt: "",
    };
    for (const key of ["taskCount", "completedCount", "failedCount", "blockedCount", "canceledCount", "activeCount"]) {
      current[key] += summary[key] || 0;
    }
    if (!current.latestTaskAt || summary.latestTaskAt > current.latestTaskAt) current.latestTaskAt = summary.latestTaskAt;
    byEmployee.set(summary.employeeId, current);
  }
  return byEmployee;
}

export function runtimeObservationEmployees(employees = [], summaries = []) {
  const byId = new Map(employees.map((employee) => [employee.id, employee]));
  for (const summary of summaries) {
    if (!byId.has(summary.employeeId)) byId.set(summary.employeeId, { id: summary.employeeId, name: "目录未匹配员工" });
  }
  return [...byId.values()];
}
