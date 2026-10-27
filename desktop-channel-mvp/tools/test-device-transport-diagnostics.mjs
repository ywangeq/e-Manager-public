import assert from "node:assert/strict";
import {createDeviceExecutionClient} from "../electron/device-execution-client.mjs";
import {CALENDAR_CACHE_CONTRACT} from "../shared/calendar-cache-contract.mjs";
import {DEVICE_EXECUTION_OPERATION_VERSION,deviceExecutionAdapterDigest,deviceExecutionOperationDigest} from "../shared/device-execution-operation-v1.mjs";
const descriptor={...CALENDAR_CACHE_CONTRACT,adapterVersion:"fixture.v1",risk:"read",credentialMode:"device_local_current_user"};
const attemptId=`device_read_${"b".repeat(64)}`;
for(const stage of ["registration","claim","authority","result_submission"])for(const status of [401,403,429,503,400,"network","invalid"]){
 let reads=0,resultPosts=0,claimed=false,tick;const diagnostics=[];
 const claim={contractVersion:DEVICE_EXECUTION_OPERATION_VERSION,taskId:"fixture-task",toolCallId:"fixture-call",toolId:descriptor.toolId,operationId:descriptor.operationId,
   adapterDigest:deviceExecutionAdapterDigest(descriptor),taskInputDigest:"a".repeat(64),actorDigest:"c".repeat(64),deviceSessionDigest:"d".repeat(64),
   expiresAt:new Date(Date.now()+60_000).toISOString(),input:{start:"2026-10-17T00:00:00Z",end:"2026-10-18T00:00:00Z"}};
 claim.operationDigest=deviceExecutionOperationDigest(claim);
 const client=createDeviceExecutionClient({adapters:[{...descriptor,execute:async()=>{reads++;return {events:[]};}}],actorContext:()=>({key:"fixture",version:1}),isExpectedActor:()=>true,
   onDiagnostic:e=>diagnostics.push(e),setTimeoutFn:fn=>{tick=fn;return {};},clearTimeoutFn(){},
   request:async(url,options)=>{
    if(options.method==="DELETE")return Response.json({ok:true});
    const current=url.endsWith("/session")?"registration":url.endsWith("/claim")?"claim":url.endsWith("/validate")?"authority":"result_submission";
    if(current==="result_submission")resultPosts++;
    if(current===stage){
      if(status==="network")throw Object.assign(new Error("PRIVATE_URL_TOKEN"),{code:"PRIVATE_RAW_CODE"});
      if(status==="invalid")return new Response("PRIVATE_BAD_JSON");
      return new Response("PRIVATE_SERVER_BODY",{status});
    }
    if(current==="claim"){const dispatch=claimed?null:{attemptId,claim};claimed=true;return Response.json({ok:true,dispatch,timing:{contractVersion:"device-execution-timing.v1",remainingMs:60000}});}
    return Response.json({ok:true,allowed:true,status:"completed"});
   }});
 await client.start();
 const code=[401,403].includes(status)?"device_transport_http_auth":status===429?"device_transport_http_rate_limited":status===503?"device_transport_http_server":status===400?"device_transport_http_other":status==="network"?"device_transport_network":"device_transport_response_invalid";
 assert(diagnostics.some(e=>e.stage===stage&&e.code===code),`${stage}/${status}`);
 assert.equal(reads,stage==="result_submission"?1:0,"authority/transport failure never authorizes an effect");
 if(stage==="result_submission"){await tick();assert.equal(reads,1,"unknown submission never replays effect");}
 assert(!JSON.stringify(diagnostics).includes("PRIVATE_"));await client.stop();
}
// Exercise actual combined AbortSignals without waiting out the production budget.
for(const kind of ["timeout","canceled"]) {
 const original=AbortSignal.timeout;let entered,diagnostics=[];
 const started=new Promise(resolve=>entered=resolve);
 if(kind==="timeout")AbortSignal.timeout=()=>AbortSignal.abort(new DOMException("fixture","TimeoutError"));
 try {
  const client=createDeviceExecutionClient({adapters:[descriptor],actorContext:()=>({key:"fixture",version:1}),isExpectedActor:()=>true,
    onDiagnostic:e=>diagnostics.push(e),setTimeoutFn:()=>({}),clearTimeoutFn(){},
    request:async(_url,options)=>{entered();if(options.signal.aborted)throw options.signal.reason;
      return new Promise((_resolve,reject)=>options.signal.addEventListener("abort",()=>reject(options.signal.reason),{once:true}));}});
  const running=client.start();await started;
  if(kind==="canceled")await client.stop();
  await running;if(kind==="timeout")await client.stop();
  assert(diagnostics.some(e=>e.stage==="registration"&&e.code===`device_transport_${kind}`));
 }finally{AbortSignal.timeout=original;}
}
console.log("Device diagnostics: registration/claim/authority/result HTTP/network/invalid categories, private-data exclusion and no replay passed");
