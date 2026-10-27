import { useEffect, useState } from "react";
import { FEISHU_PERMISSIONS } from "../../shared/feishu-authorization-scopes.mjs";
import { feishuScopePlan } from "../../shared/feishu-scoped-authorization.mjs";

const appText = { enabled: "已开通", not_enabled: "待应用负责人开通", unknown: "待检查" };
const userText = { granted: "已授权 · 保留", cli_granted: "先确认当前账号", needs_authorization: "待你扫码同意", unknown: "待检查" };
const nextText = { application: "申请开通所缺接口", begin: "授权所缺权限给我的助理", ready: "所选权限已就绪", inspect: "重新检查权限", unsupported: "需单独处理特殊权限" };

export function FeishuScopeRequest({ permissions, requestedScopes = null, busy, onRequest }) {
  const [selected, setSelected] = useState([]);
  const [group, setGroup] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => { setSelected([]); }, [requestedScopes]);
  const scopes = requestedScopes || selected;
  const plan = scopes.length ? feishuScopePlan(permissions, scopes) : null;
  const states = new Map((permissions?.items || []).flatMap(item => item.scopeStates || []).map(item => [item.scope, item]));
  const catalog = new Map();
  for (const item of FEISHU_PERMISSIONS) for (const scope of item.scopes) {
    if (!catalog.has(scope)) catalog.set(scope, { scope, groups: [], labels: [] });
    catalog.get(scope).groups.push(item.id); catalog.get(scope).labels.push(item.label);
  }
  const rows = [...catalog.values()].filter(row => requestedScopes ? requestedScopes.includes(row.scope)
    : (!group || row.groups.includes(group)) && `${row.scope} ${row.labels.join(" ")}`.toLowerCase().includes(search.toLowerCase()));
  return <section className="feishu-scope-request" aria-label="本次所需权限">
    <p className="subsystem-note">以你的身份办理。先由应用负责人开通用户身份接口，再由你同意授权；不会改用机器人身份。</p>
    {requestedScopes ? <p role="status">本次任务需要 {scopes.length} 项具体权限；只补缺失项，不扩大到业务组。</p> : <div className="feishu-scope-filters">
      <label>业务筛选<select value={group} disabled={busy} onChange={event => setGroup(event.target.value)}><option value="">全部业务（仅浏览）</option>{FEISHU_PERMISSIONS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <label>查找权限<input value={search} onChange={event => setSearch(event.target.value)} placeholder="权限名称或业务" /></label>
      <span>已选 {selected.length} 项 · 默认不选</span>
    </div>}
    <div className="feishu-scope-table"><table aria-label="具体权限与处理人"><thead><tr>{!requestedScopes ? <th>选择</th> : null}<th>本次权限</th><th>应用接口开通</th><th>你的授权</th></tr></thead><tbody>{rows.map(row => {
      const state = states.get(row.scope);
      return <tr key={row.scope}>{!requestedScopes ? <td><input type="checkbox" aria-label={`选择 ${row.scope}`} checked={selected.includes(row.scope)} disabled={busy || !selected.includes(row.scope) && selected.length >= 300} onChange={event => setSelected(value => event.target.checked ? [...value, row.scope] : value.filter(scope => scope !== row.scope))} /></td> : null}
        <td><code>{row.scope}</code><small>{row.labels.join(" / ")}</small></td><td>{appText[state?.appState] || "待检查"}</td><td>{state?.appState === "not_enabled" && state?.userState !== "granted" ? "接口开通后再授权" : userText[state?.userState] || "待检查"}</td></tr>;
    })}</tbody></table>{!rows.length ? <p>没有匹配的权限。</p> : null}</div>
    {plan ? <p className="subsystem-note" role="status">本次新增：待开通接口 {plan.missingApplicationScopes.length} 项，待你同意 {plan.missingUserScopes.length} 项；已授权保留 {plan.readyScopes.length} 项。{plan.unknownScopes.length ? `另有 ${plan.unknownScopes.length} 项待核验，暂不申请。` : ""}</p> : <p className="subsystem-note">请按任务提示选择具体权限；业务筛选不会自动选中或申请整组权限。</p>}
    <div className="feishu-auth-actions"><button type="button" disabled={busy || !plan || ["ready", "unsupported"].includes(plan.nextAction)} onClick={() => void onRequest(plan.nextAction === "inspect" ? {action:"inspect"} : {action:"request_scopes",scopes:plan.scopes})}>{plan ? nextText[plan.nextAction] : "先选择本次所需权限"}</button></div>
    {plan?.nextAction === "application" ? <p className="subsystem-note">处理人：应用负责人 / 管理员。飞书申请页请选择「用户身份」；提交后等待开通，开通后再由你扫码同意。</p> : plan?.nextAction === "begin" ? <p className="subsystem-note">处理人：当前用户。只新增所缺权限，保留已有授权；扫码后还会核验账号和实际权限。</p> : plan?.nextAction === "unsupported" ? <p className="subsystem-note">所选包含不能批量授权的特殊权限，请按官方接口指引单独处理，不会扩大申请范围。</p> : null}
    <p className="subsystem-note">接口与用户授权均就绪仍无法访问文档或表格时，请检查目标资源共享范围并联系资源所有者；重新扫码不能代替资源授权。完成授权后返回助理明确继续任务，历史写入不会自动重放。</p>
  </section>;
}
