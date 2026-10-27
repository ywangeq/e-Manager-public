import assert from 'node:assert/strict';
import {createDeviceExecutionOperationExecutor} from '../electron/device-execution-operation-executor.mjs';
import {CLI_EXECUTION_DESCRIPTOR as descriptor,CLI_CATALOG_DIGEST} from '../shared/cli-execution-contract.mjs';
import {DEVICE_EXECUTION_OPERATION_VERSION,deviceExecutionAdapterDigest,deviceExecutionOperationDigest,normalizeDeviceExecutionClaim} from '../shared/device-execution-operation-v1.mjs';
import {safeDeviceReadDiagnostic} from '../shared/device-read-diagnostics.mjs';
const now=Date.parse('2026-10-16T12:00:00Z');
const body={contractVersion:DEVICE_EXECUTION_OPERATION_VERSION,taskId:'fixture-task',toolCallId:'fixture-call',toolId:descriptor.toolId,operationId:descriptor.operationId,adapterDigest:deviceExecutionAdapterDigest(descriptor),taskInputDigest:'a'.repeat(64),actorDigest:'b'.repeat(64),deviceSessionDigest:'c'.repeat(64),expiresAt:new Date(now+120000).toISOString(),input:{executableId:'lark-cli',catalogDigest:CLI_CATALOG_DIGEST,mode:'help',argv:['minutes'],operation:null}};
const claim={...body,operationDigest:deviceExecutionOperationDigest(body)};
let executed=0,validated=0;
const execute=async(value,offset=0,output={ok:true,status:'completed',code:'',data:{}})=>{
 const logs=[];
 const executor=createDeviceExecutionOperationExecutor({adapters:[{...descriptor,execute:async()=>{executed++;return output;}}],validateLiveClaim:async()=>{validated++;return true;}});
 const result=await executor.execute(value,{budget:{remaining:()=>120000-offset},onDiagnostic:event=>{const safe=safeDeviceReadDiagnostic(event);if(safe)logs.push(safe);}});
 const final=safeDeviceReadDiagnostic({stage:'execution_finished',code:result.code||result.status});assert(final,'every rejection code is retained');logs.push(final);
 return {result,logs};
};
for(const [value,offset,expected] of [
 [{...claim,extra:'PRIVATE_INPUT'},0,'device_execution_claim_shape_invalid'],
 [{...claim,adapterDigest:'0'.repeat(64)},0,'device_execution_operation_mismatch'],
 [claim,120001,'device_execution_claim_expired'],

 [{...claim,input:{...claim.input,argv:['auth','login']}},0,'device_execution_input_invalid'],
 [{...claim,operationDigest:'0'.repeat(64)},0,'device_execution_digest_invalid'],
 [{...claim,toolId:'unregistered-tool'},0,'device_execution_operation_unavailable'],
 ]){
 const valueResult=await execute(value,offset);assert.equal(valueResult.result.code,expected);assert.equal(executed,0);assert.equal(validated,0);
 assert.equal(JSON.stringify(valueResult.logs).includes('PRIVATE_INPUT'),false);assert.equal(normalizeDeviceExecutionClaim(value,descriptor,now+offset),null);
}
// The Center still rejects overlong issuance; Desktop does not compare clocks.
assert.equal(normalizeDeviceExecutionClaim(claim,descriptor,now-500),null);
assert.equal((await execute(claim)).result.status,'completed');assert.equal(executed,1);assert.equal(validated,2);
assert.equal((await execute(claim,0,{bad:'PRIVATE_RESULT'})).result.code,'device_execution_result_invalid');
assert.equal((await execute(claim,0,{ok:true,status:'completed',code:'',data:'x'.repeat(1024*1024)})).result.code,'device_execution_result_too_large');
const blocked=await execute(claim,0,{ok:false,status:'blocked',code:'cli_center_identity_unavailable',data:null});
assert(blocked.logs.some(item=>item.stage==='adapter_result'&&item.code==='cli_center_identity_unavailable'));
const safe=safeDeviceReadDiagnostic({stage:'association',code:'association_center_unavailable',actorKey:'PRIVATE_ACTOR',path:'PRIVATE_PATH'});
assert.deepEqual(Object.keys(safe).sort(),['at','code','stage']);assert(!JSON.stringify(safe).includes('PRIVATE_'));
assert.equal(safeDeviceReadDiagnostic({stage:'execution_failed',code:'PRIVATE_EXCEPTION'}),null);
console.log('Device diagnostics: pre-execution rejection categories, invalid time-window reproduction, result validation/size, safe adapter failures and no payload leakage passed');

const {createManagedLarkCli}=await import('../electron/managed-lark-cli.mjs');
const {createManagedCliExecutionAdapter}=await import('../electron/managed-cli-execution-adapter.mjs');
const fs=await import('node:fs'), os=await import('node:os'), path=await import('node:path');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'cli-resource-diagnostic-'));
try {
 for(const [message,expected] of [['lark_cli_resource_integrity_invalid','cli_resources_invalid'],['PRIVATE_OS_ERROR','cli_resources_unavailable']]){
  const cli=createManagedLarkCli({resourcesPath:()=>'/fixture/resources',userDataPath:()=>directory,centerOrigin:()=> 'https://fixture.test',actorContext:()=>({key:'fixture',version:1}),isExpectedActor:()=>true,
    verifyResources:()=>{throw Error(message);},spawnProcess:()=>{throw Error('must not spawn');}});
  const adapter=createManagedCliExecutionAdapter({cli,connection:{}});
  const result=await adapter.execute(claim.input,{});assert.equal(result.code,expected);assert.equal(result.status,'blocked');
  assert(safeDeviceReadDiagnostic({stage:'adapter_result',code:result.code}));assert(!JSON.stringify(result).includes('PRIVATE_OS_ERROR'));
 }
} finally {fs.rmSync(directory,{recursive:true,force:true});}
console.log('Packaged CLI integrity/missing resources classify before spawn without leaking OS error/path passed');
