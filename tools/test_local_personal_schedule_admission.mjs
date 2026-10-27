import assert from 'node:assert/strict';
import { createDigitalEmployeeChatHandlers,runtimeSessionKey } from '../server/digital-employee-chat-routes.mjs';
import {runtimePermissionDigest} from '../server/digital-employee-chat/route-support.mjs';
import {createCanonicalRuntimeTaskService} from '../server/agent-runtime/canonical-runtime-task-service.mjs';
import {createSqliteExecutionTaskRepository} from '../server/agent-runtime/sqlite-runtime-task-repository.mjs';
import {createSqliteExecutionAdmissionRepository} from '../server/agent-runtime/execution-admission-repository.mjs';
import {createExecutionTaskWorkerPump} from '../server/agent-runtime/execution-task-worker-pump.mjs';
import {createPersonalAutomationService} from '../server/agent-runtime/personal-automation-service.mjs';
import {createChatSessionFoundationFixture} from './session-foundation-test-fixture.mjs';
// Synthetic providers are test-local; the public runtime catalogs remain empty.
const aiProviderCredentials=[{id:'fixture-credential',provider:'fixture',status:'configured'}];
const aiProviderRoutes=[{id:'fixture-route',name:'Synthetic provider',provider:'fixture',credentialId:'fixture-credential',apiProtocol:'responses',authMode:'bearer',upstreamDialect:'openai_compatible',health:'configured',contextCapability:{contractVersion:'provider-context-capability.v1',profileVersion:'synthetic-v1',estimatorId:'utf8-byte-upper-bound:v1',contextWindowTokens:100000,reserve:{instructionsTokens:1000,toolSchemaTokens:1000,reasoningTokens:1000,toolLoopTokens:1000,outputTokens:1000}}}];
const aiProviderWorkerPools=[];
const employee={id:'local-periodic-fixture',version:'v1',name:'Fixture',status:'在线',level:'企业级',basicSkillIds:[],businessSkillIds:[],toolBindings:[],modelBinding:{model:'fixture-model',modelLevelId:'medium'},runtimeBinding:{preferredProviderRouteId:'fixture-route',runtimeAdapter:'responses_api'}};
const actor={role:'admin',employeeId:'synthetic-actor',identitySource:'test-directory',permissions:['digital-employees:*']};
const foundation=createChatSessionFoundationFixture({keyByte:0x62});
const resolveRoute=({channelId,employeeId,session})=>foundation.resolveSessionRoute({channelId,employeeId,session,sessionKey:runtimeSessionKey({channelId,employeeId,session})});
const route=resolveRoute({channelId:'desktop',employeeId:employee.id,session:actor});
const tasks=createSqliteExecutionTaskRepository({databasePath:':memory:'});
const admissions=createSqliteExecutionAdmissionRepository({databasePath:':memory:',encryptionKey:Buffer.alloc(32,9)});
const pump=createExecutionTaskWorkerPump({repository:tasks,tenantScope:route.tenantScope,workerIdDigest:'b'.repeat(64),heartbeatIntervalMs:0});
const canonical=createCanonicalRuntimeTaskService({executionTaskRepository:tasks,admissionRepository:admissions,workerPump:pump,routeVerifier:foundation.routeAuthority.verify,resolveActorRoute:({actor:session,channelId,employeeId})=>resolveRoute({session,channelId,employeeId})});
const service=createPersonalAutomationService({repository:tasks.personalAutomations,ownerRepository:{},runtimeTaskService:canonical,sessionRepository:foundation.sessionRepository,resolveRoute,resolveEmployee:id=>id===employee.id?employee:null,canInvoke:()=>true,resolveRecoverySession:async()=>actor,permissionDigest:runtimePermissionDigest,localAuthorizationKey:Buffer.alloc(32,3)});
const response=()=>({body:'',headersSent:false,destroyed:false,writableEnded:false,on(){},writeHead(status){this.status=status;this.headersSent=true;},setHeader(){},flushHeaders(){this.headersSent=true;},write(s){this.body+=s;},end(s=''){this.body+=s;this.writableEnded=true;}});
try{
 const session=await foundation.sessionRepository.openSession({route});
 const entry=await foundation.sessionRepository.appendTranscriptEntry({route,sessionId:session.sessionId,idempotencyKey:'source',entry:{type:'message',message:{role:'user',content:'Arrange a bounded synthetic local check.'}}});
 const source=canonical.createConversationTask({employee,session:actor,route,channelId:'desktop',requestId:'source',sourceSystemId:'desktop-device-channel',executionInput:entry,permissionDigest:runtimePermissionDigest(actor),actorLocator:{identitySource:actor.identitySource,subjectId:actor.employeeId,subjectIdType:'employee_id'}});
 const sourceTask=tasks.claimNext({tenantScope:route.tenantScope,workerIdDigest:'c'.repeat(64),leaseDurationMs:60000});
 tasks.settleWithLease({tenantScope:route.tenantScope,taskId:sourceTask.taskId,leaseId:sourceTask.lease.leaseId,workerIdDigest:sourceTask.lease.workerIdDigest,fencingToken:sourceTask.fencingToken,status:'completed',resultSummary:'Synthetic source ready.'});
 const token=await service.issueLocalAuthorization(actor,source.id,new Date(Date.now()+3600000).toISOString());
 const body={message:'Perform the bounded synthetic periodic check.',channelId:'desktop',requestId:'local_schedule_fixture_slot',localScheduleSourceTaskId:source.id,localScheduleAuthorization:token};
 let providerCalls=0;
 const handlers=createDigitalEmployeeChatHandlers({...foundation,resolveSessionRoute:resolveRoute,persistentTaskExecution:true,runtimeTaskService:{...canonical,waitForConversationTask(){throw Object.assign(Error(),{code:'execution_task_wait_timeout'});}},getPersonalAutomationService:()=>service,resolveRecoverySession:async()=>actor,
  requireSession:()=>actor,readJsonBody:async()=>body,aiProviderCredentials,aiProviderRoutes,aiProviderWorkerPools,cleanText:s=>String(s||'').trim(),getDigitalEmployees:()=>[employee],canInvokeDigitalEmployee:()=>true,hasPermission:()=>true,
  providerCredentialSecretStore:{getSecret:()=>({authSecret:'fixture-only',legacyBaseUrl:'https://fixture.invalid/v1'})},providerAdapterRegistry:{adapterIdFor:()=> 'synthetic',async requestPayload({body:payload}){providerCalls++;assert(!JSON.stringify(payload).includes(token));assert(!JSON.stringify(payload).includes('localScheduleContext'));return {output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Synthetic bounded result.'}]}]};}},sendJson:(res,status,data)=>{res.status=status;res.body=JSON.stringify(data);}});
 const res=response();await handlers.handle({method:'POST',headers:{},on(){}},res,new URL('https://fixture/api/digital-employees/'+employee.id+'/local-periodic-task'));
 assert.equal(providerCalls,0,'ingress only submits canonical task');
 const successor=tasks.list({tenantScope:route.tenantScope}).find(task=>task.taskId!==source.id);assert.ok(successor,res.body);assert.equal(successor.sourceSystemId,'local-personal-automation');assert(successor.providerTimeoutPolicy.taskExecutionTotalMs<=sourceTask.providerTimeoutPolicy.taskExecutionTotalMs);assert(!res.body.includes(token));
 const repeated=response();await handlers.handle({method:'POST',headers:{},on(){}},repeated,new URL('https://fixture/api/digital-employees/'+employee.id+'/chat'));assert.equal(tasks.list({tenantScope:route.tenantScope}).length,2);
 const completed=await pump.execute(successor.taskId,handlers.resolvePersistentTaskExecutor(successor));assert.equal(completed.task.status,'completed',completed.task.lastErrorCode);assert.equal(providerCalls,1);
 assert.equal(tasks.personalAutomations.list({tenantScope:route.tenantScope,actorIssuer:route.actorIssuer,actorSubjectDigest:route.actorSubjectDigest}).length,0);
 body.requestId='local_schedule_revoked';employee.toolBindings=[{id:'new-grant',enabled:true}];const denied=response();await handlers.handle({method:'POST',headers:{},on(){}},denied,new URL('https://fixture/api/digital-employees/'+employee.id+'/chat'));assert.equal(denied.status,403);assert.equal(tasks.list({tenantScope:route.tenantScope}).length,2);assert.equal(providerCalls,1);
 console.log('Local slot HTTP -> one canonical task -> shared Worker/Agent/Provider/recovery passed; frozen scope/budget, duplicate convergence, no Center rule and private snapshot excluded from model/HTTP.');
}finally{await pump.close();admissions.close();tasks.close();}
