import { useEffect, useId, useRef, useState } from "react";
import { CaretDown, Check, HandPalm, ShieldCheck, Sparkle, SpinnerGap } from "@phosphor-icons/react";
import "./task-authorization-settings.css";

const labels = { ask_user: "需要问我", full_access: "完全访问" };

export function TaskAuthorizationSettings({ desktopApi, employeeId, actorContextVersion, authenticated }) {
  const [authorizationState, setAuthorizationState] = useState(null);
  const authorization = authenticated && authorizationState?.employeeId === employeeId && authorizationState?.actorContextVersion === actorContextVersion
    ? authorizationState.authorization : null;
  function setAuthorization(value) { setAuthorizationState(value ? { employeeId, actorContextVersion, authorization: value } : null); }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);
  const menu = useRef(null);
  const dialog = useRef(null);
  const generation = useRef(0);
  const mutationEpoch = useRef(0);
  const busyRef = useRef(false);
  const titleId = useId();
  const unbound = !employeeId;
  const available = authenticated && Boolean(desktopApi?.taskAuthorization) && Boolean(employeeId);

  useEffect(() => {
    const current = ++generation.current;
    setAuthorization(null); setError(""); setConfirmation(null); setMenuOpen(false); setBusy(false); busyRef.current = false;
    if (!available) return undefined;
    const read = async () => {
      if (busyRef.current) return;
      const epoch = mutationEpoch.current;
      try {
        const response = await desktopApi.taskAuthorization({ employeeId, action: "read" });
        if (generation.current !== current || mutationEpoch.current !== epoch) return;
        if (!response?.ok || !response.authorization) throw Error();
        setAuthorization(response.authorization); setError("");
      } catch { if (generation.current === current && mutationEpoch.current === epoch) { setAuthorization(null); setError("无法读取服务端有效模式，请重试。"); } }
    };
    void read();
    const timer = setInterval(read, 5000);
    window.addEventListener("focus", read);
    return () => { generation.current++; clearInterval(timer); window.removeEventListener("focus", read); };
  }, [available, employeeId, actorContextVersion, desktopApi]);

  useEffect(() => {
    if (confirmation) { if (!dialog.current?.open) dialog.current?.showModal(); }
    else if (dialog.current?.open) { dialog.current.close(); trigger.current?.focus(); }
  }, [confirmation]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const panel = menu.current;
    panel.showPopover();
    const anchor = trigger.current.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    panel.style.left = `${Math.max(16, Math.min(anchor.left, window.innerWidth - bounds.width - 16))}px`;
    panel.style.top = `${Math.max(16, Math.min(anchor.top - bounds.height - 8, window.innerHeight - bounds.height - 16))}px`;
    panel.querySelector('[aria-checked="true"], button:not(:disabled)')?.focus();
    const closeOutside = event => { if (!root.current?.contains(event.target)) setMenuOpen(false); };
    document.addEventListener("pointerdown", closeOutside);
    return () => { document.removeEventListener("pointerdown", closeOutside); if (panel.isConnected && panel.matches(":popover-open")) panel.hidePopover(); };
  }, [menuOpen]);

  function menuKeyDown(event) {
    if (event.key === "Escape") { event.preventDefault(); setMenuOpen(false); trigger.current?.focus(); return; }
    if (event.key === "Tab") { event.preventDefault(); setMenuOpen(false); trigger.current?.focus(); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = [...menu.current.querySelectorAll("button:not(:disabled)")];
    const index = items.indexOf(document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  async function act(mode, token = "") {
    if (!available || !authorization || busyRef.current) return;
    setMenuOpen(false);
    if (mode === authorization.mode && !token) { trigger.current?.focus(); return; }
    const current = generation.current;
    mutationEpoch.current++; busyRef.current = true;
    setBusy(true); setError("");
    try {
      const prepare = mode === "full_access" && !token;
      const input = token ? { sessionId: confirmation.sessionId, expectedRevision: confirmation.expectedRevision, mode, token }
        : { sessionId: authorization.sessionId, expectedRevision: authorization.revision, ...(prepare ? {} : { mode }) };
      const response = await desktopApi.taskAuthorization({ employeeId, action: prepare ? "confirmation" : "change", input });
      if (generation.current !== current) return;
      if (!response?.ok) throw Error();
      if (prepare) setConfirmation(response.confirmation);
      else { setAuthorization(response.authorization); setConfirmation(null); trigger.current?.focus(); }
    } catch {
      if (generation.current === current) {
        setConfirmation(null); setAuthorization(null); setError("无法确认设置结果，正在重新读取服务端有效模式。");
        try {
          const latest = await desktopApi.taskAuthorization({ employeeId, action: "read" });
          if (generation.current !== current) return;
          if (!latest?.ok || !latest.authorization) throw Error();
          setAuthorization(latest.authorization); setError("");
        } catch { if (generation.current === current) setError("无法读取服务端结果，当前模式未知。请重试。"); }
      }
    } finally { if (generation.current === current) { busyRef.current = false; setBusy(false); } }
  }

  const ModeIcon = authorization?.mode === "full_access" ? ShieldCheck : HandPalm;
  return <div className="task-authorization-settings" ref={root}>
    <button ref={trigger} type="button" className={`task-authorization-trigger${authorization?.mode === "full_access" ? " is-full" : ""}`}
      data-unbound={unbound || undefined} aria-label="授权模式" aria-haspopup="menu" aria-expanded={menuOpen} disabled={!available || !authorization || busy}
      title={unbound ? "默认需要问我，选择员工后设置" : error || (authorization?.reason ? "身份或权限已变化，已恢复需要问我" : "当前任务的本地操作权限")}
      onClick={() => setMenuOpen(value => !value)} onKeyDown={event => { if (event.key === "ArrowDown") { event.preventDefault(); setMenuOpen(true); } }}>
      {busy ? <SpinnerGap size={14} className="spin" aria-hidden="true" /> : <ModeIcon size={14} aria-hidden="true" />}
      <span>{unbound ? "需要问我" : authorization ? labels[authorization.mode] : available ? error ? "权限暂不可用" : "读取中" : "权限不可用"}</span><CaretDown size={11} aria-hidden="true" />
    </button>
    {menuOpen ? <div ref={menu} popover="manual" className="task-authorization-menu" role="menu" aria-label="授权模式" onKeyDown={menuKeyDown}>
      <div className="task-authorization-menu-title">授权模式</div>
      {[
        { mode: "ask_user", title: "需要问我", detail: "需要确认时询问你", Icon: HandPalm },
        { mode: "auto_review", title: "替我决定", detail: "独立审核器尚未接入", Icon: Sparkle, disabled: true },
        { mode: "full_access", title: "完全访问", detail: "本地任务范围内免逐次确认", Icon: ShieldCheck },
      ].map(({ mode, title, detail, Icon, disabled }) => <button key={mode} type="button" role="menuitemradio" aria-checked={authorization?.mode === mode}
        disabled={disabled} className={mode === "full_access" ? "is-full" : ""} onClick={() => act(mode)}>
        <Icon size={16} aria-hidden="true" /><span><strong>{title}</strong><small>{detail}</small></span>
        {authorization?.mode === mode ? <Check size={14} aria-hidden="true" /> : null}
      </button>)}
    </div> : null}
    {error ? <span className="task-authorization-error" role="alert">{error}</span> : null}
    <dialog ref={dialog} className="task-authorization-dialog" onCancel={event => { event.preventDefault(); if (!busy) setConfirmation(null); }} aria-labelledby={titleId}>
      <ShieldCheck size={24} className="task-authorization-dialog-icon" aria-hidden="true" />
      <h3 id={titleId}>开启完全访问？</h3>
      <p>允许员工在当前任务的本地工作区内操作，无需逐次确认。Center 与业务系统权限保持不变。</p>
      <footer><button type="button" autoFocus disabled={busy} onClick={() => setConfirmation(null)}>取消</button>
        <button type="button" className="task-authorization-confirm" disabled={busy || !confirmation} onClick={() => act("full_access", confirmation.token)}>{busy ? "正在确认…" : "开启完全访问"}</button></footer>
    </dialog>
  </div>;
}
