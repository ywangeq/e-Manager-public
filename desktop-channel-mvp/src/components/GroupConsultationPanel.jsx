import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowsOutCardinal, X } from "@phosphor-icons/react";
import "./group-consultation.css";

const LABELS={open:"待答复",answered:"待处理答复",processed:"已处理",canceled:"已取消",expired:"已过期",invalidated:"已失效"};
const MESSAGE_LABELS={queued:"已登记，等待纳入输入",delivered:"已纳入任务输入",processed:"模型已回应该批输入"};

function ConsultationCard({item,name,source,desktopApi,onClose}){
  const [detail,setDetail]=useState(null),[attempt,setAttempt]=useState(0),[position,setPosition]=useState(null);
  const root=useRef(null),drag=useRef(null);
  function move(left,top){
    const box=root.current.getBoundingClientRect();
    setPosition({left:Math.max(8,Math.min(left,window.innerWidth-box.width-8)),top:Math.max(8,Math.min(top,window.innerHeight-box.height-8))});
  }
  useEffect(()=>{
    const previous=document.activeElement,dialog=root.current,workspace=dialog.closest(".group-prototype-shell");
    dialog.showModal();
    const resize=()=>setPosition(null);window.addEventListener("resize",resize);
    const observer=new ResizeObserver(()=>setPosition(current=>{
      if(!current)return current;
      const box=dialog.getBoundingClientRect(),left=Math.max(8,Math.min(current.left,window.innerWidth-box.width-8)),top=Math.max(8,Math.min(current.top,window.innerHeight-box.height-8));
      return left===current.left&&top===current.top?current:{left,top};
    }));observer.observe(dialog);
    return ()=>{observer.disconnect();window.removeEventListener("resize",resize);dialog.close();
      const target=previous?.isConnected?previous:workspace?.isConnected?workspace.querySelector('.group-consultation-link, .group-task-summary-list button:not(:disabled), .group-canvas-zoom button'):null;target?.focus?.();};
  },[]);
  useEffect(()=>{
    let active=true;setDetail(null);
    Promise.resolve().then(()=>desktopApi.groupStudio.question({questionId:item.questionId})).then(result=>{
      if(result?.ok!==true)throw new Error("group_consultation_unavailable");
      if(active)setDetail(result.question);
    }).catch(()=>{if(active)setDetail({error:true});});
    return ()=>{active=false;};
  },[item.questionId,item.status,item.casRevision,desktopApi,attempt]);
  return <dialog ref={root} className="group-consultation-card" aria-labelledby="consultation-card-title" style={position?{left:position.left,top:position.top,margin:0}:undefined} onCancel={event=>{event.preventDefault();onClose();}}>
    <header onPointerDown={event=>{
      if(event.button!==0||event.target.closest("button:not(.consultation-card-move)"))return;
      const box=root.current.getBoundingClientRect();drag.current={id:event.pointerId,x:event.clientX,y:event.clientY,left:box.left,top:box.top};event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={event=>{const start=drag.current;if(start?.id===event.pointerId)move(start.left+event.clientX-start.x,start.top+event.clientY-start.y);}}
    onPointerUp={()=>{drag.current=null;}} onPointerCancel={()=>{drag.current=null;}} onLostPointerCapture={()=>{drag.current=null;}}>
      <div><strong id="consultation-card-title">{source} <ArrowRight size={14} aria-hidden="true"/> {name(item.recipientEmployeeId)}</strong><span>{item.senderStepId} · {LABELS[item.status]||"状态待同步"}{item.followupOf?" · 关联追问":""}</span></div>
      <button type="button" className="consultation-card-move" aria-label="移动咨询卡片，方向键调整位置" title="拖动标题移动，或聚焦此按钮后用方向键" onKeyDown={event=>{
        const delta={ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]}[event.key];if(!delta)return;event.preventDefault();const box=root.current.getBoundingClientRect();move(box.left+delta[0],box.top+delta[1]);
      }}><ArrowsOutCardinal size={18} aria-hidden="true"/></button>
      <button type="button" onClick={onClose} aria-label="关闭咨询详情"><X size={18} aria-hidden="true"/></button>
    </header>
    <div className="consultation-card-content">{!detail?<p role="status">正在读取…</p>:detail.error?<div role="alert"><p>详情暂不可用，未显示旧答复。</p><button type="button" onClick={()=>setAttempt(value=>value+1)}>重试</button></div>:<>
      {detail.followupOf?<p className="consultation-card-note">基于此前答复继续追问，原任务保持完成。</p>:null}
      <section><h4>问题</h4><p>{detail.body||"原问题暂不可用"}</p></section>
      {(detail.messages||[]).map(message=><section key={message.messageId}><h4>补充信息 <small>{MESSAGE_LABELS[message.status]||"状态待核对"}</small></h4><p>{message.body||"原补充内容暂不可用"}</p></section>)}
      {detail.messages?.length?<p className="consultation-card-note">模型已回应表示完成了包含该输入的一次模型响应，不代表已采纳建议或执行操作。</p>:null}
      <section><h4>答复</h4><p>{detail.answer||"尚未收到答复"}</p></section>
      {detail.contextArtifactIds?.length?<p className="consultation-card-note">{detail.contextArtifactIds.length} 项已授权产物引用</p>:null}
    </>}</div>
    <footer><span>答复返回原步骤，由发起员工决定如何继续</span><button type="button" onClick={()=>setPosition(null)}>居中</button></footer>
  </dialog>;
}

export function GroupConsultationPanel({items=[],members=[],steps=[],desktopApi}){
  const [selected,setSelected]=useState(null);
  const name=id=>members.find(member=>(member.employeeId||member.id)===id)?.name||id;
  const source=item=>name(steps.find(step=>step.stepId===item.senderStepId)?.employeeId)||`步骤 ${item.senderStepId}`;
  const current=items.find(item=>item.questionId===selected);
  if(!items.length)return null;
  return <section className="group-consultation-panel group-step-consultations" aria-label="本步骤咨询记录">
    <h4>咨询记录 <small>{items.length}</small></h4>
    <div className="group-consultation-links">{items.map(item=><button type="button" key={item.questionId} className="group-consultation-link" aria-haspopup="dialog" aria-label={`查看 ${item.senderStepId} 向${name(item.recipientEmployeeId)}的咨询，${LABELS[item.status]||"状态待同步"}`} onClick={()=>setSelected(item.questionId)}>
      <span>向 {name(item.recipientEmployeeId)}{item.followupOf?"追问":"请教"}</span><small>{LABELS[item.status]||"状态待同步"}{item.messages?.length?` · ${item.messages.length}条补充`:""}</small><ArrowRight size={14} aria-hidden="true"/>
    </button>)}</div>
    {current?<ConsultationCard key={current.questionId} item={current} name={name} source={source(current)} desktopApi={desktopApi} onClose={()=>setSelected(null)}/>:null}
  </section>;
}
