import { latestIntervalSlot } from "../shared/interval-due-slot.mjs";

// Group owns the trigger, not a second task queue or a copy of private rules.
// Definitions/receipts remain canonical; only current online slots are submitted.
export function createLocalPersonalAutomationDispatcher({context,request,ensureConnection,headers,workspace=null,now=()=>Date.now(),onDiagnostic=()=>{}}) {
  let current=null,connectedAt=null,pending=false,generation=0,lastScan=null;
  let controller=new AbortController();
  const attempted=new Map();
  const failures={personal_automation_device_unavailable:"personal_dispatch_device_unavailable",personal_automation_authorization_changed:"personal_dispatch_authorization_changed",personal_automation_revision_conflict:"personal_dispatch_revision_conflict"};
  const same=value=>JSON.stringify(value)===JSON.stringify(context());
  const report=code=>{try{onDiagnostic({stage:"personal_dispatch",code});}catch{}};
  function invalidate() {generation++;controller.abort();controller=new AbortController();attempted.clear();current=null;connectedAt=null;lastScan=null;}
  async function call(path,options={}) {
    const response=await request(path,{...options,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])});
    const value=await response.json();
    if(!response.ok || value.ok!==true)throw Object.assign(new Error(),{code:failures[value.error] || "personal_dispatch_failed"});
    return value;
  }
  async function tick() {
    if(pending)return;
    const identity=context();
    if(!identity?.actorKey){invalidate();return;}
    if(!same(current)){invalidate();current=structuredClone(identity);connectedAt=new Date(now()).toISOString();}
    // A long main-process pause is a new connection boundary, never catch-up.
    if(lastScan!==null && now()-lastScan>60_000){connectedAt=new Date(now()).toISOString();attempted.clear();}
    lastScan=now();pending=true;
    const captured=current,revision=generation;
    try {
      const page=await call("/api/me/personal-automations",{headers:{Accept:"application/json"}});
      if(revision!==generation || !same(captured))return;
      for(const rule of page.automations || []) {
        if(rule.dispatchOwner!=="device" || rule.state!=="active" || now()>=Date.parse(rule.expiresAt) || rule.runCount>=rule.maxRuns)continue;
        const slot=latestIntervalSlot({...rule,afterExclusive:connectedAt,throughInclusive:new Date(now()).toISOString()});
        if(!slot || attempted.get(rule.automationId)>=slot)continue;
        // Failure is reported once for this slot, never silently replayed.
        attempted.set(rule.automationId,slot);
        try {
          await ensureConnection();
          if(revision!==generation || !same(captured))return;
          const workspaceKey=`scheduled:${rule.automationId}:${slot}`;
          const material=workspace?.prepare({key:workspaceKey,employeeId:rule.employeeId});
          const dispatched=await call(`/api/me/personal-automations/${encodeURIComponent(rule.automationId)}/dispatch`,{
            method:"POST",headers:{"Content-Type":"application/json",...headers()},body:JSON.stringify({expectedRevision:rule.revision,...(material?{deviceWorkspaceMaterial:material}:{})}),
          });
          if(revision!==generation || !same(captured))return;
          workspace?.accept({key:workspaceKey,task:dispatched.task,binding:dispatched.workspaceBinding});
          report(({submitted:"personal_dispatch_submitted",busy:"personal_dispatch_busy",exhausted:"personal_dispatch_exhausted",not_due:"personal_dispatch_not_due"})[dispatched.status] || "personal_dispatch_failed");
        } catch(error) {if(revision===generation && same(captured))report(Object.values(failures).includes(error?.code)?error.code:"personal_dispatch_failed");}
      }
    } catch {if(revision===generation && same(captured))report("personal_dispatch_failed");}
    finally {pending=false;}
  }
  return Object.freeze({tick,invalidate});
}
