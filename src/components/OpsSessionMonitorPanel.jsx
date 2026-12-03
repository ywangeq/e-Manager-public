import { Fragment, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import OpsTokenValue from "./OpsTokenValue";
import OpsSessionCharts, { coverageLabels } from "./OpsSessionCharts";
import { requestOpsSessions } from "../lib/opsIncidents";
import "../styles/ops-task-analytics.css";

const statuses = {
  queued: "排队中", running: "运行中", waiting: "等待中", completed: "已完成", failed: "失败",
  blocked: "已阻断", rejected: "已拒绝", canceled: "已取消", timed_out: "超时", lost: "已失联",
};
const channels = { management_console: "管理台", desktop: "桌面端", feishu: "飞书", trigger: "事件触发", schedule: "定时任务" };
const count = (value) => value == null ? "—" : value.toLocaleString("zh-CN");
const date = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short", hour12: false });
const time = (value) => value ? date.format(new Date(value)) : "—";

function tokenValue(value, modelCallState) {
  if (value != null) return <OpsTokenValue value={value} />;
  if (modelCallState === "not_requested") return "未调用";
  if (modelCallState === "requested") return "用量未上报";
  return "—";
}

function useSessionPage(filters, offset, revision) {
  const params = new URLSearchParams({ offset, scope: "allTasks" });
  for (const [name, value] of Object.entries(filters || {})) {
    if (value != null) params.set(name, value);
  }
  const query = filters ? params.toString() : null;
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!query) return;
    let active = true;
    requestOpsSessions(query).then(
      (data) => { if (active) setResult({ query, revision, data }); },
      () => { if (active) setResult({ query, revision, error: true }); },
    );
    return () => { active = false; };
  }, [query, revision]);
  return result?.query === query && result.revision === revision ? result : null;
}

function Pager({ data, offset, setOffset }) {
  if (!data || (!offset && !data.hasMore)) return null;
  return <div className="ops-analytics-segments" aria-label="分页">
    <button type="button" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - data.limit))}>上一页</button>
    <span>第 {Math.floor(offset / data.limit) + 1} 页</span>
    <button type="button" disabled={!data.hasMore} onClick={() => setOffset(offset + data.limit)}>下一页</button>
  </div>;
}

function PageStatus({ result }) {
  if (!result) return <p role="status">读取中…</p>;
  if (result.error) return <p role="alert">读取失败，请点击「刷新」重试。</p>;
  return null;
}

function Status({ value }) {
  const tones = { completed: "good", failed: "bad", timed_out: "bad", lost: "bad", blocked: "warn",
    rejected: "warn", waiting: "warn", running: "info", queued: "info" };
  return <span className={`status-pill ${tones[value] || "muted"}`}>{statuses[value] || value}</span>;
}

function SessionTasks({ filters, revision }) {
  const [offset, setOffset] = useState(0);
  const result = useSessionPage(filters, offset, revision);
  const data = result?.data;
  return <section className="ops-session-detail" aria-label="活动任务">
    <h3>任务明细</h3><PageStatus result={result} />
    {data && <><ol className="ops-session-tasks">{data.tasks.map((task) =>
      <li key={task.taskRef}>
        <div><Status value={task.status} /><small>任务 {task.taskRef.slice(0, 10)}</small></div>
        <div><span>提交 {time(task.createdAt)}</span><small>结束 {time(task.finishedAt)}</small></div>
        <div><span>{[task.provider, task.model].filter(Boolean).join(" / ") || "模型未记录"}</span>
          {task.requestCount != null && <small>调用 {count(task.requestCount)} 次</small>}</div>
        <div><strong>{tokenValue(task.totalTokens, task.modelCallState)}{task.totalTokens != null && " Token"}</strong>
          {[task.inputTokens, task.outputTokens, task.totalTokens].some((v) => v != null) &&
            <small>输入 {tokenValue(task.inputTokens, task.modelCallState)} · 输出 {tokenValue(task.outputTokens, task.modelCallState)}</small>}</div>
      </li>)}</ol><Pager data={data} offset={offset} setOffset={setOffset} /></>}
  </section>;
}

function activityName(row) {
  if (row.sessionRef) return `会话 ${row.sessionRef.slice(0, 8)}`;
  return `${channels[row.channelId] || row.channelId} · 非会话任务`;
}

function ActivityTable({ activities, names, outcome, onOpen, inGroup = false }) {
  return <table>
      <thead><tr>{[inGroup ? "活动" : "员工 / 活动", "渠道", "最近活动", outcome ? "最近失败状态" : "最近任务状态", "任务 / 调用次数", "已记录总 Token"].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{activities.map((row) => {
        const key = row.sessionRef || `standalone-${row.employeeId}-${row.channelId}`;
        return <tr key={key}>
        <th scope="row"><button className="ops-session-link" type="button" id={"ops-session-" + key}
          onClick={(e) => onOpen(row, e.currentTarget.id)}>
          {inGroup ? activityName(row) + " →" : <>{names.get(row.employeeId) || row.employeeId}<small>{activityName(row)} →</small></>}</button></th>
        <td>{channels[row.channelId] || row.channelId}</td><td>{time(row.lastActivityAt)}</td>
        <td><Status value={row.latestStatus} /></td><td>{count(row.taskCount)} 项 / {count(row.requestCount)} 次</td>
        <td><strong>{tokenValue(row.totalTokens, row.modelCallState)}</strong><small>{row.reportedTasks} / {row.taskCount} 项有用量</small></td>
      </tr>; })}</tbody>
    </table>;
}

export default function OpsSessionMonitorPanel({ employees, initial }) {
  const { day: initialDay = "", ...initialFilters } = initial || {};
  const [filters, setFilters] = useState({ employeeId: "", channelId: "", period: "retained", provider: null, basis: "activity", ...initialFilters });
  const [offset, setOffset] = useState(0);
  const [expanded, setExpanded] = useState("");
  const [childOffset, setChildOffset] = useState(0);
  const [selected, setSelected] = useState(null);
  const [day, setDay] = useState(initialDay);
  const [coverage, setCoverage] = useState("");
  const [outcome, setOutcome] = useState("");
  const listHeading = useRef(null);
  const detailHeading = useRef(null);
  const returnFocus = useRef(null);
  const [revision, setRevision] = useState(0);
  const scoped = { ...filters, day, coverage, outcome };
  const overview = useSessionPage({ ...filters, view: "overview" }, 0, revision);
  const grouped = !filters.employeeId;
  const result = useSessionPage({ ...scoped, view: grouped ? "employees" : "list" }, offset, revision);
  const child = useSessionPage(grouped && expanded ? { ...scoped, employeeId: expanded } : null, childOffset, revision);
  function resetList(nextOffset = 0) {
    setOffset(nextOffset);
    setExpanded("");
    setChildOffset(0);
  }
  function openSession(row, id) {
    returnFocus.current = id;
    setSelected(row);
  }
  useEffect(() => {
    if (selected) detailHeading.current?.focus();
    else if (returnFocus.current) {
      document.getElementById(returnFocus.current)?.focus();
      returnFocus.current = null;
    }
  }, [selected]);
  const data = result?.data;
  const names = new Map(employees.map((employee) => [employee.id, employee.name || employee.id]));
  const options = new Set([...names.keys(), ...[filters.employeeId, ...(data?.employees || data?.activities || []).map((row) => row.employeeId)].filter(Boolean)]);
  const setFilter = (field, value) => {
    setFilters({ ...filters, [field]: value });
    resetList();
    setDay("");
    setCoverage("");
    setOutcome("");
  };
  const scopeLabel = [day, outcome && "仅失败任务", coverageLabels[coverage], filters.provider != null && (filters.provider || "未记录供应商")].filter(Boolean).join(" · ");
  const refreshButton = <button className="ghost-action ops-session-action" type="button" onClick={() => setRevision((v) => v + 1)}>
    <RefreshCw size={14} aria-hidden="true" />刷新
  </button>;
  if (selected) return <section className="panel ops-token-usage" aria-label="员工活动详情">
    <div className="ops-analytics-toolbar">
      <button className="ops-session-link" type="button" onClick={() => setSelected(null)}>← 返回活动列表</button>
      {refreshButton}
    </div>
    <div className="panel-head"><div><h2 tabIndex={-1} ref={detailHeading}>{names.get(selected.employeeId) || selected.employeeId}的任务</h2>
      <small>{activityName(selected)}{scopeLabel && " · " + scopeLabel}</small>
    </div></div>
    <SessionTasks filters={{ ...scoped, employeeId: selected.employeeId, channelId: selected.channelId, ...(selected.sessionRef ? { sessionRef: selected.sessionRef } : { view: "standalone" }) }} revision={revision} />
  </section>;
  return <section className="panel ops-token-usage" aria-label="员工活动">
    <div className="panel-head"><h2>员工活动</h2>{refreshButton}</div>
    <div className="ops-analytics-filters">
      <label>员工<select aria-label="员工" value={filters.employeeId} onChange={(e) => setFilter("employeeId", e.target.value)}>
        <option value="">全部员工</option>{[...options].map((id) => <option key={id} value={id}>{names.get(id) || id}</option>)}</select></label>
      <label>渠道<select aria-label="渠道" value={filters.channelId} onChange={(e) => setFilter("channelId", e.target.value)}>
        <option value="">全部渠道</option>{Object.entries(channels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label>{filters.basis === "submitted" ? "任务提交时间" : "任务活动时间"}<select aria-label="任务时间范围" value={filters.period} onChange={(e) => setFilter("period", e.target.value)}>
        <option value="retained">全部留存</option><option value="7">近 7 天</option><option value="30">近 30 天</option>
      </select></label>
      {filters.provider != null && <button type="button" onClick={() => setFilter("provider", null)}>清除 Provider 筛选 · {filters.provider || "未记录供应商"} ×</button>}
    </div>
    <PageStatus result={overview} />
    {overview?.data && <OpsSessionCharts data={overview.data} basis={filters.basis} day={day} coverage={coverage} outcome={outcome}
      onTaskDay={(date, nextOutcome) => {
        setDay(date); setOutcome(nextOutcome); resetList();
        if (nextOutcome === "failed") listHeading.current?.focus();
      }} onOutcome={(value) => { setOutcome(value); resetList(); }}
      onDay={(value) => { setDay(value); resetList(); }} onCoverage={(value) => { setCoverage(value); resetList(); }} />}
    <div className="ops-analytics-toolbar"><h3 tabIndex={-1} ref={listHeading}>活动列表</h3>
      <span>{result?.data && `${grouped ? (data.employeeCount ?? 0) + " 位员工 · " : ""}${count(data.counts?.tasks ?? 0)} 项${outcome ? "失败任务" : "任务"} · ${count(data.counts?.matched ?? 0)} 个聊天会话`}{scopeLabel && " · " + scopeLabel}</span>
      {(day || coverage || outcome) && <button type="button" onClick={() => { setDay(""); setCoverage(""); setOutcome(""); resetList(); }}>清除图表筛选</button>}
    </div>
    {data?.counts && !outcome && <p className="ops-boundary-note">运行中 {count(data.counts.running)} · 排队或等待 {count(data.counts.waiting)} · 失败 {count(data.counts.withFailures)}</p>}
    <PageStatus result={result} />
    {data && <>{(grouped ? data.employees : data.activities).length > 0 ? <div className="table-wrap ops-session-table" role="region" aria-label="活动列表" tabIndex={0}>
      {grouped ? <table className="ops-session-group-table"><thead><tr>
        {["员工", "聊天会话数", "全部任务", "非会话任务", "用量未上报（项）", "用量未知（项）", "已记录总 Token", "最近活动"].map((label) => <th key={label} scope="col">{label}</th>)}
      </tr></thead><tbody>{data.employees.map((row) => {
        const open = expanded === row.employeeId;
        return <Fragment key={row.employeeId}><tr>
          <th scope="row"><button type="button" className="ops-session-link" aria-expanded={open}
            onClick={() => { setExpanded(open ? "" : row.employeeId); setChildOffset(0); }}>
            <span aria-hidden="true">{open ? "▾" : "▸"} </span>{names.get(row.employeeId) || row.employeeId}</button></th>
          <td>{count(row.sessionCount)}</td><td>{count(row.taskCount)}</td><td>{count(row.standaloneTasks)}</td><td>{count(row.unreportedTasks)}</td><td>{count(row.unknownTasks)}</td>
          <td>{tokenValue(row.totalTokens, row.modelCallState)}<small>{row.reportedTasks} / {row.taskCount} 项有用量</small></td><td>{time(row.lastActivityAt)}</td>
        </tr>{open && <tr><td className="ops-session-group-content" colSpan={8}>
          <PageStatus result={child} />
          {child?.data && <><ActivityTable inGroup activities={child.data.activities} names={names} outcome={outcome} onOpen={openSession} />
            <Pager data={child.data} offset={childOffset} setOffset={setChildOffset} /></>}
        </td></tr>}</Fragment>;
      })}</tbody></table> : <ActivityTable activities={data.activities} names={names} outcome={outcome} onOpen={openSession} />}
    </div> : <p className="ops-analytics-empty">当前筛选下没有任务。</p>}
    <Pager data={data} offset={offset} setOffset={resetList} /></>}
  </section>;
}
