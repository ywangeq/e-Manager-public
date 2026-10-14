import assert from "node:assert/strict";
import { createLocalPersonalAutomationDispatcher } from "../electron/local-personal-automation-dispatcher.mjs";
let time=Date.parse("2026-10-12T00:00:00.000Z"),identity={actorKey:"synthetic",actorVersion:1,center:"https://synthetic.invalid",associationGeneration:1};
let fail=false,errorCode="",posts=0,checks=0;
const diagnostics=[];
const rule={automationId:"synthetic-rule",employeeId:"synthetic-personal",revision:1,dispatchOwner:"device",state:"active",startAt:new Date(time).toISOString(),expiresAt:new Date(time+86400000).toISOString(),intervalSeconds:60,maxRuns:100,runCount:0,privateInstruction:"synthetic-private-sentinel"};
const dispatcher=createLocalPersonalAutomationDispatcher({context:()=>identity,now:()=>time,headers:()=>({"x-digital-workforce-execution-device":"synthetic"}),
  ensureConnection:async()=>{checks++;},onDiagnostic:value=>diagnostics.push(value),
  request:async (url,options)=>{
    if(options.method!=="POST")return Response.json({ok:true,automations:[rule,{...rule,automationId:"server-rule",dispatchOwner:"center"}]});
    posts++;assert.deepEqual(JSON.parse(options.body),{expectedRevision:1},"no body, credential or actor enters dispatch");
    if(fail)return Response.json({ok:false,error:errorCode},{status:503});
    return Response.json({ok:true,status:"submitted"});
  },
});
await dispatcher.tick();assert.equal(posts,0,"launch does not catch up an old slot");
time+=60000;await dispatcher.tick();assert.equal(posts,1);assert.equal(checks,1);
await dispatcher.tick();assert.equal(posts,1,"same slot is not repeated");
time+=60000;fail=true;await dispatcher.tick();assert.equal(posts,2);await dispatcher.tick();assert.equal(posts,2,"failure is not silently retried");
fail=false;time+=5*60000;await dispatcher.tick();assert.equal(posts,2,"long main pause does not catch up");
time+=60000;await dispatcher.tick();assert.equal(posts,3);
identity={...identity,actorKey:"other",actorVersion:2};dispatcher.invalidate();await dispatcher.tick();assert.equal(posts,3,"switching starts a new online boundary");
assert.equal(JSON.stringify(diagnostics).includes("sentinel"),false);
assert(diagnostics.some(value=>value.code==="personal_dispatch_failed"));
time+=60000;fail=true;errorCode="personal_automation_device_unavailable";await dispatcher.tick();
assert.equal(diagnostics.at(-1).code,"personal_dispatch_device_unavailable");
const failedPosts=posts;await dispatcher.tick();assert.equal(posts,failedPosts,"typed connection failure also has no automatic retry");
dispatcher.invalidate();
console.log("Local online clock, canonical dispatch-only body, no catchup/retry, server-owner exclusion and account fence passed");
