import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { requestOpsRuntimeTaskAnalytics } from "../lib/opsIncidents";
import { buildOpsTrendSeries, formatOpsElapsed, groupOpsErrorCodes, opsDonutArc, opsSeriesColors } from "../lib/opsTaskAnalytics";
import "../styles/ops-task-analytics.css";
import OpsChartTooltip from "./OpsChartTooltip";
import OpsInteractiveChart from "./OpsInteractiveChart";

const metricLabels = { submitted: "创建量", completed: "成功量", failed: "失败量" };
const count = (value) => value.toLocaleString("zh-CN");
const percent = (value) => value === null ? "暂无" : `${(value * 100).toFixed(1)}%`;

export default function OpsTaskAnalyticsPanel({ employees = [] }) {
  const days = 30, endDate = "";
  const [employeeId, setEmployeeId] = useState("");
  const [metric, setMetric] = useState("submitted");
  const [selectedDate, setSelectedDate] = useState("");
  const [visibleRange, setVisibleRange] = useState(null);
  const lastRange = useRef(null);
  const [rangeState, setRangeState] = useState({ key: "", status: "loading", data: null });
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState({ status: "loading", data: null });
  const names = useMemo(() => new Map(employees.map((employee) => [employee.id, employee.name || employee.id])), [employees]);
  useEffect(() => {
    let current = true;
    setState({ status: "loading", data: null });
    setSelectedDate("");
    requestOpsRuntimeTaskAnalytics({ days, endDate, employeeId })
      .then((data) => { if (current) setState({ status: "ready", data }); })
      .catch(() => { if (current) setState({ status: "error", data: null }); });
    return () => { current = false; };
  }, [days, endDate, employeeId, refresh]);
  const data = state.data;
  const retainedRange = data?.daily.some(day => day.date === visibleRange?.startDate) && data?.daily.some(day => day.date === visibleRange?.endDate) ? visibleRange : null;
  const startDate = retainedRange?.startDate || data?.daily.at(-7)?.date || data?.daily[0]?.date;
  const rangeEndDate = retainedRange?.endDate || data?.coverage.endDate;
  const rangeKey = data ? `${data.coverage.sourceAsOf}:${employeeId}:${startDate}:${rangeEndDate}` : "";
  const fullRange = data && startDate === data.coverage.startDate && rangeEndDate === data.coverage.endDate;
  useEffect(() => {
    if (!data || fullRange) return;
    let current = true;
    const timer = setTimeout(() => {
      requestOpsRuntimeTaskAnalytics({ startDate, endDate: rangeEndDate, employeeId })
        .then((result) => { if (current) setRangeState({ key: rangeKey, status: "ready", data: result }); })
        .catch(() => { if (current) setRangeState({ key: rangeKey, status: "error", data: null }); });
    }, 150);
    return () => { current = false; clearTimeout(timer); };
  }, [data, fullRange, startDate, rangeEndDate, employeeId, rangeKey]);
  const onRangeChange = useCallback((range) => {
    if (!range || lastRange.current?.startDate === range.startDate && lastRange.current?.endDate === range.endDate) return;
    lastRange.current = range;
    setVisibleRange(range);
    setSelectedDate("");
  }, []);
  const rangeData = fullRange ? data : rangeState.key === rangeKey ? rangeState.data : null;
  const detail = selectedDate ? data?.daily.find((day) => day.date === selectedDate) : rangeData?.summary;
  const series = buildOpsTrendSeries(data?.employees, metric, names);
  const employeeOptions = new Map(names);
  for (const row of data?.employees || []) if (!employeeOptions.has(row.employeeId)) employeeOptions.set(row.employeeId, row.employeeId);

  return (
    <section className="ops-analytics" aria-label="每日任务统计">
      <div className="panel ops-analytics-trend">
        <div className="panel-head">
          <div><p className="eyebrow">Daily activity</p><h2>每日任务趋势</h2></div>
          <div className="ops-analytics-filters">
            <label>员工<select value={employeeId} onChange={(event) => setEmployeeId(event.target.value)}><option value="">全部员工</option>{[...employeeOptions].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
            <button type="button" onClick={() => setRefresh((value) => value + 1)} disabled={state.status === "loading"}>刷新</button>
          </div>
        </div>
        <div className="ops-analytics-toolbar">
          <div className="ops-analytics-segments" aria-label="趋势指标">{Object.entries(metricLabels).map(([key, label]) => <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}>{label}</button>)}</div>
          <span>已加载最近30天 · 拖动或缩放时间轴 · 点击数据点查看当日分布</span>
        </div>
        {state.status === "loading" ? <p className="ops-analytics-empty" role="status">正在读取真实任务统计…</p> : null}
        {state.status === "error" ? <p className="ops-analytics-empty" role="alert">每日统计读取失败，请刷新重试。</p> : null}
        {data ? <>
          <DailyTrend daily={data.daily} series={series} metric={metric} onSelect={setSelectedDate} onRangeChange={onRangeChange} visibleRange={retainedRange} />
          <p className="ops-boundary-note">创建量按创建日期；成功/失败按结束日期，跨日任务分别归属。今日尚未结束；历史任务以当前保留记录为准。</p>
          <div className="ops-analytics-selection"><strong>{selectedDate || `${startDate} 至 ${rangeEndDate}`} · {selectedDate ? "当日明细" : "区间汇总"}</strong>{selectedDate ? <button type="button" onClick={() => setSelectedDate("")}>返回区间汇总</button> : null}<small>以下两图共用此范围和员工筛选</small></div>
          {detail ? <div className="ops-analytics-summary" aria-label="所选范围统计">
            <span>创建 <b>{count(detail.submitted)}</b></span><span>已结束 <b>{count(detail.terminal)}</b></span><span>成功 <b>{count(detail.completed)}</b></span><span>失败 <b>{count(detail.failed)}</b></span><span>阻断 <b>{count(detail.blocked)}</b></span><span>取消 <b>{count(detail.canceled)}</b></span><span>失败占比 <b>{percent(detail.failureRate)}</b><small>占全部已结束任务，含阻断、取消；与运行评分分母不同</small></span>
          </div> : <p className="ops-analytics-empty" role={rangeState.key === rangeKey && rangeState.status === "error" ? "alert" : "status"}>{rangeState.key === rangeKey && rangeState.status === "error" ? "区间统计读取失败，请刷新重试。" : "正在读取所选区间统计…"}</p>}
        </> : null}
      </div>
      {detail ? <div className="ops-analytics-distributions">
        <ErrorDistribution key={`${rangeKey}:${selectedDate}`} summary={detail} names={names} />
        <DurationDistribution duration={detail.duration} />
      </div> : null}
      {detail ? <p className="ops-boundary-note ops-analytics-coverage">仅统计 Runtime 完整任务，不代表模型 HTTP 请求。失败含失败、丢失和超时；阻断与取消单列。{detail.fallbackTimestampCount ? ` ${detail.fallbackTimestampCount} 条缺失或非法结束时间的任务按更新时间归日，耗时不补零。` : ""} 更新于 {new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short" }).format(new Date((selectedDate ? data : rangeData).coverage.sourceAsOf))}。</p> : null}
    </section>
  );
}

export function DailyTrend({ daily, series, metric, onSelect, onRangeChange, visibleRange, metricLabel = metricLabels[metric], unit = "次" }) {
  return <>
    {!series.length ? <p className="ops-analytics-empty">所选范围暂无{metricLabel}记录。</p> : <OpsInteractiveChart categories={daily.map((day) => day.date)} series={series.map((item) => ({ name: item.label, type: "line", data: item.values, itemStyle: { color: item.color } }))} timeline unit={unit} onSelect={onSelect} onRangeChange={onRangeChange} initialRange={visibleRange} label={`每日${metricLabel}，按数字员工区分`} />}
    <p className="ops-boundary-note">点击图例显示或隐藏员工；拖动底部滑块平移、拖动两端缩放。图内滚轮平移，Ctrl + 滚轮缩放。{onRangeChange ? "下方统计与两图随时间区间同步更新，点击数据点可查看当日分布。" : "点击数据点可查看当日分布。"}</p>
  </>;
}

export function ErrorDistribution({ summary, names = new Map() }) {
  const errors = groupOpsErrorCodes(summary.errors);
  const tooltip = (error) => <><strong>{error.grouped ? "其他错误码合计" : error.code}</strong><p>{count(error.count)} 次 · 占失败任务 {percent(error.count / summary.failed)}</p>
    {error.employees?.length ? <ul>{error.employees.map((row) => <li key={row.employeeId}><span>{names.get(row.employeeId) || row.employeeId || "未知员工"}</span><b>{count(row.count)} 次</b></li>)}</ul> : <p>当前统计未提供员工明细</p>}
  </>;
  let accumulated = 0;
  return <article className="panel ops-analytics-error"><div className="panel-head"><div><p className="eyebrow">Failure breakdown</p><h2>错误码占比</h2></div><span className="status-pill muted">分母：失败任务</span></div>
    {!summary.failed ? <p className="ops-analytics-empty">暂无失败任务</p> : <div className="ops-analytics-donut-layout">
      <svg viewBox="0 0 220 220" role="img" aria-label={`${count(summary.failed)} 个失败任务的错误码分布`}>
        <title>错误码占失败任务的比例</title>
        {errors.map((error, i) => {
          const fraction = error.count / summary.failed;
          const offset = accumulated;
          accumulated += fraction;
          return <OpsChartTooltip key={error.code} content={tooltip(error)}>{(props) => <path {...props} d={opsDonutArc(offset, fraction)} fill="none" stroke={opsSeriesColors[i]} strokeWidth="30" aria-label={`${error.code}，${count(error.count)} 次，查看员工`} />}</OpsChartTooltip>;
        })}
        <text className="ops-analytics-donut-total" x="110" y="108" textAnchor="middle">{count(summary.failed)}</text><text x="110" y="132" textAnchor="middle">失败任务</text>
      </svg>
      <ul className="ops-analytics-error-list">{errors.map((error, i) => <li key={error.code}><OpsChartTooltip content={tooltip(error)}>{(props) => <button {...props} type="button" className="ops-analytics-error-trigger" aria-label={`${error.code}，查看涉及员工`}><i style={{ background: opsSeriesColors[i] }} /><span>{error.code}</span><b>{count(error.count)}</b><small>{percent(error.count / summary.failed)}</small></button>}</OpsChartTooltip></li>)}</ul>
    </div>}
    <p className="ops-boundary-note">前 5 类错误码，其余合并为“其他”。治理阻断和取消不计入失败。</p>
  </article>;
}

export function DurationDistribution({ duration }) {
  const peak = Math.max(1, ...duration.buckets.map((bucket) => bucket.count));
  const step = Math.max(1, Math.ceil(peak / 4));
  const ceiling = step * 4;
  return <article className="panel ops-analytics-duration"><div className="panel-head"><div><p className="eyebrow">Task duration</p><h2>任务耗时分布</h2></div><span className="status-pill muted">已结束任务</span></div>
    <div className="ops-analytics-duration-metrics"><span>P50 <b>{formatOpsElapsed(duration.p50Ms)}</b></span><span>P95 <b>{formatOpsElapsed(duration.p95Ms)}</b></span><span>样本 <b>{count(duration.sampleCount)}</b></span></div>
    {!duration.sampleCount ? <p className="ops-analytics-empty">暂无有效耗时样本</p> : <div className="ops-analytics-chart-scroll"><svg className="ops-analytics-histogram" viewBox="0 0 600 240" role="img" aria-label="完整任务耗时区间与任务数">
      <title>已结束任务从创建到结束的耗时分布，包含排队、等待和重试</title>
      {Array.from({ length: 5 }, (_, i) => <g key={i}><line x1="45" x2="588" y1={195 - i * 42} y2={195 - i * 42} className="ops-analytics-grid" /><text x="35" y={199 - i * 42} textAnchor="end">{count(i * step)}</text></g>)}
      {duration.buckets.map((bucket, i) => <g key={bucket.label}><rect x={61 + i * 88} y={195 - bucket.count / ceiling * 168} width="44" height={bucket.count / ceiling * 168} rx="3" fill="#397cf6"><title>{bucket.label}：{count(bucket.count)} 个任务，{percent(bucket.count / duration.sampleCount)}</title></rect><text x={83 + i * 88} y={187 - bucket.count / ceiling * 168} textAnchor="middle">{count(bucket.count)}</text><text x={83 + i * 88} y="219" textAnchor="middle">{bucket.label}</text></g>)}
    </svg></div>}
    <p className="ops-boundary-note">创建至结束，含排队、等待及重试；区间含下限、不含上限。缺失 {duration.missingCount} 条，非法 {duration.invalidCount} 条，均不补零。</p>
  </article>;
}
