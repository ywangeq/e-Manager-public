import crypto from 'node:crypto';
import { LOCAL_PERSONAL_AUTOMATION_DESCRIPTOR,normalizeLocalPersonalAutomationInput } from '../shared/local-personal-automation-contract.mjs';
export function createLocalPersonalAutomationAdapter({store,context,now=()=>Date.now()}){
  return Object.freeze({...LOCAL_PERSONAL_AUTOMATION_DESCRIPTOR,async execute(input,{claim,signal}){
    try{
      const original=structuredClone(context());if(!original?.actorKey || signal?.aborted)throw Error('personal_automation_authentication_required');
      const value=normalizeLocalPersonalAutomationInput(input);let data;
      if(value.action==='list')data={automations:(await store.list()).map(store.project)};
      else if(value.action==='detail'){const rule=await store.get(value.automationId);if(!rule)throw Error('personal_automation_not_found');data={automation:store.project(rule)};}
      else if(value.action==='create'){
        const employeeId=value.employeeId;if(!employeeId || Date.parse(value.expiresAt)<=now() || Date.parse(value.expiresAt)-now()>90*86400000)throw Error('personal_automation_request_invalid');
        const id='pa_'+crypto.createHash('sha256').update(JSON.stringify([original.center,original.actorKey,claim.taskId])).digest('hex');
        const previous=await store.get(id);if(previous){if(previous.creationDigest!==crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'))throw Error('personal_automation_idempotency_conflict');data={automation:store.project(previous)};}
        else {const {action,...rule}=value;const saved=await store.update(id,0,()=>({...rule,automationId:id,employeeId,sourceTaskId:claim.taskId,creationDigest:crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'),state:'active',runCount:0,cursorAfter:new Date(now()).toISOString(),runs:[]}));data={automation:store.project(saved)};}
      }else data={automation:store.project(await store.change(value.automationId,{action:value.action,expectedRevision:value.expectedRevision}))};
      if(JSON.stringify(context())!==JSON.stringify(original))throw Error('personal_automation_actor_changed');
      return {ok:true,status:'completed',code:'',data};
    }catch(error){return {ok:false,status:'blocked',code:/^personal_automation_[a-z_]+$/.test(error?.message||'')?error.message:'personal_automation_unavailable',data:null};}
  }});
}
