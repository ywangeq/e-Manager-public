import { useEffect, useRef, useState } from "react";
import { X } from "@phosphor-icons/react";
import { TaskListRow } from "./TaskListRow.jsx";
import { desktopTaskStatusLabel } from "../../shared/desktop-task-timeline.mjs";
import { cockpitStatusTone } from "../lib/cockpitStatusTone.js";
import { automationTaskTitle } from "../lib/automationCalendar.js";
import { useAutomationReportRead } from "../hooks/useAutomationReportRead.js";

// Execution tasks are the list items. A schedule is provenance, never a parent row.
export function PersonalAutomationRuns({rules, tasks, notifications, desktopApi, revision, renderTaskDetail, onRead}) {
  const [history,setHistory]=useState({items:[],phase:"loading"});
  const [selected,setSelected]=useState(null);
  const generation=useRef(0),readSequence=useRef(0);
  const scope=JSON.stringify(rules.map(rule=>[rule.automationId,rule.employeeId]));
  const scopeRef=useRef(scope);scopeRef.current=scope;
  const ids=new Set(rules.map(rule=>rule.automationId));
  useEffect(()=>{
    const sequence=++generation.current;
    setHistory(previous=>({...previous,phase:"loading"}));
    Promise.allSettled(rules.map(async rule=>{
      const result=await desktopApi.personalAutomations({action:"detail",automationId:rule.automationId});
      if(!result?.ok || result.automation?.automationId!==rule.automationId || result.automation.employeeId!==rule.employeeId || !Array.isArray(result.runs))throw Error();
      return {rule,runs:result.runs};
    })).then(results=>{
      if(generation.current!==sequence)return;
      setHistory(previous=>{
        const items=[];
        results.forEach((result,index)=>{
          const rule=rules[index];
          if(result.status==="fulfilled")items.push(...result.value.runs.map(run=>({rule,run})));
          else items.push(...previous.items.filter(item=>item.rule.automationId===rule.automationId));
        });
        return {items,phase:results.some(result=>result.status==="rejected")?"error":"ready"};
      });
    });
    return()=>{++generation.current;};
  },[desktopApi,scope,revision]);
  useEffect(()=>{setSelected(null);++readSequence.current;return()=>{++readSequence.current;};},[scope]);
  const records=new Map();
  for(const item of history.items)if(rules.some(rule=>rule.automationId===item.rule.automationId && rule.employeeId===item.rule.employeeId))records.set(item.rule.employeeId+":"+item.run.taskId,item);
  // Notifications also contain deliberate manual runs; they share the task identity.
  for(const notice of notifications){
    const rule=rules.find(rule=>rule.automationId===notice.automationId);
    if(rule && !records.has(rule.employeeId+":"+notice.taskId))records.set(rule.employeeId+":"+notice.taskId,{rule,run:{taskId:notice.taskId,status:notice.status,scheduledFor:notice.createdAt}});
  }
  for(const rule of rules)if(rule.lastTaskId && !records.has(rule.employeeId+":"+rule.lastTaskId)){
    const task=tasks.find(task=>task.id===rule.lastTaskId && task.employeeId===rule.employeeId);
    if(task)records.set(rule.employeeId+":"+task.id,{rule,run:{taskId:task.id,status:task.status,scheduledFor:task.submittedAt}});
  }
  const rows=[...records.values()].sort((a,b)=>(Date.parse(b.run.scheduledFor)||0)-(Date.parse(a.run.scheduledFor)||0)||a.run.taskId.localeCompare(b.run.taskId));
  const selection=selected && ids.has(selected.rule.automationId)?selected:null;
  async function open(item){
    const sequence=++readSequence.current,capturedScope=scope;
    const listed=tasks.find(task=>task.id===item.run.taskId && task.employeeId===item.rule.employeeId);
    const task=listed||{id:item.run.taskId,employeeId:item.rule.employeeId,status:item.run.status,taskTitle:automationTaskTitle(item.rule,tasks)};
    setSelected({...item,task,state:{phase:"loading"}});
    try{
      const result=await desktopApi.getMyTaskDetail({taskId:task.id,employeeId:task.employeeId,force:true});
      if(!result?.ok || !result.detail)throw Error();
      if(readSequence.current===sequence && scopeRef.current===capturedScope)setSelected({...item,task:{...task,status:result.detail.status||task.status},state:{phase:"ready",detail:result.detail}});
    }catch{
      if(readSequence.current===sequence && scopeRef.current===capturedScope)setSelected({...item,task,state:{phase:"error",error:"任务详情暂不可用，请重试。"}});
    }
  }
  const readError=useAutomationReportRead({desktopApi,automationId:selection?.rule.automationId,taskId:selection?.task.id,
    ready:selection?.state.phase==="ready" && notifications.some(notice=>notice.automationId===selection.rule.automationId && notice.taskId===selection.task.id && !notice.readAt),onRead});
  return <section aria-label="定时触发的任务">
    {history.phase==="error"?<p role="alert">部分任务记录暂时无法更新，已保留此前读取的记录。</p>:null}
    {readError?<p role="alert">{readError}</p>:null}
    {!rows.length?<p className="cockpit-empty">{history.phase==="loading"?"正在读取任务记录…":history.phase==="error"?"任务记录读取未完成，请刷新重试。":"尚无实际执行的任务。可在定时设置中查看接下来的安排。"}</p>:null}
    <div className={`cockpit-work-layout${selection?" has-detail":""}`}>
      <div className="cockpit-work-list-pane"><div className="cockpit-work-list">{rows.map(item=>{
        const task=tasks.find(task=>task.id===item.run.taskId && task.employeeId===item.rule.employeeId);
        const chosen=selection?.task.id===item.run.taskId && selection.task.employeeId===item.rule.employeeId;
        const status=chosen && selection.state.phase==="ready"?selection.task.status:task?.status||item.run.status;
        const date=new Date(item.run.scheduledFor);
        return <TaskListRow key={item.rule.employeeId+":"+item.run.taskId} title={task?.taskTitle||automationTaskTitle(item.rule,tasks)}
          subtitle={`${task?.employeeName||tasks.find(task=>task.employeeId===item.rule.employeeId)?.employeeName||"数字员工"}`}
          meta={`来源：定时触发${Number.isFinite(+date)?" · "+date.toLocaleString():""}`} statusLabel={desktopTaskStatusLabel(status)} tone={cockpitStatusTone(status)}
          selected={chosen} expanded={chosen} onSelect={()=>void open(item)}/>;
      })}</div></div>
      {selection?<section className="cockpit-work-detail" aria-label="任务详情">
        <header><div><small>{desktopTaskStatusLabel(selection.task.status)}</small><h2>{selection.task.taskTitle}</h2></div><button type="button" aria-label="关闭任务详情" onClick={()=>{++readSequence.current;setSelected(null);}}><X size={17} aria-hidden="true"/></button></header>
        {renderTaskDetail?.(selection.task,selection.state)}
        {selection.state.phase==="error"?<button type="button" className="personal-automation-action" onClick={()=>void open(selection)}>重试读取</button>:null}
      </section>:null}
    </div>
  </section>;
}
