import { CaretDown, ArrowRight } from "@phosphor-icons/react";
import { TaskListRow } from "./TaskListRow.jsx";
import { cockpitRecordTimeLabel } from "../lib/cockpitProgressPresentation.js";
import "./group-pending-card.css";

// Native disclosure owns only expansion; the existing Sheet owns each request.
export function GroupPendingCard({entry,employees = [],onOpenInteraction,onOpenGoal}) {
  const requests = entry.item.requests;
  const multipleRuns = new Set(requests.map(({item})=>item.runId)).size > 1;
  const names = [...new Set(requests.map(({item}) => employees.find(employee => employee.id === item.employeeId)?.name || item.employeeId))];
  return <details className="cockpit-group-pending">
    <summary><span><strong>{entry.title}</strong><small>{names.join("、")}</small><small>{cockpitRecordTimeLabel(entry)}</small></span>
      <span className="cockpit-group-pending-count">待处理 {requests.length} 项</span><CaretDown size={16} aria-hidden="true" /></summary>
    <div className="cockpit-group-pending-requests" role="group" aria-label={`${entry.title}的待处理请求`}>
      {requests.map(request => <TaskListRow key={JSON.stringify([request.item.runId,request.item.taskId,request.item.employeeId,request.item.kind,request.item.id])}
        title={request.title} subtitle={`${employees.find(employee => employee.id === request.item.employeeId)?.name || request.item.employeeId} · 步骤 ${request.item.stepId || "待核对"}${multipleRuns ? ` · 运行 ${request.item.runId}` : ""}`}
        meta={cockpitRecordTimeLabel(request)} statusLabel={request.action} tone="attention" onSelect={()=>onOpenInteraction?.(request.item)} />)}
      <button type="button" className="cockpit-group-pending-open" onClick={()=>onOpenGoal?.(entry.item.goalId)}>查看所属 Group <ArrowRight size={14} aria-hidden="true" /></button>
    </div>
  </details>;
}
