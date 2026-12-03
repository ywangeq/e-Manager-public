import { useEffect, useMemo, useState } from "react";
import { requestOpsModelTokenUsage } from "../lib/opsIncidents";
import { summarizeTokenUsage } from "../lib/opsModelRequestAnalytics";
import { opsCalendarDays } from "../lib/opsCalendarDays";
import OpsModelRequestQuality from "./OpsModelRequestQuality";
import OpsTokenValue from "./OpsTokenValue";
import OpsInteractiveChart from "./OpsInteractiveChart";

const number = (value) => value == null ? "—" : value.toLocaleString("zh-CN");
const day = (value) => new Date(value).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });

function UsageTable({ rows, names, onSelectEmployee, metric = "totalTokens" }) {
  const byEmployee = Boolean(names);
  function rankBar(row, field) {
    if (!byEmployee || metric !== field || row[field] == null) return null;
    const max = rows[0][field];
    return <span className="ops-token-rank-track" aria-hidden="true"><i style={{ width: (max ? row[field] / max * 100 : 0) + "%" }} /></span>;
  }
  return <>
    <div className="table-wrap"><table>
      <thead><tr><th scope="col">{byEmployee ? "员工" : "供应商"}</th><th scope="col">总 Token</th>
        <th scope="col">输入</th><th scope="col">输出</th><th scope="col">模型调用</th><th scope="col">有用量的任务 / 任务数</th></tr></thead>
      <tbody>{rows.map((row, index) => <tr key={byEmployee ? row.employeeId : JSON.stringify([row.provider, row.model])}>
        <th scope="row">{byEmployee
          ? <><span className="ops-token-rank">{index + 1}</span>{onSelectEmployee
              ? <button className="ops-session-link" type="button" onClick={() => onSelectEmployee(row.employeeId)}>{names.get(row.employeeId) || row.employeeId}</button>
              : names.get(row.employeeId) || row.employeeId}</>
          : <>{row.provider || "未记录供应商"}{row.model && <small>{row.model}</small>}</>}</th>
        <td><strong><OpsTokenValue value={row.totalTokens} /></strong>
          {rankBar(row, "totalTokens")}</td><td><OpsTokenValue value={row.inputTokens} />
          <small>缓存 <OpsTokenValue value={row.cachedInputTokens} /></small>{rankBar(row, "cachedInputTokens")}</td><td><OpsTokenValue value={row.outputTokens} /></td>
        <td>{number(row.requestCount)}</td><td>{number(row.reportedTasks)} / {number(row.taskCount)}</td>
      </tr>)}</tbody>
    </table></div>
    {!rows.length && <p className="ops-analytics-empty">当天没有已记录的模型任务。</p>}
  </>;
}

export default function OpsModelTokenUsagePanel({ names, onSelectEmployee }) {
  const [period, setPeriod] = useState("retained");
  const [provider, setProvider] = useState(null);
  const [trendMetric, setTrendMetric] = useState("totalTokens");
  const [selectedDay, setSelectedDay] = useState("");
  const [quality, setQuality] = useState(false);
  const [modelDetail, setModelDetail] = useState(false);
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState(null);
  useEffect(() => {
    let active = true;
    requestOpsModelTokenUsage(period).then(
      (data) => { if (active) setResponse({ period, revision, data }); },
      () => { if (active) setResponse({ period, revision, error: true }); },
    );
    return () => { active = false; };
  }, [period, revision]);
  const current = response?.period === period && response.revision === revision ? response : null;
  const data = current?.data;
  const providers = [...new Set(data?.rows.map((row) => row.provider) || [])].sort();
  const selection = providers.includes(provider) ? provider : null;
  const { totals, models, employees, providers: providerTotals, daily } = useMemo(
    () => summarizeTokenUsage(data?.rows || [], selection), [data, selection]);
  const dates = useMemo(() => opsCalendarDays([...daily.keys()].sort(), data?.since, data?.until), [daily, data]);
  const chartRange = useMemo(() => ({ startDate: dates[0], endDate: dates.at(-1) }), [dates]);
  const activeDay = dates.includes(selectedDay) ? selectedDay : "";
  const cacheTrend = trendMetric === "cachedInputTokens";
  const series = useMemo(() => [{ name: cacheTrend ? "已记录缓存输入 Token" : "已记录总 Token", type: "bar", color: cacheTrend ? "#147d74" : "#397aaf",
    data: dates.map((date) => {
      const value = daily.get(date)?.[trendMetric] ?? null;
      return date === activeDay && value != null ? { value, itemStyle: { color: cacheTrend ? "#074c47" : "#087e78" } } : value;
    }) }], [dates, daily, activeDay, trendMetric, cacheTrend]);
  const ranking = useMemo(() => {
    const rows = activeDay ? summarizeTokenUsage(data.rows.filter((row) => row.day === activeDay), selection).employees : employees;
    return cacheTrend ? [...rows].sort((a, b) => (b.cachedInputTokens ?? -1) - (a.cachedInputTokens ?? -1)) : rows;
  }, [activeDay, data, selection, employees, cacheTrend]);

  const cacheShare = totals.pairedInputTokens > 0 ? totals.pairedCachedTokens / totals.pairedInputTokens : null;
  return <div className="panel ops-token-usage">
    <div className="panel-head">
      <div><h2>Provider Token 用量</h2>{data && <small>{data.since ? day(data.since) + " 至 " + day(data.until) : "全部留存 · 截至 " + day(data.until)} · 按任务提交日归属</small>}</div>
      <div className="ops-analytics-filters">
        <label>用量范围<select aria-label="用量范围" value={period} onChange={(event) => { setPeriod(event.target.value); setProvider(null); setSelectedDay(""); }}>
          <option value="retained">全部留存</option><option value="7">近 7 天</option><option value="30">近 30 天</option>
        </select></label>
        <label>Provider<select aria-label="Provider" value={selection === null ? "all" : "id:" + selection} onChange={(event) => { setProvider(event.target.value === "all" ? null : event.target.value.slice(3)); setSelectedDay(""); }}>
          <option value="all">全部 Provider</option>{providers.map((id) => <option key={id} value={"id:" + id}>{id || "未记录供应商"}</option>)}
        </select></label>
        <button type="button" disabled={!current} onClick={() => setRevision((v) => v + 1)}>刷新用量</button>
      </div>
    </div>
    {!current && <p role="status" className="ops-analytics-empty">正在读取 Token 用量…</p>}
    {current?.error && <p role="alert" className="ops-analytics-empty">用量读取失败，请点击刷新用量。</p>}
    {data && !totals.taskCount && <p className="ops-analytics-empty">所选范围暂无模型任务记录。</p>}
    {totals.taskCount > 0 && <>
      <dl className="ops-token-summary">
        <div><dt>已记录总 Token</dt><dd><OpsTokenValue value={totals.totalTokens} /></dd></div>
        <div><dt>输入 Token</dt><dd><OpsTokenValue value={totals.inputTokens} /></dd></div>
        <div><dt>输出 Token</dt><dd><OpsTokenValue value={totals.outputTokens} /></dd></div>
        <div><dt>有用量的任务 / 任务数</dt><dd>{number(totals.reportedTasks)} / {number(totals.taskCount)}</dd></div>
      </dl>
      <section className="ops-token-cache" aria-label="输入缓存统计">
        <div><strong>缓存输入</strong> <OpsTokenValue value={totals.cachedInputTokens} /> Token</div>
        <div><strong>输入缓存占比</strong> {cacheShare == null ? "—" : cacheShare.toLocaleString("zh-CN", { style: "percent", maximumFractionDigits: 2 })}</div>
        <small>{number(totals.cacheReportedRequests)} / {number(totals.requestCount)} 次调用上报缓存量。占比按同时上报缓存量和输入量的 {number(totals.cachePairedRequests)} 次调用计算。</small>
      </section>
      {dates.length > 0 && <section className="ops-token-trend">
        <div className="ops-analytics-toolbar"><h3>每日 Token 用量</h3>
          <div className="ops-analytics-segments" aria-label="每日用量指标">
            <button type="button" aria-pressed={!cacheTrend} onClick={() => setTrendMetric("totalTokens")}>总用量</button>
            <button type="button" aria-pressed={cacheTrend} onClick={() => setTrendMetric("cachedInputTokens")}>缓存输入</button>
          </div><span aria-live="polite">{activeDay
          ? <>{activeDay} · {!daily.has(activeDay) ? "无模型任务记录" : daily.get(activeDay)[trendMetric] == null
              ? (cacheTrend ? "缓存量未上报" : "无已记录总量") : <><OpsTokenValue value={daily.get(activeDay)[trendMetric]} /> Token</>}</>
          : "点击日期查看当天员工排行"}</span></div>
        <OpsInteractiveChart timeline selectByAxis categories={dates} series={series} unit="Token" initialRange={chartRange}
          label={cacheTrend ? "每日已记录缓存输入 Token" : "按任务提交日统计的总 Token，选择日期可查看当天员工排行"} onSelect={setSelectedDay} />
      </section>}
      <section className="ops-token-breakdown">
        <div className="ops-analytics-toolbar"><h3>{cacheTrend ? "员工缓存用量排行" : "员工用量排行"}</h3>
          {dates.length > 0 && <label className="ops-analytics-filters">排行日期
            <select aria-label="排行日期" value={activeDay} onChange={(event) => setSelectedDay(event.target.value)}>
              <option value="">全部日期</option>{dates.map((date) => <option key={date}>{date}</option>)}
            </select></label>}
        </div>
        <UsageTable metric={trendMetric} rows={ranking} names={names}
          onSelectEmployee={onSelectEmployee && ((employeeId) => onSelectEmployee({ employeeId, period, provider: selection, basis: "submitted", day: activeDay }))} />
      </section>
      <section className="ops-token-breakdown">
        <div className="ops-analytics-toolbar"><h3>{quality ? "供应商请求质量" : "供应商用量"}</h3>
          <div className="ops-analytics-segments" aria-label="供应商统计指标">
            <button type="button" aria-pressed={!quality} onClick={() => setQuality(false)}>Token 用量</button>
            <button type="button" aria-pressed={quality} onClick={() => setQuality(true)}>请求质量</button>
          </div>
          <div className="ops-analytics-segments" aria-label="供应商统计分组">
            <button type="button" aria-pressed={!modelDetail} onClick={() => setModelDetail(false)}>按 Provider</button>
            <button type="button" aria-pressed={modelDetail} onClick={() => setModelDetail(true)}>按模型</button>
          </div>
        </div>
        {quality ? <OpsModelRequestQuality key={JSON.stringify([period, selection, modelDetail, revision])}
          period={period} provider={selection} modelDetail={modelDetail} names={names} />
          : <UsageTable rows={modelDetail ? models : providerTotals} />}
      </section>
      <p className="ops-boundary-note">缓存输入已包含在输入 Token 中。每项任务只统计一次累计用量。员工排行包含所有有模型记录的任务，点击员工可查看相同筛选范围内的聊天和非会话任务。“—”表示缺少用量记录。</p>
    </>}
  </div>;
}
