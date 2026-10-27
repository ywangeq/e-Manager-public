import { PersonalAutomationRuns } from "./PersonalAutomationRuns.jsx";
import { AutomationTaskHeader } from "./AutomationTaskHeader.jsx";
import { AutomationScheduleSettings } from "./AutomationScheduleSettings.jsx";
import { AutomationSettingsDialog } from "./AutomationSettingsDialog.jsx";
import { AutomationRequirementsSettings } from "./AutomationRequirementsSettings.jsx";
import { LocalCalendarTask } from "./LocalCalendarTask.jsx";
import { matchesWorkbenchAutomation } from "../lib/workbenchAutomationScope.js";
import { useEffect, useRef, useState } from "react";
import { ArrowClockwise, Stop } from "@phosphor-icons/react";

import { sortedAutomations, automationNextLabel, automationTaskTitle } from "../lib/automationCalendar.js";
import { AutomationCalendar } from "./AutomationCalendar.jsx";

const STATES = {migration_pending:"迁移待确认",active:"已启用",paused:"已暂停",disabled:"已禁用",exhausted:"已结束",attention_required:"需要处理"};
export function PersonalAutomationsPanel({tasks = [], selectedAutomationId = "", employeeId = "all", renderTaskDetail, desktopApi = window.desktopChannel, cockpitMode = false, selectedOnly = false, workbenchScope = null, initialAutomations = null}) {
  const [settingsId,setSettingsId]=useState("");
  const [localPresent,setLocalPresent]=useState(false);
  const [page,setPage] = useState(() => ({automations:Array.isArray(initialAutomations) ? initialAutomations : [],notifications:[]}));
  const [busy,setBusy] = useState(false), [error,setError] = useState("");
  const [readFailed,setReadFailed]=useState(false);
  const [manualNotice,setManualNotice]=useState("");
  const manualRequests=useRef(new Map());
  const [loaded,setLoaded] = useState(() => Array.isArray(initialAutomations));
  const [view,setView] = useState("list");
  const [activeId,setActiveId] = useState(selectedAutomationId);
  const [refreshing,setRefreshing] = useState(false);
  const [now,setNow] = useState(Date.now);
  const refreshPending = useRef(false);
  useEffect(() => setActiveId(selectedAutomationId), [selectedAutomationId]);
  const alive = useRef(true);
  useEffect(() => { alive.current=true; refresh(); const timer=window.setInterval(() => {if(document.visibilityState === "visible") refresh();},60000); return () => {alive.current=false;window.clearInterval(timer);}; },[]);
  async function call(request) {
    const result = await desktopApi?.personalAutomations?.(request);
    if (!result?.ok) throw new Error(result?.status || "personal_automation_unavailable");
    return result;
  }
  async function refresh() { if (refreshPending.current) return; refreshPending.current=true;setRefreshing(true); try { const value = await call({action:"list"}); if (alive.current) {setPage(value);setError("");setReadFailed(false);setLoaded(true);setNow(Date.now());} } catch { if (alive.current) {setReadFailed(true);setError("暂时无法更新定时任务；已显示的列表可能不是最新状态，请稍后刷新。");} } finally {refreshPending.current=false;if(alive.current)setRefreshing(false);} }
  function openSettings(id) {
    setError("");
    setSettingsId(id);
  }
  async function act(fn) {
    setBusy(true);setError("");
    try { await fn(); if (alive.current) await refresh(); }
    catch (e) { if (alive.current) setError(({personal_automation_input_unavailable:"原指令暂时无法读取，请检查来源任务。",personal_automation_revision_conflict:"定时设置已变化，请刷新后重试。",personal_automation_busy:"这项安排有正在执行或待核对的任务，请先查看任务状态。",personal_automation_terminal:"当前任务状态不支持此操作，请刷新并查看需要处理的原因。",personal_automation_actor_changed:"登录身份或中心已变化，请重新进入当前账号的任务。",authentication_required:"登录已失效，请重新登录后再试。"})[e.message] || "操作结果暂未确认，请刷新核对当前设置后再试。"); }
    finally { if (alive.current) setBusy(false); }
  }
  async function runOnce(rule) {
    setBusy(true);setError("");setManualNotice("");
    const requestId=manualRequests.current.get(rule.automationId) || crypto.randomUUID();
    manualRequests.current.set(rule.automationId,requestId);
    try {
      await call({action:"runOnce",automationId:rule.automationId,input:{expectedRevision:rule.revision,requestId}});
      if(alive.current){manualRequests.current.delete(rule.automationId);setManualNotice("已提交一次执行；原定时安排不变。请在任务列表查看进度，执行结果会进入待我处理。");await refresh();}
    } catch(e) {
      if(e.message === "personal_automation_submission_unknown"){manualRequests.current.delete(rule.automationId);if(alive.current)await refresh();}
      if(alive.current)setError(({personal_automation_busy:"上一轮仍在执行，请完成后再试。",personal_automation_submission_unknown:"本次提交结果待确认，可在任务列表查看；再次点击将发起一次独立的新执行。",
        personal_automation_not_active:"本机手动执行尚未启用，请更新后再试。",personal_automation_authorization_changed:"权限或技能版本已变化，请重新设置任务。",
        personal_automation_input_unavailable:"原指令已不可读取，无法执行。",personal_automation_revision_conflict:"定时设置已变化，请刷新后重试。",
        personal_automation_device_unavailable:"本机执行连接不可用，未能启动，请检查连接后重试。"})[e.message] || "本次提交未确认，请刷新后重试；重试沿用同一次请求，避免重复执行。");
    } finally {if(alive.current)setBusy(false);}
  }
  const scopedRules = sortedAutomations(page.automations.filter(a => (employeeId === "all" || a.employeeId === employeeId) && matchesWorkbenchAutomation(a, workbenchScope)), now);
  const ruleSource = a => tasks.find(t => t.id === a.sourceTaskId);
  const visibleRules=scopedRules.filter(rule=>!selectedOnly || rule.automationId===activeId);
  const settingsRule = scopedRules.find(a => a.automationId === settingsId);
  return <section aria-label="个人定时任务" className={`personal-automations-panel${cockpitMode ? " is-cockpit" : ""}`}>
    {view === "settings" ? <p>定时安排保存在这台电脑；暂停或退出后不再发起新任务，错过不补跑。</p> : null}
    <div className="automation-panel-toolbar"><div className="automation-view-toggle" aria-label="定时任务视图">{(selectedOnly || workbenchScope ? [["list","任务列表"],["settings","定时设置"]] : [["list","任务列表"],["week","周历"],["settings","定时设置"]]).map(([id,label]) => <button type="button" key={id} aria-pressed={view === id} onClick={() => {setView(id);setNow(Date.now());}}>{label}</button>)}</div><button type="button" className={`automation-refresh${refreshing ? " is-refreshing" : ""}`} disabled={busy || refreshing} aria-label="刷新定时任务" title="刷新" onClick={refresh}><ArrowClockwise size={17} aria-hidden="true" /></button></div>
    {!workbenchScope && view === "week" ? <AutomationCalendar automations={scopedRules} tasks={tasks} now={now} desktopApi={desktopApi} employeeId={employeeId} selectedId={settingsId} onSelect={openSettings} /> : null}
    {!workbenchScope && !selectedOnly && view === "settings" && desktopApi?.localCalendar ? <LocalCalendarTask desktopApi={desktopApi} revision={now} employeeId={employeeId} onPresence={setLocalPresent}/> : null}
    {error && <p role="alert">{error}</p>}
    {manualNotice && <p role="status">{manualNotice}</p>}
    {!loaded && !error && <p role="status">正在读取个人定时任务…</p>}
    {loaded && !error && scopedRules.length === 0 && !localPresent && <p>{workbenchScope ? workbenchScope.taskIds.length ? "暂未找到与当前任务明确关联的定时规则。" : "请先选择工作台任务，再查看它的定时任务。" : "还没有个人定时任务。"}</p>}
    {workbenchScope && loaded && !error ? <div className="automation-member-summary" aria-label="当前任务定时规则数量">{[...new Set(scopedRules.map(rule => rule.employeeId))].map(id => <span key={id}>{workbenchScope.employeeNames?.[id] || tasks.find(t => t.employeeId === id)?.employeeName || "数字员工"} · {scopedRules.filter(a => a.employeeId === id && a.state === "active").length} 项已启用 / {scopedRules.filter(a => a.employeeId === id).length} 项规则</span>)}</div> : null}
    {view === "list" && loaded ? <PersonalAutomationRuns rules={visibleRules} tasks={tasks} notifications={page.notifications} desktopApi={desktopApi} revision={now} renderTaskDetail={renderTaskDetail} onRead={({automationId,taskId})=>setPage(previous=>({...previous,notifications:previous.notifications.map(notice=>notice.automationId===automationId && notice.taskId===taskId?{...notice,readAt:new Date().toISOString()}:notice)}))}/> : null}
    {visibleRules.filter(a => view === "settings").map((a, index) => <article key={a.automationId} className={`my-task-lane automation-task-row ${a.state === "active" ? "is-enabled" : "is-disabled"}${a.automationId === activeId ? " is-selected-automation" : ""}`}>
      <AutomationTaskHeader employeeName={workbenchScope?.employeeNames?.[a.employeeId] || tasks.find(t=>t.employeeId===a.employeeId)?.employeeName || a.employeeId} status={a.reasonCode === "submission_unknown" && a.state === "attention_required" ? "上次执行状态暂不可用" : a.state==="active"?"":STATES[a.state] || "未知状态"} enabled={a.state==="active"} disabled={busy || readFailed || a.historyOnly || !["active","paused","attention_required"].includes(a.state)} onToggle={()=>act(()=>call({action:"change",automationId:a.automationId,input:{action:a.state==="active"?"pause":"resume",expectedRevision:a.revision}}))} label={`${tasks.find(t=>t.employeeId===a.employeeId)?.employeeName || "数字员工"} · 第 ${index+1} 项定时任务`} actions={<button type="button" className="personal-automation-action" aria-expanded={settingsId===a.automationId} onClick={()=>openSettings(settingsId===a.automationId?"":a.automationId)}>设置</button>}/>
      <p>{automationTaskTitle(a,tasks)}</p>
      {workbenchScope ? <p className="automation-source-task">来源任务：{ruleSource(a)?.taskTitle || "来源任务暂未加载"}{workbenchScope.taskIds.some(id => [a.sourceTaskId, a.lastTaskId].includes(id)) ? " · 关联当前任务" : ""}</p> : null}
      <p className="automation-next-time">{automationNextLabel(a, now)}</p>
      <p>每 {a.intervalSeconds % 3600 === 0 ? `${a.intervalSeconds/3600} 小时` : a.intervalSeconds % 60 === 0 ? `${a.intervalSeconds/60} 分钟` : `${a.intervalSeconds} 秒`} · 已运行 {a.runCount}/{a.maxRuns} 次 · 至 {new Date(a.expiresAt).toLocaleString()}</p>
      <p>执行时段：全天 · 时区：{a.timezone}</p>
      {a.reasonCode && a.reasonCode !== "submission_unknown" && <p>需要处理：{({input_unavailable:"原指令不可用",authorization_changed:"调用权限已变化",execution_unavailable:"任务暂时无法提交",limit_reached:"达到运行边界",submission_unknown:"上次执行状态暂不可用"})[a.reasonCode] || "请检查任务"}</p>}
      <div className="personal-automation-actions">
        {a.dispatchOwner==="device" && a.manualExecutionAvailable===true ? <button type="button" className="personal-automation-action" disabled={busy || readFailed} onClick={()=>void runOnce(a)}>立即执行一次</button> : null}
        {!["disabled","exhausted"].includes(a.state) && <>
          <button type="button" className="personal-automation-action is-danger" disabled={busy || readFailed} onClick={() => act(() => call({action:"change",automationId:a.automationId,input:{action:"disable",expectedRevision:a.revision}}))}><Stop size={14} aria-hidden="true" />禁用</button>
        </>}
      </div>
    </article>)}
    {settingsRule ? <AutomationSettingsDialog title={`${automationTaskTitle(settingsRule,tasks)} · 定时任务设置`} busy={busy} onClose={()=>setSettingsId("")}>
      <AutomationTaskHeader employeeName={tasks.find(t=>t.employeeId===settingsRule.employeeId)?.employeeName || settingsRule.employeeId} status={settingsRule.reasonCode === "submission_unknown" && settingsRule.state === "attention_required" ? "上次执行状态暂不可用" : settingsRule.state==="active"?"":STATES[settingsRule.state] || "未知状态"} enabled={settingsRule.state==="active"} disabled={busy || readFailed || settingsRule.historyOnly || !["active","paused","attention_required"].includes(settingsRule.state)} onToggle={()=>act(()=>call({action:"change",automationId:settingsRule.automationId,input:{action:settingsRule.state==="active"?"pause":"resume",expectedRevision:settingsRule.revision}}))} label="定时任务"/>
      {page.requirementsAvailable ? <AutomationRequirementsSettings key={settingsRule.automationId} automationId={settingsRule.automationId} desktopApi={desktopApi} onSaved={refresh} onBusyChange={setBusy}/> : null}
      <AutomationScheduleSettings key={settingsRule.automationId} intervalMinutes={settingsRule.intervalSeconds/60} readOnly onCancel={()=>setSettingsId("")} readOnlyNote={["disabled","exhausted"].includes(settingsRule.state)?"这项任务已禁用或结束，仅可查看原有设置。":"此任务执行端目前支持暂停与恢复，频率和时段编辑尚待接入。"}/>
      {manualNotice?<p role="status">{manualNotice}</p>:null}
      {error?<p role="alert">{error}</p>:null}
    </AutomationSettingsDialog> : null}
  </section>;
}
