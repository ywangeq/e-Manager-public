import { useEffect, useId, useMemo, useState } from "react";
import { requestOpsModelRequestAnalytics } from "../lib/opsIncidents";
import "../styles/ops-task-analytics.css";
import OpsModelTokenUsagePanel from "./OpsModelTokenUsagePanel";
import OpsTokenValue from "./OpsTokenValue";
import OpsInteractiveChart from "./OpsInteractiveChart";
import { modelChartSeries } from "../lib/opsChartOptions";

const number = (value) => value == null ? "暂无" : value.toLocaleString("zh-CN", { maximumFractionDigits: 1 });
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const time = (value) => new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));
const interval = (value) => value ? `${time(value.start)}–${time(value.end)}` : "";

export default function OpsModelRequestAnalyticsPanel({ employees = [], onSelectEmployee }) {
  const date = today(), days = 30;
  const group = useId();
  const [view, setView] = useState("employees");
  const [selectedDate, setSelectedDate] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [windowMinutes, setWindowMinutes] = useState(5);
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState({ status: "loading", data: null });
  const names = useMemo(() => new Map(employees.map((employee) => [employee.id, employee.name || employee.id])), [employees]);
  useEffect(() => {
    let current = true;
    setState({ status: "loading", data: null });
    setSelectedDate("");
    requestOpsModelRequestAnalytics({ days, endDate: date, windowMinutes })
      .then((data) => { if (current) setState({ status: "ready", data }); })
      .catch(() => { if (current) setState({ status: "error", data: null }); });
    return () => { current = false; };
  }, [date, days, windowMinutes, refresh]);
  const rows = (state.data?.daily || []).filter((row) => row.date === (selectedDate || date) && (!employeeId || row.employeeId === employeeId)).sort((a, b) => b.requestMax - a.requestMax || a.employeeId.localeCompare(b.employeeId));
  const options = new Map(names);
  for (const row of state.data?.daily || []) if (!options.has(row.employeeId)) options.set(row.employeeId, row.employeeId);
  const dates = Array.from({ length: days }, (_, index) => new Date(Date.parse(`${date}T00:00:00+08:00`) + (index - days + 1) * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }));
  const dailyRows = dates.map((day) => (employeeId ? state.data?.daily?.find((row) => row.employeeId === employeeId && row.date === day) : state.data?.dailyTotals?.find((row) => row.date === day)) || { employeeId, date: day, requestCount: 0 });
  const total = state.data?.dailyTotals?.find((row) => row.date === (selectedDate || date));
  const displayNames = new Map([...names, ["__total__", "全部员工合计"]]);
  const comparisonRows = [...(total?.requestCount ? [{ ...total, employeeId: "__total__" }] : []), ...rows.filter((row) => row.requestCount > 0)];
  const chartRows = view === "daily" ? dailyRows : comparisonRows;
  const categories = chartRows.map((row) => view === "daily" ? row.date : displayNames.get(row.employeeId) || row.employeeId);
  const selectDay = view === "daily" ? (day) => { setSelectedDate(day); setView("employees"); } : undefined;
  return <section className="ops-analytics" aria-label="模型调用统计">
    <OpsModelTokenUsagePanel names={names} onSelectEmployee={onSelectEmployee} />
    <div className="panel">
      <div className="panel-head">
        <div><p className="eyebrow">Model requests</p><h2>模型请求峰值与上下文</h2></div>
        <div className="ops-analytics-filters">
          <label>窗口<select value={windowMinutes} onChange={(event) => setWindowMinutes(Number(event.target.value))}><option value={5}>5 分钟</option><option value={10}>10 分钟</option></select></label>
          <label>员工<select value={employeeId} onChange={(event) => setEmployeeId(event.target.value)}><option value="">全部员工</option>{[...options].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
          <button type="button" disabled={state.status === "loading"} onClick={() => setRefresh((value) => value + 1)}>刷新</button>
        </div>
      </div>
      {state.status === "loading" ? <p className="ops-analytics-empty" role="status">正在读取模型调用统计…</p> : null}
      {state.status === "error" ? <p className="ops-analytics-empty" role="alert">模型调用统计读取失败，请刷新重试。</p> : null}
      {total ? <div className="ops-analytics-summary"><span>{selectedDate || date} · 全部员工调用总数 <b>{number(total.requestCount)} 次</b></span><span>最高 {windowMinutes} 分钟调用数 <b>{total.requestCount ? `${number(total.requestMax)} 次 / 窗口` : "无调用"}</b></span><span>合计活跃窗口中位数 <b>{total.requestCount ? `${number(total.requestMedian)} 次 / 窗口` : "无调用"}</b></span></div> : null}
      {state.data ? <div className="ops-model-trends">
        <div className="ops-analytics-toolbar"><div className="ops-analytics-segments" aria-label="图表视图"><button type="button" aria-pressed={view === "employees"} onClick={() => setView("employees")}>员工比较</button><button type="button" aria-pressed={view === "daily"} onClick={() => setView("daily")}>每日趋势</button></div><span>{view === "daily" ? `${employeeId ? names.get(employeeId) || employeeId : "全部员工合计"} · 已加载最近30天，初始显示7天` : `${selectedDate || date} · 员工比较`}</span></div>
        {chartRows.some((row) => row.requestCount > 0) ? <>
          <article aria-label="模型请求柱状图"><div className="ops-analytics-toolbar"><h3>{view === "daily" ? "每日模型调用" : "员工模型调用"}</h3><span>次 / {windowMinutes} 分钟活跃窗口</span></div><OpsInteractiveChart categories={categories} series={modelChartSeries(chartRows, "requestMax", "requestMedian")} timeline={view === "daily"} group={group} onSelect={selectDay} label="模型调用量柱状图" /></article>
          <article aria-label="窗口平均上下文柱状图"><div className="ops-analytics-toolbar"><h3>窗口平均上下文</h3><span>输入 Token / 次</span></div>{chartRows.some((row) => row.inputAverageMax != null) ? <OpsInteractiveChart categories={categories} series={modelChartSeries(chartRows, "inputAverageMax", "inputAverageMedian")} unit="Token" timeline={view === "daily"} group={group} onSelect={selectDay} label="窗口平均上下文柱状图" /> : <p className="ops-analytics-empty">暂无输入 Token 样本。</p>}</article>
        </> : null}
        <div className="ops-analytics-selection"><strong>{selectedDate || date} · 当日明细</strong>{selectedDate ? <button type="button" onClick={() => setSelectedDate("")}>返回最新日期</button> : null}</div>
        <p className="ops-boundary-note">点击图例隐藏指标；拖动底部滑块平移、拖动两端缩放。图内滚轮平移，Ctrl + 滚轮缩放。每日趋势点击柱子查看当天员工明细；缩放只调整显示范围。上方摘要始终为所选日期全部员工合计。</p>
      </div> : null}
      {state.status === "ready" && !rows.some((row) => row.requestCount) ? <p className="ops-analytics-empty">所选日期暂无模型调用记录。</p> : null}
      {state.status === "ready" && rows.some((row) => row.requestCount) ? <div className="table-wrap"><table className="ops-model-request-table">
        <thead><tr><th scope="col">数字员工</th><th scope="col">请求峰值 / {windowMinutes}分钟</th><th scope="col">活跃窗口中位数 / {windowMinutes}分钟</th><th scope="col">窗口平均上下文 · 最大</th><th scope="col">窗口平均上下文 · 中位数</th><th scope="col">采集情况</th></tr></thead>
        <tbody>{[...(total ? [{ ...total, employeeId: "__total__" }] : []), ...rows].map((row) => <tr key={row.employeeId}>
          <td>{displayNames.get(row.employeeId) || row.employeeId}</td>
          <td><strong>{row.requestCount ? `${number(row.requestMax)} 次` : "无调用"}</strong><small>{interval(row.requestPeak)}</small></td>
          <td>{row.requestCount ? `${number(row.requestMedian)} 次` : "无调用"}<small>{number(row.activeWindowCount)} 个活跃窗口</small></td>
          <td><strong>{row.inputAverageMax == null ? "暂无" : <><OpsTokenValue value={row.inputAverageMax} /> Token</>}</strong><small>{interval(row.inputAveragePeak)}</small></td>
          <td>{row.inputAverageMedian == null ? "暂无" : <><OpsTokenValue value={row.inputAverageMedian} /> Token</>}</td>
          <td><span>Token {number(row.tokenSampleCount)} / {number(row.requestCount)} 次</span><small>{row.estimatedRequestCount ? `历史估算时间 ${number(row.estimatedRequestCount)} 次` : row.requestCount ? "真实调用时间" : "无调用"}</small></td>
        </tr>)}</tbody>
      </table></div> : null}
      <p className="ops-boundary-note">每次模型调用（含失败和重试）计 1 次。全部员工合计先汇总同一窗口内的所有调用，再计算最大值与中位数，不相加各员工峰值；合计上下文按窗口内全部Token样本求平均。按上海时间固定分窗；请求最大值与中位数只统计有调用的活跃窗口，不纳入空闲窗口；无调用日显示“无调用”。今日统计截至当前窗口。上下文先按窗口求平均输入 Token，再取有样本窗口的最大值与中位数；缺失 Token 不补零。</p>
      <p className="ops-boundary-note">历史缺少调用时间时按业务提交时间估算，同一任务的旧调用归入同一窗口，峰值可能偏高；历史丢失的 Token 样本不补造。仅统计当前保留记录。{state.data?.coverage.unavailableTimeCount ? `另有 ${number(state.data.coverage.unavailableTimeCount)} 次缺少可用时间。` : ""}</p>
    </div>
  </section>;
}
