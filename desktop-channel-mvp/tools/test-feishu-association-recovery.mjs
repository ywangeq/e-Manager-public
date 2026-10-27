import assert from 'node:assert/strict';
import {createFeishuCenterIdentityReader} from '../electron/feishu-center-identity.mjs';
import {createDesktopFeishuCliConnection} from '../electron/desktop-feishu-cli-connection.mjs';
import {createManagedCliExecutionAdapter} from '../electron/managed-cli-execution-adapter.mjs';
import {CLI_CATALOG_DIGEST,cliArgvDigest} from '../shared/cli-execution-contract.mjs';
import {createDesktopSubsystemConnections} from '../electron/desktop-subsystem-connections.mjs';
import {subsystemConnectionPresentation} from '../src/lib/subsystemConnectionPresentation.js';
let actor={key:'fixture-a',version:1,identitySource:'fortress-sso-v3',feishuUnionId:'fixture-union'},center='ok',requestCount=0,cliCalls=[],businessCalls=0,failAfterCli=false,clock=Date.parse('2026-10-16T12:00:00Z');
const saved=new Set(),diagnostics=[];
const current=(key,version)=>key===actor.key&&version===actor.version;
const reader=createFeishuCenterIdentityReader({actorContext:()=>actor,isExpectedActor:current,normalizeActorKey:x=>x,
 request:async()=>{requestCount++;if(center==='throw')throw Error('PRIVATE_NETWORK_ERROR');
   if(center==='broken')return {ok:true,status:200,json:async()=>{throw Error('PRIVATE_JSON');}};
   if(center!=='ok')return Response.json({ok:false},{status:Number(center)});
   return Response.json({ok:true,session:{employeeId:actor.key,identitySource:actor.identitySource,feishuUnionId:actor.feishuUnionId}});}});
const create=()=>createDesktopFeishuCliConnection({readActor:reader,actorContext:()=>actor,isExpectedActor:current,now:()=>clock,
 intentStore:{has:key=>saved.has(key),set:(key,value)=>value?saved.add(key):saved.delete(key)},onDiagnostic:e=>diagnostics.push(e),
 run:async args=>{cliCalls.push(args);if(args[0]==='auth')return {appId:'cli_fixtureapp',verified:true,identities:{user:{openId:'fixture-open',status:'ready',tokenStatus:'valid',verified:true,expiresAt:new Date(clock+3600000).toISOString()}}};
   if(failAfterCli)center='503';
   return {ok:true,identity:'user',data:{open_id:'fixture-open',union_id:'fixture-union'}};}});
let connection=create();await connection.connect();assert.equal((await connection.status()).state,'authenticated');assert(saved.has(actor.key));
const authenticatedAt=(await connection.status()).authenticatedAt;
for(const failure of ['503','throw','broken']){
 center=failure;await connection.check();let state=await connection.status();
 assert.equal(state.state,'verification_required');assert.equal(state.reasonCode,'feishu_center_identity_unavailable');assert.equal(state.authenticatedAt,authenticatedAt);assert(saved.has(actor.key));
 await assert.rejects(connection.executeAssociatedOperation(async()=>businessCalls++),error=>error.code==='cli_center_identity_unavailable');assert.equal(businessCalls,0);
 assert.equal(JSON.stringify(state).includes('PRIVATE_'),false);
 const view=subsystemConnectionPresentation({...state,associationOnly:true,actions:['check','disconnect']});assert.equal(view.label,'已关联 · 待核验');assert(view.message.includes('无需重复扫码'));
 center='ok';await connection.executeAssociatedOperation(async()=>businessCalls++);assert.equal((await connection.status()).state,'authenticated');businessCalls=0;
}
// The final Center check is equally required: no half-verified account is admitted.
failAfterCli=true;await connection.check();assert.equal((await connection.status()).state,'verification_required');
failAfterCli=false;center='ok';await connection.check();assert.equal((await connection.status()).state,'authenticated');
// Proof lost during a running business operation cannot pass the post fence.
let releaseOperation, operationStarted;
const started=new Promise(resolve=>operationStarted=resolve);
const inFlight=connection.executeAssociatedOperation(async()=>{operationStarted();await new Promise(resolve=>releaseOperation=resolve);return 'PRIVATE_RESULT';});
await started;center='503';await connection.check();releaseOperation();
await assert.rejects(inFlight,/cli_post_verification_unavailable/);
center='ok';await connection.check();
// A write already dispatched remains unknown when its post-identity check fails.
const writeAdapter=createManagedCliExecutionAdapter({connection,cli:{execute:async()=>{center='503';await connection.check();return {value:{ok:true}};}}});
const writeArgv=['mail','+send','--subject','synthetic'];
const writeResult=await writeAdapter.execute({executableId:'lark-cli',catalogDigest:CLI_CATALOG_DIGEST,mode:'execute',argv:writeArgv,operation:{domain:'mail',path:'mail/+send',risk:'write',argvDigest:cliArgvDigest(writeArgv)}},{});
assert.equal(writeResult.status,'unknown');assert.equal(writeResult.code,'cli_post_verification_unavailable');
center='ok';await connection.check();
// A stale proof after navigation or a cold start is refreshed before executing.
clock+=61000;assert.equal((await connection.status()).state,'verification_required');
const before=requestCount;await connection.executeAssociatedOperation(async()=>businessCalls++);assert(requestCount>=before+2);assert.equal(businessCalls,1);
connection=create();assert.equal((await connection.status()).state,'verification_required');await connection.executeAssociatedOperation(async()=>businessCalls++);assert.equal((await connection.status()).state,'authenticated');
// Real subsystem reconfiguration/navigation never removes the underlying association.
const subsystems=createDesktopSubsystemConnections({actorContext:()=>actor,isExpectedActor:current,personalConnectionIds:['lark-cli-openapi'],adapters:new Map([['lark-cli-openapi',connection]])});
subsystems.configure([]);assert.equal((await subsystems.request({action:'list'})).connections[0].state,'authenticated');
subsystems.configure([]);assert.equal((await subsystems.request({action:'list'})).connections[0].state,'authenticated');subsystems.clear();
// The shared CLI adapter preserves the distinction all the way to the Agent result.
center='503';await connection.check();
const adapter=createManagedCliExecutionAdapter({connection,cli:{execute:async()=>{throw Error('should not execute');}}});
const argv=['minutes','+fetch','--token','synthetic'];
const result=await adapter.execute({executableId:'lark-cli',catalogDigest:CLI_CATALOG_DIGEST,mode:'execute',argv,operation:{domain:'minutes',path:'minutes/+fetch',risk:'read',argvDigest:cliArgvDigest(argv)}},{});
assert.equal(result.code,'cli_center_identity_unavailable');assert.equal(result.status,'blocked');
center='ok';await connection.disconnect();const disconnectedCalls=requestCount;
await assert.rejects(connection.executeAssociatedOperation(async()=>businessCalls++),/cli_not_connected/);assert.equal(requestCount,disconnectedCalls,'explicit disconnect cannot auto-associate');
center='401';assert.equal(await reader(),null,'explicit Center session rejection remains fail closed');
assert(cliCalls.every(args=>!args.includes('login')&&!args.includes('logout')&&!args.includes('config')));
assert(diagnostics.some(item=>item.code==='association_center_unavailable'));
console.log('Feishu association: transient Center failure retains intent, blocks business, recovers through both identity checks; cold/navigation/stale proof recovery, explicit disconnect, safe Agent code passed');
