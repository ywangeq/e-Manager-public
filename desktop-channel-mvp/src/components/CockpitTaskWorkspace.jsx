import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowClockwise, X } from "@phosphor-icons/react";
import { GroupPendingCard } from "./GroupPendingCard.jsx";
import { TaskListRow } from "./TaskListRow.jsx";
import { TaskDetails } from "./MyTasksSheet.jsx";
import { PersonalAutomationsPanel } from "./PersonalAutomationsPanel.jsx";
import { cockpitLoadedWorkItems, cockpitFilterItems, cockpitTaskTitle } from "../lib/personalCockpitModel.js";
import { isDesktopMyTaskCancelableStatus } from "../../shared/desktop-my-tasks.mjs";
import { runStatusLabel } from "../lib/groupRunHistory.js";
import { cockpitStatusTone } from "../lib/cockpitStatusTone.js";
import { cockpitRecordTimeLabel } from "../lib/cockpitProgressPresentation.js";
import { useAutomationReportRead } from "../hooks/useAutomationReportRead.js";
import "./cockpit-task-workspace.css";

export function CockpitTaskWorkspace({ myTasks, sources, desktopApi, filter, onFilter, selectedTaskId, onSelectTask, selectedAutomation, onOpenGoal, onOpenAutomation, onOpenInteraction, employees = [] }) {
  const detailRef = useRef(null);
  const selectedRecordRef = useRef(null);
  const [query, setQuery] = useState("");
  const items = useMemo(() => cockpitLoadedWorkItems(myTasks, sources), [myTasks.page, myTasks.phase, sources.goals, sources.goalPhase, sources.automations, sources.automationPhase, sources.interactions, sources.interactionPhase, sources.notifications]);
  const rows = cockpitFilterItems(items, filter, query, employees);
  const currentRecord = rows.find(row => ["task", "delivery"].includes(row.kind) && row.item.id === selectedTaskId);
  useEffect(() => { if (currentRecord) selectedRecordRef.current = { row: currentRecord, filter, query }; }, [currentRecord, filter, query]);
  const selectedRecord = currentRecord || (myTasks.details?.[selectedTaskId]?.phase === "ready" &&
    selectedRecordRef.current?.row.kind === "delivery" && selectedRecordRef.current?.row.item.id === selectedTaskId &&
    selectedRecordRef.current.filter === filter && selectedRecordRef.current.query === query ? selectedRecordRef.current.row : null);
  const selected = myTasks.phase !== "error" ? selectedRecord?.item : null;
  useEffect(() => {
    if (!selected || myTasks.phase === "error") return;
    const release = myTasks.retainDetail?.(selected);
    void myTasks.loadDetail?.(selected);
    return release;
  }, [selected?.id, selected?.employeeId, selected?.revision, selected?.status, myTasks.phase, myTasks.loadDetail, myTasks.retainDetail]);
  useEffect(() => {
    if (!selected || !detailRef.current) return;
    detailRef.current.scrollTop = 0;
    if (window.matchMedia("(max-width: 860px)").matches) detailRef.current.scrollIntoView({ block: "start", behavior: "instant" });
  }, [selected?.id]);
  const selectedDelivery = selectedRecord?.kind === "delivery" ? selectedRecord : null;
  const deliveryError = useAutomationReportRead({ desktopApi,
    automationId: selectedDelivery?.item.automationId, taskId: selectedDelivery?.item.id,
    ready: myTasks.details?.[selected?.id]?.phase === "ready" && !myTasks.details?.[selected?.id]?.stale,
    onRead: sources.reportRead,
  });
  const queue = myTasks.page.queues?.find((item) => item.employee.id === selected?.employeeId);
  const position = queue?.queuedTaskIds.indexOf(selected?.id) ?? -1;
  function move(direction) {
    if (!queue?.reorderable || position < 0 || position + direction < 0 || position + direction >= queue.queuedTaskIds.length) return;
    const ids = [...queue.queuedTaskIds];
    [ids[position], ids[position + direction]] = [ids[position + direction], ids[position]];
    void myTasks.reorder(queue, ids);
  }
  const renderDetail = (task, state) => <TaskDetails task={task} state={state} feedbackState={myTasks.feedbackStates?.[task.id]} onFeedback={myTasks.submitFeedback} onInspectArtifact={myTasks.inspectArtifact} onDeliverArtifact={myTasks.deliverArtifact} />;
  if (filter === "automations") return <section className="cockpit-workspace"><h2>我的定时任务</h2>{desktopApi ? <PersonalAutomationsPanel cockpitMode initialAutomations={sources.automationPhase === "ready" ? sources.automations : null} desktopApi={desktopApi} tasks={myTasks.page.tasks} selectedAutomationId={selectedAutomation?.automationId} renderTaskDetail={renderDetail} /> : <p className="cockpit-empty">浏览器预览未连接定时任务。请在已登录的桌面端查看运行记录、暂停或恢复。</p>}</section>;
  return <section className="cockpit-workspace">
    <div className="cockpit-work-filters">
      <div role="group" aria-label="任务状态">{[["all", "全部"], ["attention", "待我处理"], ["active", "执行中"], ["queued", "排队中"], ["recent", "最近结束"]].map(([id, label]) => <button type="button" aria-pressed={filter === id} key={id} onClick={() => onFilter(id)}>{label}</button>)}</div>
      <input aria-label="搜索任务或执行者" placeholder="搜索任务或执行者" value={query} onChange={(event) => setQuery(event.target.value)} />
    </div>
    <p className="cockpit-source-note">当前已加载的任务、目标与未读汇报；Group 内部步骤在目标详情查看。</p>
    {sources.notifications?.length >= 100 ? <p className="cockpit-source-note">本次显示最多 100 条汇报，未读优先；打开后自动已阅，刷新可继续查看。</p> : null}
    {myTasks.phase === "error" || sources.goalPhase === "error" || sources.automationPhase === "error" || ["error", "partial"].includes(sources.interactionPhase) ? <p role="status" className="cockpit-source-error">{sources.interactionPhase === "partial" ? "Group 待办暂不可用，员工待办仍可处理。" : "部分来源暂不可用，列表仅显示已成功读取的来源。"}</p> : null}
    <div className={`cockpit-work-layout${selected ? " has-detail" : ""}`}><div className="cockpit-work-list-pane"><div className="cockpit-work-list">{rows.map((row) => {
      if (row.kind === "group_interactions") return <GroupPendingCard key={`${myTasks.actorIdentity}:${row.key}`} entry={row} employees={employees} onOpenInteraction={onOpenInteraction} onOpenGoal={onOpenGoal} />;
      const steps = row.item.projection?.steps || [];
      const progress = steps.length ? `${steps.filter((step) => step.status === "completed").length}/${steps.length} 步已完成` : "";
      return <TaskListRow key={row.key} title={row.title}
        selected={selectedTaskId === row.item.id && ["task", "delivery"].includes(row.kind)}
        expanded={["task", "delivery"].includes(row.kind) ? selectedTaskId === row.item.id : undefined}
        onSelect={() => row.kind === "interaction" ? onOpenInteraction?.(row.item) : row.kind === "goal" ? onOpenGoal(row.item.goalId) : row.kind === "automation" ? onOpenAutomation(row.item) : onSelectTask(selectedTaskId === row.item.id ? "" : row.item.id)}
        subtitle={<>{row.kind === "interaction" ? row.action : row.kind === "goal" ? "Group 协作" : row.kind === "automation" ? "定时规则异常" : row.item.employeeName || "数字员工"}{progress ? ` · ${progress}` : ""}{row.kind !== "goal" && row.item.nextGate ? ` · ${row.item.nextGate}` : ""}</>}
        meta={cockpitRecordTimeLabel(row)} tone={cockpitStatusTone(row.status)}
        statusLabel={row.kind === "interaction" ? row.action : row.status === "attention_required" ? "需要处理" : (row.kind === "task" ? row.item.statusLabel : null) || runStatusLabel(row.status)} />;
    })}</div>
    {!rows.length ? <p className="cockpit-empty">{myTasks.phase === "loading" || sources.goalPhase === "loading" ? "正在同步工作事项…" : "当前范围没有匹配的工作事项。"}</p> : null}
    </div>
    {selected && myTasks.phase !== "error" ? <section ref={detailRef} className="cockpit-work-detail" aria-label="任务详情">
      <header><div><small>{selected.employeeName || "数字员工"}</small><h2>{cockpitTaskTitle(selected)}</h2></div><button type="button" aria-label="收起任务详情" title="收起详情" onClick={() => onSelectTask("")}><X size={18} /></button></header>
      <div className="cockpit-detail-actions">
        <button type="button" disabled={myTasks.busy} onClick={() => void myTasks.loadDetail?.(selected, { force: true })}><ArrowClockwise size={14} />刷新详情</button>
        {selected.status === "queued" ? <><button type="button" disabled={myTasks.busy || !queue?.reorderable || position <= 0} onClick={() => move(-1)}>上移</button><button type="button" disabled={myTasks.busy || !queue?.reorderable || position < 0 || position >= queue.queuedTaskIds.length - 1} onClick={() => move(1)}>下移</button></> : null}
        {isDesktopMyTaskCancelableStatus(selected.status) ? <button type="button" disabled={myTasks.busy || myTasks.cancelingTaskIds?.has(selected.id)} onClick={() => void myTasks.cancel(selected)}>{selected.status === "queued" ? "移出队列" : "停止任务"}</button> : null}
      </div>
      {deliveryError ? <p role="alert">{deliveryError}</p> : null}
      {myTasks.error ? <p role="alert">{myTasks.error}</p> : null}
      {renderDetail(selected, myTasks.details?.[selected.id])}
    </section> : null}</div>
  </section>;
}
