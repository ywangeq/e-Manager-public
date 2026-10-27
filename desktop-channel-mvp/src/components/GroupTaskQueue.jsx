import { useEffect, useRef, useState } from "react";
import { CaretDown, ListChecks, X } from "@phosphor-icons/react";
import { GroupConsultationPanel } from "./GroupConsultationPanel.jsx";
import { TaskListRow } from "./TaskListRow.jsx";
import { ArtifactDeliveryEntry } from "./ArtifactDeliveryEntry.jsx";
import { cockpitRecordTime, cockpitRecordTimeLabel } from "../lib/cockpitProgressPresentation.js";
import { cockpitStatusTone } from "../lib/cockpitStatusTone.js";
import { groupActivityDetails } from "../lib/groupActivityPresentation.js";
import "./group-task-queue.css";

const KINDS={delegate:"执行",consult:"协助",review:"复核",summary:"汇总"};

export function GroupTaskQueue({projection,error="",members=[],goalTitle="",desktopApi,statusLabel,renderActivities,onInspectArtifact,onDeliverArtifact}){
  const [selectedId,setSelectedId]=useState("");
  const [expanded,setExpanded]=useState(true);
  const list=useRef(null),detail=useRef(null);
  const steps=projection?.steps||[],selected=!error&&steps.find(step=>step.stepId===selectedId);
  const name=id=>members.find(member=>(member.employeeId||member.id)===id)?.name||id;
  const completed=steps.filter(step=>step.status==="completed").length;
  const memberCount=new Set((projection?.members?.length?projection.members:steps).map(member=>member.employeeId)).size;
  function timestamp(step){
    const time=cockpitRecordTime({kind:"task",item:step});
    return time?<time dateTime={time.value} title={cockpitRecordTimeLabel({kind:"task",item:step})}>{new Intl.DateTimeFormat("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(time.value))}</time>:"暂无时间";
  }
  useEffect(()=>{if(error||(selectedId&&!steps.some(step=>step.stepId===selectedId)))setSelectedId("");},[error,steps,selectedId]);
  useEffect(()=>{if(detail.current)detail.current.scrollTop=0;},[selectedId,selected?.taskId]);
  function close(){
    const trigger=list.current?.querySelector('[aria-expanded="true"]');setSelectedId("");trigger?.focus();
  }
  const activities=selected?groupActivityDetails((projection.activities||[]).filter(item=>item.stepId===selected.stepId&&item.taskId===selected.taskId)):[];
  const latest=activities.at(-1);
  return <section className="group-entry-panel group-task-queue" aria-label="Group 任务队列">
    <header className="group-task-queue-heading"><strong>任务队列 <span>{steps.length}</span></strong><small>{projection?.sourceAsOf?`Center 更新于 ${new Date(projection.sourceAsOf).toLocaleString()}`:"等待 Center Run 投影"}</small></header>
    {error?<p className="group-task-queue-warning" role="alert">状态刷新失败，列表为上次读取记录。详情和交付操作已收起。</p>:null}
    {steps.length?<div className="group-task-queue-layout">
      <div className="group-task-list-column">
        <button type="button" className="group-task-goal" aria-expanded={expanded} aria-label={`${expanded?"收起":"展开"}目标步骤：${goalTitle||"当前 Group 目标"}，${memberCount} 位员工，已完成 ${completed}/${steps.length} 个步骤${error?"，上次读取":""}`} title={`${goalTitle||"当前 Group 目标"} · ${memberCount} 位员工 · 已完成 ${completed}/${steps.length} 个步骤${error?" · 上次读取":""}`} onClick={()=>{setExpanded(value=>!value);setSelectedId("");}}><ListChecks size={18} aria-hidden="true"/><span><strong>{goalTitle||"当前 Group 目标"}</strong><small>{memberCount} 位员工 · 已完成 {completed}/{steps.length}{error?" · 上次读取":""}</small></span><CaretDown size={13} aria-hidden="true"/></button>
        {expanded?<div ref={list} className="group-task-summary-list" aria-label="步骤摘要">{steps.map(step=><TaskListRow key={step.stepId}
        title={`${step.stepId} · ${name(step.employeeId)}`}
        subtitle={`${KINDS[step.kind]||"步骤"} · ${step.objective||step.resultSummary||"目标摘要暂不可用"}`}
        meta={timestamp(step)} metaPlacement="trailing"
        selected={selected?.stepId===step.stepId} expanded={selected?.stepId===step.stepId}
        disabled={Boolean(error)}
        label={`查看 ${step.stepId} ${name(step.employeeId)} ${statusLabel(step.status||"pending")}`}
        tone={cockpitStatusTone(step.status)} statusLabel={statusLabel(step.status||"pending")}
        onSelect={()=>{if(!error)setSelectedId(selectedId===step.stepId?"":step.stepId);}}/>)}</div>:null}
      </div>
      <section ref={detail} className="group-task-detail-pane" aria-label="步骤详情">{selected?<article key={`${selected.stepId}:${selected.taskId||"pending"}`}>
        <header className="group-task-detail-heading"><div><small>{selected.stepId} · {KINDS[selected.kind]||"步骤"}</small><h3>{name(selected.employeeId)}</h3></div><span className={`group-queue-status is-${selected.status||"pending"}`}>{statusLabel(selected.status||"pending")}</span><button type="button" aria-label="关闭步骤详情" onClick={close}><X size={17} aria-hidden="true"/></button></header>
        <p className="group-task-detail-time">{cockpitRecordTimeLabel({kind:"task",item:selected})}</p>
        <section className="group-task-detail-section"><h4>任务目标</h4><p>{selected.objective||"目标摘要暂不可用；请等待 Center 验证步骤引用。"}</p><div className="group-task-dependencies"><span>依赖</span>{selected.dependsOn?.length?selected.dependsOn.map(id=><span key={id}>{id}</span>):<span>无前置步骤</span>}</div></section>
        <section className="group-task-detail-section"><h4>执行记录 <small>{activities.length?`${activities.length} 次调用`:""}</small></h4>{latest?<details><summary>{latest.operationCode||latest.displayName} · {latest.statusLabel}</summary>{renderActivities(activities)}</details>:<p>{selected.taskId?"暂无安全活动记录":"待执行，暂无任务记录"}</p>}</section>
        <GroupConsultationPanel items={(projection.consultations||[]).filter(item=>item.senderStepId===selected.stepId)} members={members} steps={steps} desktopApi={desktopApi}/>
        <section className="group-task-detail-section"><h4>交付结果</h4><p>{selected.resultSummary||(selected.status==="completed"?"任务已完成；摘要暂无记录":"暂无交付结果")}</p>{(selected.artifacts||[]).map(artifact=><ArtifactDeliveryEntry key={artifact.artifactId} gate={{ready:true,employeeId:selected.employeeId,taskId:selected.taskId,artifactId:artifact.artifactId}} onInspectArtifact={onInspectArtifact} onDeliverArtifact={onDeliverArtifact}/>)}</section>
      </article>:<div className="group-task-detail-empty"><ListChecks size={26} aria-hidden="true"/><strong>{error?"等待恢复当前执行状态":"选择步骤查看详情"}</strong><p>{error?"状态恢复后重新选择步骤。":"左侧保留摘要，完整目标、活动与交付在这里查看。"}</p></div>}</section>
    </div>:<div className="group-entry-empty"><ListChecks size={24} aria-hidden="true"/><strong>{projection?"暂无执行步骤":"执行详情暂不可用"}</strong><p>{projection?"草案采纳并启动 Run 后显示真实工作步骤。":"尚未加载 Center Run 投影。"}</p></div>}
  </section>;
}
