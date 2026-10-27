import {createControlPlaneStore} from '../server/control-plane-store.mjs';
import {createLocalPersonalAutomationClock} from '../desktop-channel-mvp/electron/local-personal-automation-clock.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import {Readable} from 'node:stream';
import {createSqliteExecutionTaskRepository} from '../server/agent-runtime/sqlite-runtime-task-repository.mjs';
import {createDeviceExecutionCenterServices} from '../server/agent-runtime/device-execution-center-services.mjs';
import {createDeviceExecutionRoutes} from '../server/device-execution-routes.mjs';
import {createDeviceExecutionClient} from '../desktop-channel-mvp/electron/device-execution-client.mjs';
import {createIdempotentEffectService} from '../server/agent-runtime/idempotent-effect-service.mjs';
import {createOperationReceiptProjector} from '../server/agent-runtime/operation-receipt-projector.mjs';
import {localPersonalAutomationRegistration} from '../desktop-channel-mvp/shared/local-personal-automation-contract.mjs';
import {createLocalPersonalAutomationStore} from '../desktop-channel-mvp/electron/local-personal-automation-store.mjs';
import {createLocalPersonalAutomationAdapter} from '../desktop-channel-mvp/electron/local-personal-automation-adapter.mjs';
import {createLocalPersonalAutomationTool} from '../server/local-personal-automation-tool.mjs';
import {localPersonalAutomationRegistrationV2} from '../desktop-channel-mvp/shared/local-personal-automation-contract-v2.mjs';
import {createLocalPersonalAutomationAdapterV2} from '../desktop-channel-mvp/electron/local-personal-automation-adapter-v2.mjs';
import {matchesLocalScheduleConfigContext} from '../desktop-channel-mvp/shared/local-schedule-config-scope.mjs';
import {readJsonBody} from '../server/auth/server-support.mjs';
// The authority may succeed while argument validation fails. Do not collapse
// that failure, or an executor exception after dispatch, into revoked access.
{
 const task={taskId:'synthetic-diagnostics',employeeId:'assistant'};
 let calls=0,authError=null,executeError=null,resultError=null,reply={ok:true,status:'completed'};
 const executor={toolDefinitions:()=>[{name:'personal_automations_v2',parameters:{...localPersonalAutomationRegistrationV2.descriptor.inputSchema}}],
  safeToolCatalog:()=>[],execute:async()=>{calls++;if(executeError)throw executeError;return reply;},agentResultFor:()=>{if(resultError)throw resultError;return null;}};
 const service={authorizeConversation:async()=>{if(authError)throw authError;}};
 const tool=createLocalPersonalAutomationTool({executor,task,service,session:{}});
 const run=argumentsValue=>tool.execute({name:'personal_automations',arguments:argumentsValue},{runtimeTask:task});
 const args={action:'create',executionInstruction:'PRIVATE synthetic work',intervalSeconds:60,startAt:'2026-10-19T08:00:00.000Z',expiresAt:'2026-10-20T08:00:00.000Z',maxRuns:2,timezone:'Asia/Shanghai'};
 for(const bad of [{...args,startAt:'invalid-date'},{...args,intervalSeconds:30},{...args,authorization:'PRIVATE injected identity'}]){
  const result=await run(bad);assert.equal(result.error,'personal_automation_request_invalid');assert.match(result.safeSummary,/参数/);assert(!JSON.stringify(result).includes('PRIVATE'));assert.equal(calls,0);
 }
 authError=Object.assign(Error('PRIVATE exception'),{code:'personal_automation_authorization_changed'});
 assert.equal((await run(args)).error,'personal_automation_authorization_changed');assert.equal(calls,0);
 authError=Error('PRIVATE backend failure');
 const unavailable=await run(args);assert.equal(unavailable.error,'personal_automation_authorization_check_failed');assert(!JSON.stringify(unavailable).includes('PRIVATE'));assert.equal(calls,0);
 authError=null;
 assert.equal((await run({...args,targetEmployeeId:'other'})).error,'personal_automation_scope_denied');assert.equal(calls,0);
 executeError=Error('PRIVATE executor failure');
 assert.equal((await run(args)).error,'personal_automation_execution_failed');assert.equal(calls,1);
 executeError=null;resultError=Error('PRIVATE result processing failure');
 assert.equal((await run(args)).error,'personal_automation_result_invalid');assert.equal(calls,2);
 resultError=null;reply={ok:false,status:'blocked',error:'device_execution_claim_expired'};
 const expired=await run(args);assert.equal(expired.error,'device_execution_claim_expired');assert.match(expired.safeSummary,/执行时限/);
 reply={ok:true,status:'completed'};assert.equal((await run(args)).ok,true);
 const scheduled=createLocalPersonalAutomationTool({executor,task:{...task,sourceSystemId:'local-personal-automation'},service,session:{}});
 assert.equal((await scheduled.execute({name:'personal_automations',arguments:args},{runtimeTask:task})).error,'personal_automation_scheduled_action_forbidden');
}
for(const v2 of [false,true]){
const root=fs.mkdtempSync(path.join(os.tmpdir(),'local-personal-runtime-')),hash=s=>crypto.createHash('sha256').update(s).digest('hex');
let repository,services,client,store,permitted=true;let caller={id:'assistant',localScheduleConfigScope:'delegate'},queuedPrepared=false;const actor={tenantScope:'synthetic-tenant',actorDigest:hash('actor')};
const governance=createControlPlaneStore({storePath:path.join(root,'control.json'),projectRoot:root});
 if(v2)governance.saveLocalScheduleConfigScope({employeeId:'assistant',localScheduleConfigScope:'delegate',expectedRevision:0});
 const liveCaller=()=>v2?{...caller,localScheduleConfigScope:governance.readDesktopChannelAvailability()[0].localScheduleConfigScope}:caller;
try{
 repository=createSqliteExecutionTaskRepository({databasePath:path.join(root,'center.sqlite'),deviceReadSchemaPhase:'prepare'});repository.close();
 repository=createSqliteExecutionTaskRepository({databasePath:path.join(root,'center.sqlite'),deviceReadSchemaPhase:'activate',receiptEncryptionKey:crypto.randomBytes(32)});
 services=createDeviceExecutionCenterServices({repository:{...repository,deviceReads:{...repository.deviceReads,create(args){const result=repository.deviceReads.create(args);if(args.binding.toolCallId==='queued-revoked')queuedPrepared=true;return result;}}},operations:[localPersonalAutomationRegistration,...(v2?[localPersonalAutomationRegistrationV2]:[])],resolveActor:x=>x,resolveRecoverySession:async()=>actor,isPublished:()=>true,isManagedHttpsRequest:()=>true,authorizePlatformOperation:async({input,entry})=>permitted && (entry.descriptor.operationId===localPersonalAutomationRegistration.descriptor.operationId || matchesLocalScheduleConfigContext(input,liveCaller())),authorizeTaskOperation:async()=>permitted,
  idempotentEffectService:createIdempotentEffectService({repository}),operationReceiptProjector:createOperationReceiptProjector({digestKey:crypto.randomBytes(32)})});
 const routes=createDeviceExecutionRoutes({transport:services.transport,requireSession:()=>actor,readJsonBody,sendJson:(res,status,body)=>Object.assign(res,{status,body})});
 const request=async(url,options)=>{const req=Readable.from(options.body===undefined?[]:[options.body]);req.method=options.method;req.headers=options.headers;const res={setHeader(){}};await routes.handle(req,res,new URL(url,'https://center.test'));return Response.json(res.body,{status:res.status});};
 // Encryption is exercised independently in test_local_personal_automations; this fixture uses an opaque test envelope.
 store=createLocalPersonalAutomationStore({databasePath:path.join(root,'device.sqlite'),context:()=>({center:'https://center.test',actorKey:'actor',actorVersion:1}),encryption:{isAvailable:async()=>true,encrypt:async s=>Buffer.from(s).toString('base64'),decrypt:async s=>Buffer.from(s,'base64').toString()}});
 client=createDeviceExecutionClient({request,adapters:[createLocalPersonalAutomationAdapter({store,context:()=>({center:'https://center.test',actorKey:'actor',actorVersion:1})}),...(v2?[createLocalPersonalAutomationAdapterV2({store,context:()=>({center:'https://center.test',actorKey:'actor',actorVersion:1})})]:[])],actorContext:()=>({key:'actor',version:1}),isExpectedActor:()=>true,setTimeoutFn:()=>({}),clearTimeoutFn:()=>{}});await client.start();
 const submitted=repository.submitOrGet({tenantScope:actor.tenantScope,actorIssuer:'sso',actorSubjectDigest:actor.actorDigest,employeeId:'assistant',employeeVersion:'v1',sessionId:'session',sourceSystemId:'desktop-device-channel',channelId:'desktop',taskType:'digital_employee_chat',submissionScope:'scope',idempotencyKey:'source',inputDigest:hash('input'),executionInputRef:{kind:'transcript_entry',refId:'entry'}});
 assert.equal(services.bindTask({task:submitted.task,session:actor,req:{headers:client.headers()},created:true}),true);
 const task=repository.claimNext({tenantScope:actor.tenantScope,workerIdDigest:hash('worker'),leaseDurationMs:120000,maxGlobalLeases:1,maxActorLeases:1,maxEmployeeLeases:1});
 const executor=services.tools.createForTask({employee:{toolBindings:[]},session:actor,task,ownership:{leaseId:task.lease.leaseId,workerIdDigest:task.lease.workerIdDigest,fencingToken:task.fencingToken},platformOnly:true,authorizeToolCall:async()=>({status:'blocked'}),authorizePlatformOperation:async()=>({status:permitted?'allowed':'blocked'})});
 const authority={authorizeConversation:async()=>{assert.equal(permitted,true);return task;},authorizeLocalScheduleTask:async()=>{throw Error('legacy schedule authority must not be used');},issueLocalAuthorization:async()=>{throw Error('legacy schedule authority must not be used');}};
 const tool=createLocalPersonalAutomationTool({executor,task,service:authority,session:actor,resolveCaller:liveCaller,availableTargets:()=>[{id:'assistant'},{id:'arbitrary-worker'}]});assert.ok(tool);
 const args={action:'create',executionInstruction:'PRIVATE_TASK_ONLY_WORK',intervalSeconds:60,startAt:new Date(Date.now()+60000).toISOString(),expiresAt:new Date(Date.now()+86400000).toISOString(),maxRuns:3,timezone:'Asia/Shanghai',...(v2?{targetEmployeeId:'arbitrary-worker'}:{})};
 async function pump(call){let done=false;const promise=tool.execute(call,{runtimeTask:task}).finally(()=>{done=true;});for(let n=0;n<200&&!done;n++){await Promise.resolve();await client.start();}return promise;}
 const result=await pump({name:'personal_automations',callId:'create-rule',arguments:args});assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.automation.storageOwner,'device');assert.equal((await store.list()).length,1);assert.ok(!JSON.stringify(result).includes('PRIVATE_TASK_ONLY_WORK'));assert.ok(!JSON.stringify(result).includes('synthetic-private-source-proof'));
 assert.equal((await pump({name:'personal_automations',callId:'create-rule',arguments:args})).recordedEffect,true);assert.equal((await store.list()).length,1,'existing canonical receipt prevents duplicate local writes');
 const scheduled=createLocalPersonalAutomationTool({executor,task:{...task,sourceSystemId:'local-personal-automation'},service:authority,session:actor,resolveCaller:liveCaller,availableTargets:()=>[{id:'assistant'},{id:'arbitrary-worker'}]});
 assert.deepEqual(scheduled.toolDefinitions()[0].parameters.properties.action.enum,['list','detail','pause','disable']);
 assert.equal((await scheduled.execute({name:'personal_automations',callId:'nested',arguments:args},{runtimeTask:task})).ok,false,'periodic execution cannot append schedules');
 assert.equal((await pump({name:'personal_automations',callId:'spoof',arguments:{...args,employeeId:'another'}})).ok,false);
 if(!v2)assert.equal((await pump({name:'personal_automations',callId:'legacy-mutation',arguments:{action:'disable',automationId:(await store.list())[0].automationId,expectedRevision:1}})).error,'personal_automation_client_update_required');
 if(v2){
  const saved=(await store.list())[0];assert.equal(saved.employeeId,'arbitrary-worker');assert.equal(saved.sourceTaskId,task.taskId);
  const updated=await pump({name:'personal_automations',callId:'update-rule',arguments:{action:'update',automationId:saved.automationId,expectedRevision:saved.revision,executionInstruction:'New private instruction'}});assert.equal(updated.ok,true,JSON.stringify(updated));
  assert.equal((await store.get(saved.automationId)).executionInstruction,'New private instruction');
  let clockNow=Date.parse(args.startAt)-60000,submissions=0;
  const localClock=createLocalPersonalAutomationClock({store,context:()=>({center:'https://center.test',actorKey:'actor',actorVersion:1}),now:()=>clockNow,submitInstruction:async rule=>{submissions++;assert.equal(rule.employeeId,'arbitrary-worker');assert.equal(rule.executionInstruction,'New private instruction');return {ok:true,taskId:'ordinary-execution-task'};}});
  await localClock.tick();assert.equal(submissions,0,'configuration never starts business work');clockNow+=60000;await localClock.tick();assert.equal(submissions,1,'due slot sends the chosen employee to ordinary task submission');localClock.invalidate();
  for(const key of ['callerEmployeeId','configScope','employeeId','authorization'])assert.equal((await pump({name:'personal_automations',callId:'spoof-'+key,arguments:{action:'list',[key]:'delegate'}})).ok,false);
  assert(!JSON.stringify(tool.toolDefinitions()).includes('callerEmployeeId'));
  // Queue with the live delegate value; revoke without changing asset version.
  const abort=new AbortController();let done=false;
  const queued=tool.execute({name:'personal_automations',callId:'queued-revoked',arguments:{action:'update',automationId:saved.automationId,expectedRevision:(await store.get(saved.automationId)).revision,executionInstruction:'Must never be saved'}},{runtimeTask:task,signal:abort.signal}).finally(()=>{done=true;});
  for(let n=0;n<200 && !queuedPrepared;n++)await Promise.resolve();
  assert.equal(queuedPrepared,true,'revocation occurs after canonical prepare');
  governance.saveLocalScheduleConfigScope({employeeId:'assistant',localScheduleConfigScope:'self',expectedRevision:1});
  for(let n=0;n<100&&!done;n++){await client.start();await Promise.resolve();}
  abort.abort();assert.equal((await queued).ok,false,'queued scope rechecked');
  assert.equal((await store.get(saved.automationId)).executionInstruction,'New private instruction','revoked queued write made no mutation');
 }
 permitted=false;assert.equal((await pump({name:'personal_automations',callId:'revoked',arguments:{action:'list'}})).ok,false);
 assert.equal(repository.personalAutomations.list({tenantScope:actor.tenantScope,actorIssuer:'sso',actorSubjectDigest:actor.actorDigest}).length,0,'Center has tasks/receipts, no new personal definitions');
 console.log('Canonical lease/receipt -> authenticated Device transport -> local encrypted-store adapter create; no Center rule, replay prevention, scheduled restrictions and revocation passed.');
}finally{await client?.stop();services?.close();repository?.close();await store?.close();fs.rmSync(root,{recursive:true,force:true});}

}
