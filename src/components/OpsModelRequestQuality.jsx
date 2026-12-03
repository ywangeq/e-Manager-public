import { useEffect, useState } from "react";
import { requestOpsModelRequestQuality } from "../lib/opsIncidents";
import { formatOpsElapsed } from "../lib/opsTaskAnalytics";

const count = (value) => value.toLocaleString("zh-CN");
const time = (value) => value ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "—";

export default function OpsModelRequestQuality({ period, provider, modelDetail, names }) {
  const [selected, setSelected] = useState(null);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState(null);
  const params = new URLSearchParams({ period, groupBy: modelDetail ? "model" : "provider" });
  const filter = selected ? selected.provider : provider;
  if (filter !== null) params.set("provider", filter);
  if (selected) {
    params.set("view", "failures");
    params.set("offset", offset);
    if (selected.model != null) params.set("model", selected.model);
  }
  const query = params.toString();
  useEffect(() => {
    let active = true;
    requestOpsModelRequestQuality(query).then(
      (data) => { if (active) setResponse({ query, revision, data }); },
      () => { if (active) setResponse({ query, revision, error: true }); },
    );
    return () => { active = false; };
  }, [query, revision]);
  const current = response?.query === query && response.revision === revision ? response : null;
  const data = current?.data;
  return <>
    {selected && <div className="ops-analytics-toolbar">
      <button type="button" className="ops-session-link" onClick={() => setSelected(null)}>← 返回请求质量</button>
      <strong>{selected.provider || "未记录供应商"} {selected.model} · 失败请求</strong>
    </div>}
    {!current && <p role="status">正在读取请求样本…</p>}
    {current?.error && <p role="alert">请求样本读取失败。 <button type="button" onClick={() => setRevision((n) => n + 1)}>重试</button></p>}
    {data?.rows && <div className="table-wrap"><table>
      <thead><tr><th scope="col">供应商{modelDetail && " / 模型"}</th><th scope="col">请求耗时 P95</th><th scope="col">耗时样本</th>
        <th scope="col">失败请求</th><th scope="col">样本失败率</th><th scope="col">有结果 / 全部请求</th></tr></thead>
      <tbody>{data.rows.map((row) => {
        const observed = row.received + row.failed;
        return <tr key={JSON.stringify([row.provider, row.model])}>
          <th scope="row">{row.provider || "未记录供应商"}{modelDetail && <small>{row.model || "未记录模型"}</small>}</th>
          <td>{row.p95Ms == null ? "—" : formatOpsElapsed(row.p95Ms)}</td><td>{count(row.durationCount)}</td>
          <td>{row.failed > 0
            ? <button type="button" className="ops-session-link" aria-label={`查看 ${row.provider} ${row.model || ""} 的 ${row.failed} 次失败请求`}
                onClick={() => { setOffset(0); setSelected(row); }}>{count(row.failed)}</button>
            : observed ? "0" : "—"}</td>
          <td>{observed ? (row.failed / observed).toLocaleString("zh-CN", { style: "percent", maximumFractionDigits: 2 }) : "—"}</td>
          <td>{count(observed)} / {count(row.requestCount)}</td>
        </tr>;
      })}</tbody>
    </table>{!data.rows.length && <p className="ops-analytics-empty">所选范围没有模型请求记录。</p>}</div>}
    {data?.failures && <>
      <div className="table-wrap"><table><thead><tr><th scope="col">员工</th><th scope="col">模型</th>
        <th scope="col">请求开始时间</th><th scope="col">任务内请求序号</th><th scope="col">耗时</th></tr></thead>
        <tbody>{data.failures.map((row, index) => <tr key={data.offset + index}>
          <th scope="row">{names.get(row.employeeId) || row.employeeId}</th><td>{row.model || "未记录模型"}</td>
          <td>{time(row.startedAt)}{!row.startedAt && <small>任务提交 {time(row.submittedAt)}</small>}</td><td>{row.sequence ?? "—"}</td><td>{row.durationMs == null ? "—" : formatOpsElapsed(row.durationMs)}</td></tr>)}</tbody>
      </table></div>
      {!data.failures.length && <p>当前范围没有失败样本。</p>}
      {(offset > 0 || data.hasMore) && <div className="ops-analytics-segments">
        <button type="button" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - data.limit))}>上一页</button>
        <button type="button" disabled={!data.hasMore} onClick={() => setOffset(offset + data.limit)}>下一页</button>
      </div>}
    </>}
    <p className="ops-boundary-note">按任务提交日筛选，每次重试单独计数。P95 表示约 95% 的已结束耗时样本在该时间内结束。失败率只按有结果的请求计算。</p>
  </>;
}
