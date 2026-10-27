import {LOCAL_PERSONAL_AUTOMATION_DESCRIPTOR_V2,normalizeLocalPersonalAutomationInputV2} from '../shared/local-personal-automation-contract-v2.mjs';
import {normalizeLocalPersonalAutomationInput} from '../shared/local-personal-automation-contract.mjs';
import {createLocalPersonalAutomationAdapter} from './local-personal-automation-adapter.mjs';
// The canonical Device claim supplies caller/scope. Actual business access is checked by ordinary task submission.
export function createLocalPersonalAutomationAdapterV2({store,context,now=()=>Date.now()}){
 const legacy=createLocalPersonalAutomationAdapter({store,context,now});
 return Object.freeze({...LOCAL_PERSONAL_AUTOMATION_DESCRIPTOR_V2,async execute(input,options){
  try{
   const captured=JSON.stringify(context());if(!context()?.actorKey || options.signal?.aborted)throw Error('personal_automation_authentication_required');
   const value=normalizeLocalPersonalAutomationInputV2(input),{callerEmployeeId,configScope,...command}=value;
   const permits=id=>configScope==='delegate' || id===callerEmployeeId;
   if(command.action==='create' && !permits(command.employeeId))throw Error('personal_automation_scope_denied');
   if(!['create','list'].includes(command.action)){
    const old=await store.get(command.automationId);if(!old)throw Error('personal_automation_not_found');if(!permits(old.employeeId) || command.employeeId && !permits(command.employeeId))throw Error('personal_automation_scope_denied');
   }
   if(captured!==JSON.stringify(context()) || options.signal?.aborted)throw Error('personal_automation_actor_changed');
   if(command.action==='update'){
    const saved=await updateLocalPersonalAutomationRule({store,command,permits,now,assertCurrent:()=>captured===JSON.stringify(context()) && !options.signal?.aborted});
    return {ok:true,status:'completed',code:'',data:{automation:store.project(saved)}};
   }
   const result=await legacy.execute(command,options);
   if(result.ok && command.action==='list')result.data.automations=result.data.automations.filter(rule=>permits(rule.employeeId));
   if(result.ok && result.data?.automation && !permits(result.data.automation.employeeId))throw Error('personal_automation_scope_denied');
   return result;
  }catch(error){return {ok:false,status:'blocked',code:/^personal_automation_[a-z_]+$/.test(error?.message||'')?error.message:'personal_automation_unavailable',data:null};}
 }});
}

// Shared mutation boundary: a Device caller supplies canonical scope; local UI
// supplies only owner-scoped access to the current actor's isolated store.
export async function updateLocalPersonalAutomationRule({store,command,permits,assertCurrent,now=()=>Date.now()}){
 const {action,automationId,expectedRevision,...patch}=command;
 return store.update(automationId,expectedRevision,old=>{
     if(!assertCurrent())throw Error('personal_automation_actor_changed');
     if(!old || !permits(old.employeeId) || !permits(patch.employeeId||old.employeeId))throw Error('personal_automation_scope_denied');
     if(old.historyOnly || old.pendingSlot || ['migration_pending','disabled','exhausted'].includes(old.state))throw Error('personal_automation_busy');
     if(patch.employeeId && patch.employeeId!==old.employeeId && (old.lastTaskId || old.runCount>0 || old.runs?.length || old.notifications?.length))throw Error('personal_automation_target_has_history');
     const next={...old,...patch};
     normalizeLocalPersonalAutomationInput(Object.fromEntries(['action','employeeId','executionInstruction','intervalSeconds','startAt','expiresAt','maxRuns','timezone'].map(key=>[key,key==='action'?'create':next[key]])));
     if(next.maxRuns<old.runCount || Date.parse(next.expiresAt)<=now() || Date.parse(next.expiresAt)-now()>90*86400000)throw Error('personal_automation_request_invalid');
     return {...next,cursorAfter:new Date(now()).toISOString()};
    });
}
