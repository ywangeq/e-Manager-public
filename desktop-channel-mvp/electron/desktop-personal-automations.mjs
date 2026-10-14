const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/;
export function registerDesktopPersonalAutomationsIpc({ipcMain,assertSender,actorContext,isExpectedActor,desktopFetch,ensureConnection=null,deviceHeaders=()=>({}),workspace=null}) {
  ipcMain.handle("desktop:personal-automations",async (event,request = {}) => {
    assertSender(event);
    const actor = actorContext();
    if (!actor?.key) return {ok:false,status:"authentication_required"};
    try {
      if (!request || Object.keys(request).some(k => !["action","automationId","input"].includes(k))) throw new Error();
      const {action,automationId,input} = request;
      if (!["list","create","detail","change","read","runOnce"].includes(action) || (["detail","change","read","runOnce"].includes(action) && !ID.test(automationId || ""))) throw new Error();
      const fields = {create:["sourceTaskId","employeeId","idempotencyKey","intervalSeconds","startAt","expiresAt","maxRuns","timezone"],change:["action","expectedRevision"],read:["taskId"],runOnce:["expectedRevision","requestId"]}[action];
      if (fields && (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k => !fields.includes(k)))) throw new Error();
      if (JSON.stringify(input || {}).length > 4096) throw new Error();
      if (!isExpectedActor(actor.key,actor.version)) throw new Error();
      if(action==="runOnce") {
        if(typeof ensureConnection!=="function" || await ensureConnection()!==true)return {ok:false,status:"personal_automation_device_unavailable"};
        if(!isExpectedActor(actor.key,actor.version))return {ok:false,status:"desktop_actor_changed"};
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
    } catch { return {ok:false,status:"personal_automation_unavailable"}; }
  });
}

function projectOutput(value) {
  if (value?.contractVersion !== "personal-automation-output-summary.v1" || !["available","none","unknown"].includes(value.state) ||
    typeof value.textAvailable !== "boolean" || !Number.isSafeInteger(value.artifactCount) || value.artifactCount < 0 ||
    (value.state === "available") !== (value.textAvailable || value.artifactCount > 0))
    return {contractVersion:"personal-automation-output-summary.v1",state:"unknown",textAvailable:false,artifactCount:0};
  return {contractVersion:value.contractVersion,state:value.state,textAvailable:value.textAvailable,artifactCount:value.artifactCount};
}
