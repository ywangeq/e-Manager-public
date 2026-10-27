import { updateLocalPersonalAutomationRule } from './local-personal-automation-adapter-v2.mjs';
import { isDesktopTaskTerminalStatus } from '../shared/desktop-task-timeline.mjs';
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/;
const LOCAL_ERRORS=new Set(['personal_automation_revision_conflict','personal_automation_busy','personal_automation_actor_changed','personal_automation_input_unavailable','personal_automation_request_invalid','personal_automation_not_found','personal_automation_terminal','personal_automation_submission_unknown']);
export function registerDesktopPersonalAutomationsIpc({ipcMain,assertSender,actorContext,isExpectedActor,desktopFetch,ensureConnection=null,deviceHeaders=()=>({}),workspace=null,localService=null}) {
  ipcMain.handle("desktop:personal-automations",async (event,request = {}) => {
    assertSender(event);
    const actor = actorContext();
    if (!actor?.key) return {ok:false,status:"authentication_required"};
    try {
      if (!request || Object.keys(request).some(k => !["action","automationId","input"].includes(k))) throw new Error();
      const {action,automationId,input} = request;
      if (!["list","create","detail","change","read","runOnce","reconcile","updateRequirements"].includes(action) || (["detail","change","read","runOnce","reconcile","updateRequirements"].includes(action) && !ID.test(automationId || ""))) throw new Error();
      if(action==='reconcile' && !localService)throw Error();
      if(action==='updateRequirements' && !localService)throw Error();
      if(action==='detail' && input!==undefined && (!localService || !input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).join(',')!=='includeRequirements' || input.includeRequirements!==true))throw Error();
      const fields = {create:["sourceTaskId","employeeId","idempotencyKey","intervalSeconds","startAt","expiresAt","maxRuns","timezone"],change:["action","expectedRevision"],read:["taskId"],runOnce:["expectedRevision","requestId"],reconcile:["expectedRevision"],updateRequirements:['expectedRevision','executionInstruction']}[action];
      if (fields && (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k => !fields.includes(k)))) throw new Error();
      if (JSON.stringify(input || {}).length > (action==='updateRequirements'?50000:4096)) throw new Error();
      if (!isExpectedActor(actor.key,actor.version)) throw new Error();
      if(action==="runOnce" && !localService) {
        if(typeof ensureConnection!=="function" || await ensureConnection()!==true)return {ok:false,status:"personal_automation_device_unavailable"};
        if(!isExpectedActor(actor.key,actor.version))return {ok:false,status:"desktop_actor_changed"};
      }
      if(localService){
        const local=await localService();if(!isExpectedActor(actor.key,actor.version))throw Error();
        const reply=value=>isExpectedActor(actor.key,actor.version)?value:{ok:false,status:"desktop_actor_changed"};
        if(action==="list"){
          const rules=await local.store.list();
          return reply({ok:true,storageOwner:"device",requirementsAvailable:true,automations:rules.map(rule=>local.store.project(rule,{includeSchedulePeriods:true})),notifications:rules.flatMap(rule=>(rule.notifications||[]).map(value=>({automationId:rule.automationId,taskId:value.taskId,status:value.status,createdAt:value.createdAt,readAt:value.readAt,output:projectOutput(value.output)})))});
        }
        if(action==="detail"){const rule=await local.store.get(automationId);if(!rule)throw Error();return reply({ok:true,automation:local.store.project(rule,{includeSchedulePeriods:true}),...(input?.includeRequirements===true?{requirements:projectRequirements(rule)}:{}),runs:[...new Map([...(rule.notifications||[]).map(value=>({taskId:value.taskId,scheduledFor:value.createdAt,status:value.status})),...(rule.runs||[])].map(run=>[run.taskId,run])).values()]});}
        if(action==='updateRequirements'){
          if(!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision<1 || typeof input.executionInstruction!=='string' || !input.executionInstruction.trim() || input.executionInstruction.length>8000)throw Error('personal_automation_request_invalid');
          const rule=await local.store.get(automationId);if(!rule)throw Error('personal_automation_not_found');
          if(!isExpectedActor(actor.key,actor.version))throw Error('personal_automation_actor_changed');
          if(!projectRequirements(rule).editable)throw Error(rule.executionInstruction?'personal_automation_busy':'personal_automation_input_unavailable');
          if(rule.lastTaskId){const task=await Promise.resolve(local.readTask?.(rule)).catch(()=>null);if(!task || !isDesktopTaskTerminalStatus(task.status))throw Error('personal_automation_busy');}
          if(!isExpectedActor(actor.key,actor.version))throw Error('personal_automation_actor_changed');
          const saved=await updateLocalPersonalAutomationRule({store:local.store,command:{action:'update',automationId,expectedRevision:input.expectedRevision,executionInstruction:input.executionInstruction},
            permits:()=>true,assertCurrent:()=>isExpectedActor(actor.key,actor.version)});
          return reply({ok:true,automation:local.store.project(saved),requirements:projectRequirements(saved)});
        }
        if(action==="change")return reply({ok:true,automation:local.store.project(await local.store.change(automationId,input))});
        if(action==="reconcile")return reply({ok:true,...await local.clock.reconcile(automationId,input.expectedRevision)});
        if(action==="runOnce")return reply({ok:true,...await local.clock.runManually(automationId,input.expectedRevision,input.requestId)});
        if(action==="read"){
          const rule=await local.store.get(automationId);
          if(!rule || !(rule.runs||[]).some(run=>run.taskId===input.taskId) && !(rule.notifications||[]).some(value=>value.taskId===input.taskId))throw Error();
          await local.store.markRead(automationId,input.taskId,rule.revision);
          return reply({ok:true});
        }
        throw Error();
      }
      let body=input,workspaceKey="";
      if(action==="runOnce" && workspace) {
        const detail=await desktopFetch(`/api/me/personal-automations/${encodeURIComponent(automationId)}`,{headers:{Accept:"application/json"}});
        const value=await detail.json();
        if(!detail.ok || !isExpectedActor(actor.key,actor.version))throw Error();
        workspaceKey=`manual:${automationId}:${input.requestId}`;
        body={...input,deviceWorkspaceMaterial:workspace.prepare({key:workspaceKey,employeeId:value.automation?.employeeId})};
      }
      const suffix = ["detail","change","read","runOnce"].includes(action) ? `/${encodeURIComponent(automationId)}${action === "read" ? "/read" : action === "runOnce" ? "/run-once" : ""}` : "";
      const response = await desktopFetch(`/api/me/personal-automations${suffix}`,{
        method:action === "change" ? "PATCH" : fields ? "POST" : "GET",
        headers:{Accept:"application/json",...(fields ? {"Content-Type":"application/json"} : {}),...(action==="runOnce"?deviceHeaders():{})},
        ...(fields ? {body:JSON.stringify(body)} : {}),
      });
      const data = await response.json();
      if (!isExpectedActor(actor.key,actor.version)) return {ok:false,status:"desktop_actor_changed"};
      if (!response.ok) return {ok:false,status:/^personal_automation_[a-z_]+$/.test(data?.error || "") ? data.error : "personal_automation_unavailable"};
      if(workspaceKey)workspace.accept({key:workspaceKey,task:data.task,binding:data.workspaceBinding});
      // Explicit safe projection, even if a newer server adds private fields.
      const project = v => {
        if (!v || !ID.test(v.automationId || "") || !ID.test(v.employeeId || "")) throw new Error();
        const keys = ["automationId","employeeId","sourceTaskId","intervalSeconds","startAt","expiresAt","timezone","maxRuns","runCount","state","revision","reasonCode","lastTaskId","dispatchOwner","manualExecutionAvailable"];
        return Object.fromEntries(keys.map(k => [k,v[k]]));
      };
      return {ok:true,...(data.automations ? {automations:data.automations.map(project)} : {}),...(data.automation ? {automation:project(data.automation)} : {}),
        ...(action==="runOnce" && data.task ? {task:{id:data.task.id,employeeId:data.task.employeeId,status:data.task.status}} : {}),
        ...(data.runs ? {runs:data.runs.map(v => ({taskId:v.taskId,scheduledFor:v.scheduledFor,status:v.status}))} : {}),
        ...(data.notifications ? {notifications:data.notifications.map(v => ({automationId:v.automationId,taskId:v.taskId,status:v.status,createdAt:v.createdAt,readAt:v.readAt,
          output: projectOutput(v.output)}))} : {})};
    } catch(error) { return {ok:false,status:localService && LOCAL_ERRORS.has(error?.message)?error.message:"personal_automation_unavailable"}; }
  });
}

function projectRequirements(rule){
 const instruction=typeof rule.executionInstruction==='string'?rule.executionInstruction:'';
 const available=Boolean(instruction.trim());
 return {executionInstruction:instruction,editable:available && !rule.historyOnly && !rule.pendingSlot && !['migration_pending','disabled','exhausted'].includes(rule.state),
  reason:!available?'personal_automation_input_unavailable':rule.historyOnly || rule.pendingSlot || ['migration_pending','disabled','exhausted'].includes(rule.state)?'personal_automation_busy':''};
}

function projectOutput(value) {
  if (value?.contractVersion !== "personal-automation-output-summary.v1" || !["available","none","unknown"].includes(value.state) ||
    typeof value.textAvailable !== "boolean" || !Number.isSafeInteger(value.artifactCount) || value.artifactCount < 0 ||
    (value.state === "available") !== (value.textAvailable || value.artifactCount > 0))
    return {contractVersion:"personal-automation-output-summary.v1",state:"unknown",textAvailable:false,artifactCount:0};
  return {contractVersion:value.contractVersion,state:value.state,textAvailable:value.textAvailable,artifactCount:value.artifactCount};
}
