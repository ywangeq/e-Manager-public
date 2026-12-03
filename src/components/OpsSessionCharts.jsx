import { useId, useMemo } from "react";
import { Check, ListFilter } from "lucide-react";
import { opsCalendarDays } from "../lib/opsCalendarDays";
import OpsInteractiveChart from "./OpsInteractiveChart";

const activityColor = "#4275be";

export const coverageLabels = {
  reported: "有用量", not_requested: "未调用", unreported: "用量未上报", unknown: "未知",
};

export default function OpsSessionCharts({ data, basis, day, coverage, outcome, onDay, onCoverage, onOutcome, onTaskDay }) {
  const group = useId();
  const dates = useMemo(() => opsCalendarDays(data.daily.map((row) => row.day), data.since, data.until), [data]);
  const rows = useMemo(() => {
    const byDay = new Map(data.daily.map((row) => [row.day, row]));
    return dates.map((date) => byDay.get(date) ?? { sessions: 0, tasks: 0, failed: 0 });
  }, [dates, data]);
  const selectableDates = day && !dates.includes(day) ? [day, ...dates] : dates;
  const range = useMemo(() => ({ startDate: dates[0], endDate: dates.at(-1) }), [dates]);
  const sessions = useMemo(() => [{ name: "有任务的会话", type: "line", color: activityColor, areaStyle: { opacity: 0.09 },
    smooth: false, data: rows.map((r) => r.sessions) }], [rows]);
  const tasks = useMemo(() => [
    { name: "其他任务", type: "bar", stack: "tasks", color: activityColor, data: rows.map((r) => r.tasks - r.failed) },
    { id: "failed", name: "失败任务", type: "bar", stack: "tasks", color: "#ca5147", data: rows.map((r) => r.failed) },
  ], [rows]);
  const source = day ? data.daily.filter((row) => row.day === day) : data.daily;
  const failedOnly = outcome === "failed";
  const FilterIcon = failedOnly ? Check : ListFilter;
  const coverageRows = failedOnly ? source.map((row) => row.failedCoverage) : source;
  const counts = Object.fromEntries(Object.keys(coverageLabels).map((key) => [key, coverageRows.reduce((n, row) => n + row[key], 0)]));
  const total = source.reduce((n, row) => n + (failedOnly ? row.failed : row.tasks), 0);
  return <section className="ops-session-charts" aria-label="会话统计图表">
    <div className="ops-analytics-toolbar"><h3>活动趋势</h3>
      <label className="ops-analytics-filters">按{basis === "submitted" ? "任务提交日" : "任务最近活动日"}
        <select aria-label="筛选日期" value={day} onChange={(e) => onDay(e.target.value)}>
          <option value="">全部日期</option>{selectableDates.map((d) => <option key={d}>{d}</option>)}
        </select></label>
    </div>
    {rows.length ? <div className="ops-session-chart-pair">
      <section><h4>每日聊天会话数</h4><OpsInteractiveChart timeline selectByAxis group={group} categories={dates} series={sessions}
        initialRange={range} label="每日有任务的去重会话数" unit="个" onSelect={onDay} /></section>
      <section><div className="ops-analytics-toolbar"><h4>每日任务量</h4>
        <button className="ghost-action ops-session-action" type="button" aria-pressed={failedOnly} onClick={() => onOutcome(failedOnly ? "" : "failed")}>
          <FilterIcon size={14} aria-hidden="true" />只看失败任务
        </button></div><OpsInteractiveChart timeline selectByAxis group={group} categories={dates} series={tasks}
        initialRange={range} label="每日任务数，点击红色柱段查看失败任务" unit="项"
        onSelect={(date) => onTaskDay(date, "")} onSeriesSelect={(date, id) => onTaskDay(date, id === "failed" ? "failed" : "")} /></section>
    </div> : <p className="ops-analytics-empty">所选范围暂无任务活动。</p>}
    <div className="ops-analytics-toolbar"><h3>Token 用量覆盖</h3><span>{day || "所选时段"} · {total.toLocaleString("zh-CN")} 项{failedOnly ? "失败任务" : "任务"}</span></div>
    {total > 0 && <div className="ops-session-coverage-bar" aria-label="按任务数占比">
      {Object.entries(counts).filter(([, n]) => n > 0).map(([key, n]) => <button key={key}
        type="button" className={"coverage-" + key} style={{ flexGrow: n }} aria-pressed={coverage === key}
        aria-label={coverageLabels[key] + "，" + n + " 项任务"} title={coverageLabels[key] + " · " + n}
        onClick={() => onCoverage(coverage === key ? "" : key)} />)}
    </div>}
    <div className="ops-session-coverage-legend">{Object.entries(coverageLabels).map(([key, label]) =>
      <button key={key} type="button" aria-pressed={coverage === key} onClick={() => onCoverage(coverage === key ? "" : key)}>
        <i className={"coverage-" + key} />{label} <strong>{counts[key].toLocaleString("zh-CN")}</strong>
      </button>)}</div>
  </section>;
}
