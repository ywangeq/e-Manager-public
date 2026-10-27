import { localPersonalAutomationState } from "../shared/local-personal-automation-state.mjs";
import crypto from 'node:crypto';
import { latestIntervalSlot } from '../shared/interval-due-slot.mjs';
// Main clock only. The normal Desktop submission owns canonical task execution.
export function createLocalPersonalAutomationClock({store,context,submitInstruction,readTask=async()=>null,lookupSubmission=async()=>null,now=()=>Date.now(),onDiagnostic=()=>{}}){
  let generation=0,pending=false,connectedAt=null,current=null,lastScan=null,controller=new AbortController();
  const same=captured=>JSON.stringify(captured)===JSON.stringify(context());
  function invalidate(){generation++;controller.abort();controller=new AbortController();current=null;connectedAt=null;lastScan=null;}
  async function dispatch(rule,slot,{manualRequestId=null}={}){
    const captured=structuredClone(context()),epoch=generation;
    const requestId='local_schedule_'+crypto.createHash('sha256').update(JSON.stringify([captured.center,captured.actorKey,rule.automationId,manualRequestId||slot])).digest('hex');
    let prepared=await store.update(rule.automationId,rule.revision,old=>{
      if(old.historyOnly || !old.executionInstruction || (!manualRequestId && !canSchedule(old)) || old.state==='migration_pending' || old.pendingSlot && old.pendingSlot.state!=='unknown' || (!manualRequestId && old.runCount>=old.maxRuns))throw Error('personal_automation_not_due');
      return {...old,state:canSchedule(old)?'active':old.state,unconfirmedSubmissions:[...(old.unconfirmedSubmissions||[]),...(old.pendingSlot?[old.pendingSlot]:[])],runCount:old.runCount+(manualRequestId?0:1),cursorAfter:manualRequestId?old.cursorAfter:slot,pendingSlot:{slot,requestId,state:'prepared',...(manualRequestId?{manualRequestId}:{})}};
    });
    if(epoch!==generation || !same(captured))return;
    try{
      const live=await store.get(rule.automationId);
      if(live.revision!==prepared.revision || (!manualRequestId && !canSchedule(live)))return;
      const result=await submitInstruction({employeeId:rule.employeeId,requestId,message:rule.executionInstruction,signal:controller.signal});
      if(epoch!==generation || !same(captured))return;
      if(!result?.ok || typeof result.taskId!=='string')throw Error();
      const latest=await store.get(rule.automationId);
      if(latest.pendingSlot?.requestId!==requestId)return;
      await store.update(rule.automationId,latest.revision,old=>{const {pendingSlot,...rest}=old;return {...rest,runs:[...(old.runs||[]),{scheduledFor:slot,taskId:result.taskId,status:'submitted',...(manualRequestId?{requestId:manualRequestId}:{})}].slice(-100),lastTaskId:result.taskId,state:!manualRequestId&&old.state==='active'&&old.runCount>=old.maxRuns?'exhausted':old.state};});
      onDiagnostic({stage:'personal_dispatch',code:'personal_dispatch_submitted'});
    }catch{
      if(epoch!==generation || !same(captured))return;
      const latest=await store.get(rule.automationId);
      if(latest.pendingSlot?.requestId===requestId)await store.update(rule.automationId,latest.revision,old=>({...old,reasonCode:'submission_unknown',pendingSlot:{...old.pendingSlot,state:'unknown'}}));
      onDiagnostic({stage:'personal_dispatch',code:'personal_dispatch_failed'});
    }
  }
  return Object.freeze({invalidate,async reconcile(id,expectedRevision){
    const captured=structuredClone(context()),epoch=generation;
    const rule=await store.get(id);
    if(!rule || rule.revision!==expectedRevision)throw Error('personal_automation_revision_conflict');
    const intent=rule.pendingSlot?.state==='unknown'?rule.pendingSlot:rule.unconfirmedSubmissions?.[0];
    if(rule.historyOnly || !intent?.requestId)throw Error('personal_automation_request_invalid');
    const result=await lookupSubmission({employeeId:rule.employeeId,requestId:intent.requestId});
    if(epoch!==generation || !same(captured))throw Error('personal_automation_actor_changed');
    if(result?.status!=='submitted' || typeof result.taskId!=='string' || !['queued','running','waiting','completed','failed','blocked','rejected','canceled','timed_out'].includes(result.taskStatus))return {status:'unconfirmed',automation:store.project(rule)};
    const saved=await store.update(id,expectedRevision,old=>{
      if(old.pendingSlot?.requestId!==intent.requestId && !(old.unconfirmedSubmissions||[]).some(item=>item.requestId===intent.requestId))throw Error('personal_automation_revision_conflict');
      const {pendingSlot,reasonCode,...rest}=old;
      const remaining=(old.unconfirmedSubmissions||[]).filter(item=>item.requestId!==intent.requestId);
      const pending=pendingSlot?.requestId===intent.requestId?null:pendingSlot;
      const run={scheduledFor:intent.slot,taskId:result.taskId,status:result.taskStatus,...(intent.manualRequestId?{requestId:intent.manualRequestId}:{})};
      return {...rest,...(pending?{pendingSlot:pending}:{}),unconfirmedSubmissions:remaining,...(pending?.state==='unknown'||remaining.length?{reasonCode:'submission_unknown'}:{}),state:canSchedule(old)?'active':old.state,lastTaskId:old.lastTaskId||result.taskId,runs:[...(old.runs||[]).filter(item=>item.taskId!==result.taskId),run].slice(-100)};
    });
    return {status:'reconciled',automation:store.project(saved),task:{id:result.taskId,status:result.taskStatus}};
  },async tick(){
    if(pending)return;const identity=context();if(!identity?.actorKey){invalidate();return;}
    if(!same(current)){invalidate();current=structuredClone(identity);connectedAt=now();}
    if(lastScan!==null && now()-lastScan>60000)connectedAt=now();lastScan=now();pending=true;
    try{for(const rule of await store.list()){
      if(!same(current))return;
      if(rule.historyOnly || rule.pendingSlot && rule.pendingSlot.state!=='unknown' || !canSchedule(rule) || now()>=Date.parse(rule.expiresAt) || rule.runCount>=rule.maxRuns)continue;
      const after=new Date(Math.max(Date.parse(rule.cursorAfter),connectedAt)).toISOString();
      const slot=latestIntervalSlot({...rule,afterExclusive:after,throughInclusive:new Date(now()).toISOString()});
      if(slot){if(rule.lastTaskId){const task=await readTask(rule);if(!task || !['completed','failed','blocked','rejected','canceled','timed_out'].includes(task.status))continue;}await dispatch(rule,slot);}
    }}finally{pending=false;}
  },async runManually(id,expectedRevision,requestId){if(typeof requestId!=='string' || !/^[a-f0-9-]{36}$/i.test(requestId))throw Error('personal_automation_request_invalid');const rule=await store.get(id);const prior=rule?.runs?.find(run=>run.requestId===requestId);if(prior)return {task:{id:prior.taskId},automation:store.project(rule)};if(!rule || rule.revision!==expectedRevision)throw Error('personal_automation_revision_conflict');const retryId='local_schedule_'+crypto.createHash('sha256').update(JSON.stringify([context().center,context().actorKey,id,requestId])).digest('hex');if([rule.pendingSlot,...(rule.unconfirmedSubmissions||[])].some(item=>item?.requestId===retryId))throw Error('personal_automation_submission_unknown');if(rule.lastTaskId){const task=await readTask(rule);if(!task || !['completed','failed','blocked','rejected','canceled','timed_out'].includes(task.status))throw Error('personal_automation_busy');}await dispatch(rule,new Date(now()).toISOString(),{manualRequestId:requestId});const latest=await store.get(id);if(latest.pendingSlot)throw Error('personal_automation_submission_unknown');return {task:{id:latest.lastTaskId},automation:store.project(latest)};}});
}

function canSchedule(rule){return localPersonalAutomationState(rule)==='active';}
