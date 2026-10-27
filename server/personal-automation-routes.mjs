import { createDeviceWorkspaceInputMaterialBindingDescriptor } from "./agent-runtime/task-material-binding.mjs";

export function createPersonalAutomationRoutes({ service, requireSession, readJsonBody, sendJson, readDeviceConnection = null, bindDeviceTask = null, readWorkspaceConnection = null, bindWorkspaceTask = null, localRulesOnly = false }) {
  return { async handle(req,res,url) {
    const match = url.pathname.match(/^\/api\/me\/personal-automations(?:\/([^/]+)(?:\/(read|dispatch|run-once|migration))?)?$/);
    if (!match) return;
    const session = requireSession(req,res);
    if (!session) return;
    try {
      const id = match[1];
      if(localRulesOnly && req.method==="GET" && id==="capability")return sendJson(res,200,{ok:true,contractVersion:"local-personal-automation.v1",storageOwner:"device",triggerOwner:"device",executionOwner:"center_runtime"});
      if(match[2]==="migration") {
        if(!readDeviceConnection?.({req,session}))throw Object.assign(new Error(),{code:"personal_automation_device_unavailable"});
        if(req.method==="GET")return sendJson(res,200,{ok:true,migration:await service.exportForDevice(session,id)});
        if(req.method==="POST")return sendJson(res,200,{ok:true,automation:service.transferToDevice(session,id,await readJsonBody(req,1024))});
      }
      if(localRulesOnly && (req.method==="POST" && (!id || ["dispatch","run-once"].includes(match[2])) || req.method==="PATCH" && id)) {
        const input=await readJsonBody(req,8192);
        if(req.method!=="PATCH" || !["pause","disable"].includes(input?.action))throw Object.assign(new Error(),{code:"personal_automation_local_migration_required"});
        return sendJson(res,200,{ok:true,automation:await service.change(session,id,input)});
      }
      if (req.method === "GET" && !id) return sendJson(res,200,{ok:true,...service.list(session)});
      if (req.method === "GET" && id && !match[2]) return sendJson(res,200,{ok:true,...service.detail(session,id)});
      if (req.method === "POST" && !id) return sendJson(res,201,{ok:true,automation:await service.create(session,await readJsonBody(req,8192))});
      if (req.method === "PATCH" && id && !match[2]) return sendJson(res,200,{ok:true,automation:await service.change(session,id,await readJsonBody(req,1024))});
      if(req.method==="POST" && ["dispatch","run-once"].includes(match[2])) {
        if(typeof readDeviceConnection!=="function" || typeof bindDeviceTask!=="function")throw Object.assign(new Error(),{code:"personal_automation_device_unavailable"});
        const input=await readJsonBody(req,1024);
        let descriptor=null,workspaceConnection=null,workspaceBinding=null;
        if(input?.deviceWorkspaceMaterial) {
          try {
            if(Object.keys(input.deviceWorkspaceMaterial).some(key=>!["expiresAt","selectionRef","workspaceInputDigest"].includes(key)))throw Error();
            descriptor=createDeviceWorkspaceInputMaterialBindingDescriptor(input.deviceWorkspaceMaterial);
            if(Date.parse(descriptor.expiresAt)<=Date.now())throw Error();
          } catch {throw Object.assign(new Error(),{code:"personal_automation_request_invalid"});}
          workspaceConnection=readWorkspaceConnection?.({req,session});
          if(!workspaceConnection || typeof bindWorkspaceTask!=="function")throw Object.assign(new Error(),{code:"personal_automation_device_unavailable"});
        }
        const result=await service[match[2]==="run-once"?"runManually":"dispatchDevice"](session,id,input,{
          materialBindings:descriptor?[descriptor]:[],
          readConnection:()=>readDeviceConnection({req,session}),
          beforeWorkerWake:(task,submission)=>{
            if(match[2]==="run-once" && submission.created!==true && ["completed","failed","blocked","rejected","canceled","timed_out","lost"].includes(task.status))return;
            if(bindDeviceTask({task,session,req,created:submission.created===true})!==true)throw Object.assign(new Error(),{code:"personal_automation_device_unavailable"});
            if(descriptor && submission.created===true) {
              if(bindWorkspaceTask({task,session,req,connection:workspaceConnection})!==true)throw Object.assign(new Error(),{code:"personal_automation_device_unavailable"});
              workspaceBinding={contractVersion:"device-sandbox-task-material-binding.v1",taskId:task.taskId,taskInputDigest:task.inputDigest,workspaceInputDigest:descriptor.payload.workspaceInputDigest};
            }
          },
        });
        return sendJson(res,200,{ok:true,...result,...(workspaceBinding?{workspaceBinding}:{})});
      }
      if (req.method === "POST" && match[2] === "read") {
        const body = await readJsonBody(req,1024);
        if (!body || Object.keys(body).some(k => k !== "taskId")) throw Object.assign(new Error(),{code:"personal_automation_request_invalid"});
        service.markRead(session,id,body.taskId);
        return sendJson(res,200,{ok:true});
      }
      return sendJson(res,405,{ok:false,error:"personal_automation_method_not_allowed"});
    } catch (error) {
      const code = /^personal_automation_[a-z_]+$/.test(error?.code || "") ? error.code : "personal_automation_unavailable";
      const status = /not_found|input_unavailable/.test(code) ? 404 : /authorization/.test(code) ? 403 : /conflict|terminal|busy/.test(code) ? 409 : /invalid|limit/.test(code) ? 400 : 503;
      return sendJson(res,status,{ok:false,error:code});
    }
  }};
}
