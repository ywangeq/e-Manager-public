import { useEffect, useRef, useState } from "react";
import { ToolParameterCard } from "./ToolParameterCard.jsx";
import { ToolConfirmationCard } from "./conversation/ConversationMessage.jsx";
import "./group-consultation.css";

export function GroupTaskInteractionSheet({item,desktopApi,employeeName,onClose,onOpenGoal,onSubmitted}){
  const [state,setState]=useState({phase:"loading",cards:[],confirmations:[]});
  const root=useRef(null);
  useEffect(()=>{
    const previous=document.activeElement;
    const groupSummary=previous?.closest?.(".cockpit-group-pending")?.querySelector("summary");
    root.current?.focus();
    let active=true;
    desktopApi.groupStudio.interactions({taskId:item.taskId}).then(result=>{
      if(result?.ok!==true)throw new Error("group_interaction_unavailable");
      if(active)setState({phase:"ready",...result});
    }).catch(()=>{if(active)setState({phase:"error",cards:[],confirmations:[]});});
    return ()=>{active=false;(previous?.isConnected ? previous : groupSummary?.isConnected ? groupSummary : document.querySelector('[aria-label="刷新概览"]'))?.focus?.();};
  },[desktopApi,item.taskId]);
  async function submit(body){
    if(state.phase!=="ready")return;
    setState(value=>({...value,phase:"submitting"}));
    try{
      const result=await desktopApi.groupStudio.interactions({taskId:item.taskId,body});
      if(result?.ok!==true)throw new Error("group_interaction_submission_unknown");
      setState({phase:"submitted",cards:[],confirmations:[]});onSubmitted?.();
    }catch{setState(value=>({...value,phase:"unknown"}));}
  }
  const card=state.cards?.find(card=>card.id===item.id), confirmation=state.confirmations?.find(card=>card.id===item.id);
  function handleKeyDown(event){
    if(event.key==="Escape"){onClose();return;}
    if(event.key!=="Tab")return;
    const controls=[...root.current.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex="0"]')].filter(element=>element.getClientRects().length);
    const first=controls[0],last=controls.at(-1);
    if(!first){event.preventDefault();root.current.focus();}
    else if(event.shiftKey&&(document.activeElement===first||document.activeElement===root.current)){event.preventDefault();last.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  }
  return <div className="group-plan-backdrop group-task-interaction" onClick={event=>{if(event.target===event.currentTarget)onClose();}}>
    <section className="group-plan-sheet" role="dialog" aria-modal="true" aria-labelledby="group-task-interaction-title" tabIndex={-1} ref={root} onKeyDown={handleKeyDown}>
      <header><div><strong id="group-task-interaction-title">{item.displayTitle || "待我处理"}</strong><span>{employeeName} · Group 步骤 {item.stepId}</span></div><button type="button" onClick={onClose} aria-label="关闭待办详情">关闭</button></header>
      <div className="group-plan-sheet-content">
        {state.phase==="loading"?<p role="status">正在读取当前有效请求…</p>:null}
        {state.phase==="error"?<p role="alert">暂时无法读取，请关闭后重试。</p>:null}
        {state.phase==="submitted"?<p role="status">已提交，员工将在原任务中继续处理。</p>:null}
        {state.phase==="unknown"?<p role="alert">暂未确认提交结果。请关闭并重新读取当前状态，不会自动重复提交。</p>:null}
        {state.phase==="ready"&&!card&&!confirmation?<p role="status">此请求已处理或失效，请刷新待办。</p>:null}
        {card?<ToolParameterCard card={card} busy={state.phase!=="ready"} onSubmit={({submission})=>submit({kind:"parameter",id:card.id,schemaDigest:submission.schemaDigest,arguments:submission.arguments})}/>:null}
        {confirmation?<ToolConfirmationCard confirmation={{...confirmation,...(state.phase!=="ready"?{status:"submitting"}:{})}} onConfirm={state.phase==="ready"?()=>submit({kind:"confirmation",id:confirmation.id,decision:"approved"}):null}/>:null}
      </div>
      <footer><button type="button" onClick={()=>{onClose();onOpenGoal(item.goalId);}}>查看所属 Group</button><button type="button" onClick={onClose}>返回待办</button></footer>
    </section>
  </div>;
}
