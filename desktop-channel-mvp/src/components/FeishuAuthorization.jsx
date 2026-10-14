import { useEffect, useRef, useState } from "react";
import { FEISHU_PERMISSIONS } from "../../shared/feishu-authorization-scopes.mjs";

const phaseText = {
  idle: "业务权限来自官方 CLI 能力目录；实际授权以飞书页面和应用获批权限为准。",
  starting: "正在申请授权二维码…", waiting: "请用飞书扫码，并在飞书页面确认本次权限。",
  verifying: "授权已返回，正在匹配企业账号并检查权限…",
  complete: "扫码授权和账号匹配已通过。助理可用能力以 Center 已启用的 Tool 和已挂载的 Skill 为准。",
  permissions_changed: "登录已完成，但已有权限发生缺失，请在飞书授权页确认并重新授权；不视为全部权限保留成功。",
  permissions_unavailable: "账号已关联，但权限暂无法核验，请刷新权限检查。",
  partial: "账号已关联，部分申请权限未授予，请查看下面的权限状态。",
  account_blocked: "授权账号未通过企业身份校验，请确认使用同一账号。",
  expired: "二维码已过期，请重新申请。", failed: "授权未完成，可能被取消、拒绝或网络中断，可重新申请。",
  setup_expired: "应用配置二维码已过期，请重新检测配置；尚未配置时可重新生成。",
  existing_login_unverified: "检测到本机已有登录，请先点击下方关联/检查按钮核验账号。登录失效或账号不同，请在 Group 重新连接后再申请。",
  app_permissions_unavailable: "暂时无法读取应用已开通的权限，请重新检测后再扫码。",
  needs_app_permission: "所选能力尚无应用已开通的权限，请先在飞书应用后台开通所需权限。",
  installing: "正在安装官方 CLI，完成后自动重新检测…",
  configuring: "正在配置飞书应用…",
  configuring_browser: "请在浏览器完成应用创建，完成后自动重新检测。配置期间请勿同时修改本机 CLI 配置。",
  configuration_blocked: "已有应用或无法确认配置状态，请使用已有配置并重新检测。",
  configuration_check_failed: "应用配置已保存，但连接检查未通过。请检查应用状态、网络与后台权限后重新检测；尚未完成账号授权。",
  node_missing: "未检测到 Node.js，请从官方入口安装后重新检测。",
  setup_failed: "安装或配置未完成，请检查网络并重新检测后重试。取消不会撤销已完成的本机安装或应用创建。",
  cli_missing: "内置官方 CLI 不可用，请更新 Group Studio。",
};
const permissionText = { cli_granted: "待确认账号", granted: "已授权", needs_authorization: "待扫码授权", needs_app_permission: "应用未开通", partial: "部分开通或授权", unknown: "暂无法确认" };

export function FeishuAuthorization({ desktopApi, onAssociate, associationBusy = false, associationEnabled = false, associationState = "", associationLabel = "确认账号" }) {
  const [snapshot, setSnapshot] = useState({ phase: "idle", permissions: { phase: "unknown", items: [] } });
  const selected = FEISHU_PERMISSIONS.map(item => item.id);
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [error, setError] = useState("");
  const [applicationMode, setApplicationMode] = useState("existing");
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [repairApplication, setRepairApplication] = useState(false);
  const actionRef = useRef(null);
  const pending = useRef(false);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const refreshRef = useRef(autoRefresh);
  refreshRef.current = autoRefresh;
  const enabled = Boolean(desktopApi?.feishuAuthorization);
  const active = ["starting", "waiting", "verifying", "installing", "configuring", "configuring_browser"].includes(snapshot.phase);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const send = async input => {
      if (pending.current) return;
      pending.current = true;
      setBusy(true); setError("");
      try {
        const result = await desktopApi.feishuAuthorization(input);
        if (current) { if (result?.ok) setSnapshot(result); else setError("操作暂未完成，请重试。"); }
      } catch { if (current) setError("连接服务暂不可用。"); }
      finally { pending.current = false; if (current) setBusy(false); }
    };
    actionRef.current = send;
    void send({ action: "inspect" });
    let refreshes = 0;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      setClock(Date.now());
      if (["starting", "waiting", "verifying", "installing", "configuring", "configuring_browser"].includes(snapshotRef.current.phase)) void send({ action: "status" });
      // Bound automatic refresh while this panel is open; no background endless flow.
      else if (snapshotRef.current.phase === "expired" && refreshRef.current && refreshes < 3) {
        refreshes++; void send({ action: "refresh" });
      }
    }, 1000);
    return () => {
      current = false; actionRef.current = null; window.clearInterval(timer);
      void desktopApi.feishuAuthorization({ action: "cancel" }).catch(() => {});
    };
  }, [desktopApi, enabled]);
  useEffect(() => { setAppSecret(""); void actionRef.current?.({ action: "inspect" }); }, [associationState]);
  const configureExisting = event => {
    event.preventDefault();
    const input = { action: "configure_existing", appId: appId.trim(), appSecret };
    setAppSecret("");
    void actionRef.current?.(input);
  };
  const act = (action) => actionRef.current?.(action === "begin" ? { action, permissions: selected } : { action });
  const items = FEISHU_PERMISSIONS.map(item => {
    const state = snapshot.permissions?.items?.find(value => value.id === item.id)?.state || "unknown";
    const evidence = snapshot.permissions?.items?.find(value => value.id === item.id) || {};
    return { ...item, ...evidence, state: state === "granted" && associationState !== "authenticated" ? "cli_granted" : state };
  });
  const step = snapshot.setup?.cli !== "installed" ? 1 : snapshot.setup?.app !== "configured" ? 2 : 3;
  const complete = items.every(item => item.state === "granted");
  const associate = async () => { await onAssociate?.(); void act("inspect"); };
  const applicationForm = <form className="feishu-app-config" onSubmit={configureExisting}>
            <label>App ID<input autoComplete="off" value={appId} disabled={busy || active} onChange={event => setAppId(event.target.value)} placeholder="cli_…" required /></label>
            <label>App Secret<input type="password" autoComplete="new-password" value={appSecret} disabled={busy || active} onChange={event => setAppSecret(event.target.value)} required /></label>
            <p className="subsystem-note">在飞书应用后台的「凭证与基础信息」获取。保存应用配置后仍需扫码授权。</p>
            <button type="submit" disabled={busy || active || !/^cli_[a-zA-Z0-9]{6,128}$/.test(appId.trim()) || !appSecret.trim()}>保存已有应用配置</button>
          </form>;
  return <div className="feishu-authorization">
    <h4>连接你的飞书</h4>
    <ol className="feishu-step-progress" aria-label="飞书配置进度">{["检查内置能力", "配置应用", "确认账号与授权"].map((label, index) => {
      const number = index + 1;
      const state = number < step || number === 3 && complete ? "done" : number === step ? "current" : "pending";
      const text = { done: "已完成", current: "当前步骤", pending: "待完成" }[state];
      return <li key={label} aria-current={number === step ? "step" : undefined}><i className="feishu-status-light" data-state={state} role="img" title={text} aria-label={text} /><strong>{number} · {label}</strong></li>;
    })}</ol>
    <div className="feishu-current-step">
      {step === 1 ? <>
        <p className="subsystem-note">官方 CLI 随 Group Studio 安装；配置和授权按当前 Group 用户独立保存。</p>

        <button type="button" disabled={!enabled || busy || active} onClick={() => act("inspect")}>重新检测</button>
        {snapshot.phase === "node_missing" ? <a href="https://nodejs.org/zh-cn/download" target="_blank" rel="noreferrer">安装 Node.js</a> : null}
      </> : step === 2 ? <>
        <p className="subsystem-note">首次连接可扫码创建新应用，或使用已有应用。当前 Group 账号已有配置时自动复用，凭证仅保存在本机。</p>
        {snapshot.setup?.app === "missing" ? <>
          <div className="feishu-auth-actions">
            <button type="button" disabled={busy || active} aria-pressed={applicationMode === "existing"} onClick={() => setApplicationMode("existing")}>使用已有应用</button>
            <button type="button" disabled={busy || active} aria-pressed={applicationMode === "new"} onClick={() => { setApplicationMode("new"); setAppSecret(""); }}>扫码创建新应用</button>
          </div>
          {applicationMode === "existing" ? applicationForm : <button type="button" disabled={busy || active} onClick={() => act("configure")}>生成应用配置二维码</button>}
        </> : null}
        {snapshot.phase === "configuring_browser" ? <button type="button" disabled={busy} onClick={() => act("open")}>打开应用创建引导</button> : null}
        <a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer">飞书应用管理</a>

        <button type="button" disabled={busy || active} onClick={() => act("inspect")}>重新检测配置</button>
      </> : <>
        <p className="subsystem-note">扫码连接你的飞书账号，申请所需业务权限。实际操作以飞书当前用户权限为准。</p>
        {associationState !== "authenticated" ? <><button type="button" disabled={busy || active} onClick={() => { setRepairApplication(value => !value); setAppSecret(""); }}>修正已有应用凭证</button>{repairApplication ? <><p className="subsystem-note">填写当前已配置应用的同一 App ID，只更新本机凭证。</p>{applicationForm}</> : null}</> : null}
        <div className="feishu-permission-list" aria-label="飞书业务权限">{items.map(item => <details key={item.id}>
          <summary><strong>{item.label}</strong><small>{item.totalCount ? `已授权 ${item.grantedCount}/${item.totalCount}${item.unknownCount ? ` · 未知 ${item.unknownCount}` : ""}` : permissionText[item.state]}</small><i className="feishu-status-light" data-state={item.state === "granted" ? "done" : ["partial", "cli_granted", "needs_authorization", "needs_app_permission"].includes(item.state) ? "current" : "pending"} role="img" title={permissionText[item.state]} aria-label={`${item.label}：${permissionText[item.state]}`} /></summary>
          <table aria-label={`${item.label}权限明细`}><thead><tr><th>官方权限</th><th>应用</th><th>当前用户</th></tr></thead><tbody>{item.scopeStates?.map(scope => <tr key={scope.scope}><td><code>{scope.scope}</code></td><td>{{ enabled: "已开通", not_enabled: "未开通", unknown: "未知" }[scope.appState]}</td><td>{permissionText[scope.userState]}</td></tr>)}</tbody></table>
        </details>)}</div>
        {snapshot.permissions?.phase === "unavailable" ? <p className="subsystem-note">应用或账号权限部分无法核验；已确认的授权保留，查询失败不代表未开通。</p> : null}
        {items.some(item => item.missingAppCount > 0) ? <p className="subsystem-note">部分操作的应用权限未开通；已授权的操作仍可使用。按实际任务缺少的权限补充即可，无需开通整组。<a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer">打开应用权限管理</a></p> : null}
        {snapshot.retainedScopeCount > 0 ? <p className="subsystem-note">保留已有 {snapshot.retainedScopeCount} 项授权，申请上述业务权限。</p> : null}
        <div className="feishu-auth-actions">
          <button type="button" disabled={!enabled || !associationEnabled || busy || active || associationBusy} onClick={() => void associate()}>{associationBusy ? "正在确认…" : associationLabel}</button>
          <button type="button" disabled={!enabled || busy || active || associationBusy} onClick={() => act("begin")}>{snapshot.phase === "expired" ? "重新生成二维码" : "生成二维码 / 授权业务权限"}</button>
          <button type="button" disabled={!enabled || busy || active} onClick={() => act("inspect")}>检查权限</button>
          <label><input type="checkbox" checked={autoRefresh} onChange={event => setAutoRefresh(event.target.checked)} />二维码到期自动刷新</label>
        </div>
      </>}
      {["waiting", "configuring_browser"].includes(snapshot.phase) && snapshot.qrImage ? <div className="feishu-qr"><img src={snapshot.qrImage} alt={snapshot.phase === "configuring_browser" ? "飞书应用配置二维码" : "飞书登录授权二维码"} /><div><strong>{snapshot.phase === "configuring_browser" ? "扫码配置新应用" : "扫码授权当前账号"}</strong><p>剩余 {Math.max(0, Math.ceil((snapshot.expiresAt - clock) / 1000))} 秒</p><button type="button" disabled={busy} onClick={() => act("open")}>{snapshot.phase === "configuring_browser" ? "浏览器打开应用配置" : "浏览器打开授权页"}</button></div></div> : null}
      {snapshot.phase !== "idle" ? <p className="subsystem-note" role="status">{phaseText[snapshot.phase]}</p> : null}
      {active ? <button type="button" disabled={busy} onClick={() => { setAutoRefresh(false); void act("cancel"); }}>取消当前操作</button> : null}
      {error ? <p className="subsystem-action-error" role="alert">{error}</p> : null}
    </div>
  </div>;
}
