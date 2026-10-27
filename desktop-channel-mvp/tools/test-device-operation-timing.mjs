import assert from "node:assert/strict";
import { createDeviceExecutionBudget, DEVICE_EXECUTION_TIMING_VERSION } from "../shared/device-operation-timing.mjs";
import { createDeviceExecutionOperationExecutor } from "../electron/device-execution-operation-executor.mjs";
import { DEVICE_EXECUTION_OPERATION_VERSION, deviceExecutionAdapterDigest, deviceExecutionOperationDigest } from "../shared/device-execution-operation-v1.mjs";
import { CLI_EXECUTION_DESCRIPTOR, CLI_CATALOG_DIGEST } from "../shared/cli-execution-contract.mjs";
const timing = remainingMs => ({contractVersion:DEVICE_EXECUTION_TIMING_VERSION, remainingMs});
let clock = 1400;
const budget = createDeviceExecutionBudget(timing(120000), 1000, () => clock);
assert.equal(budget.remaining(),119600,"entire claim RTT is deducted");
clock=2000; assert.equal(budget.remaining(),119000);
clock=121000; assert.equal(budget.remaining(),0);
clock=1000; assert.equal(budget.remaining(),0,"backwards monotonic clock never restores budget");
for (const value of [undefined, {}, timing(120001), timing(-1), timing(Infinity), {...timing(1000),extra:true}, {...timing(1000),contractVersion:'unknown'}]) {
  assert.equal(createDeviceExecutionBudget(value,0,()=>1),null);
}
clock=1200; assert.equal(createDeviceExecutionBudget(timing(1000),0,()=>clock).remaining(),0,"delayed receipt cannot extend the lease");
let calls=0, authority=true, at=0, phase=()=>{};
const adapter={...CLI_EXECUTION_DESCRIPTOR,execute:async()=>{calls++; phase(); return {ok:true,status:'completed',code:'',data:{}};}};
const body={contractVersion:DEVICE_EXECUTION_OPERATION_VERSION,taskId:'fixture-task',toolCallId:'fixture-call',toolId:adapter.toolId,operationId:adapter.operationId,
  adapterDigest:deviceExecutionAdapterDigest(adapter),taskInputDigest:'a'.repeat(64),actorDigest:'b'.repeat(64),deviceSessionDigest:'c'.repeat(64),
  expiresAt:'2026-10-19T06:07:46.444Z',input:{executableId:'lark-cli',catalogDigest:CLI_CATALOG_DIGEST,mode:'help',argv:['minutes'],operation:null}};
const claim={...body,operationDigest:deviceExecutionOperationDigest(body)};
const executor=createDeviceExecutionOperationExecutor({adapters:[adapter], validateLiveClaim:async()=>authority});
const makeBudget=()=>createDeviceExecutionBudget(timing(100),at,()=>at);
assert.equal((await executor.execute(claim)).code,'device_execution_timing_unavailable');assert.equal(calls,0);
authority=false;assert.equal((await executor.execute(claim,{budget:makeBudget()})).code,'device_execution_authority_unavailable');assert.equal(calls,0);
authority=true;
const expired=makeBudget();at+=101;
assert.equal((await executor.execute(claim,{budget:expired})).code,'device_execution_claim_expired');assert.equal(calls,0);
phase=()=>{at+=101;};
assert.equal((await executor.execute(claim,{budget:makeBudget()})).code,'device_execution_claim_expired');assert.equal(calls,1,"expiry after execution cannot publish/replay a result");
phase=()=>{authority=false;};
assert.equal((await executor.execute(claim,{budget:makeBudget()})).code,'device_execution_authority_changed');assert.equal(calls,2);
console.log('Server budget/RTT, invalid or absent timing, monotonic expiry, live revocation and post-effect expiry passed');

// New Group on an old/malformed Center must explain the incompatibility and
// never fall back to local date arithmetic or execute the consumed claim.
const {createDeviceExecutionClient}=await import('../electron/device-execution-client.mjs');
for (const value of [undefined,timing(120001)]) {
  let consumed=false, executions=0, observed='',poll;
  const client=createDeviceExecutionClient({
    adapters:[{...adapter,execute:async()=>{executions++;return {ok:true,status:'completed',code:'',data:{}};}}],
    actorContext:()=>({key:'fixture',version:1}),isExpectedActor:()=>true,onFailed:(_claim,code)=>{observed=code;},
    setTimeoutFn:fn=>{poll=fn;return {};},clearTimeoutFn:()=>{},
    request:async(url)=>url.endsWith('/claim') ? Response.json({ok:true,dispatch:consumed?null:(consumed=true,{attemptId:`device_read_${'b'.repeat(64)}`,claim}),...(value===undefined?{}:{timing:value})}) : Response.json({ok:true}),
  });
  await client.start();assert.equal(executions,0);assert.equal(observed,'device_execution_timing_unavailable');
  await poll();assert.equal(executions,0);await client.stop();
}
console.log('New Group/legacy Center timing incompatibility is explicit and never executes/replays passed');
