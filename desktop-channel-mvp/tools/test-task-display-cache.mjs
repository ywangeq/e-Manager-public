import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTaskDisplayCache, TASK_DISPLAY_CACHE_FILE_VERSION } from "../electron/task-display-cache.mjs";
import { createEncryptedConversationDisplayCacheFilePersistence } from "../electron/conversation-display-cache.mjs";
import { createDesktopMyTasksService } from "../electron/desktop-my-tasks-service.mjs";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "task-display-test-"));
const file = path.join(root, "display.json"), key = crypto.randomBytes(32);
let now = Date.parse("2026-10-13T01:00:00Z"), encryptionHeld = null, decryptionHeld = null;
const encryption = { isAvailable: async () => true,
  encrypt: async text => {
    if (encryptionHeld) await encryptionHeld;
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    return Buffer.concat([iv, cipher.update(text), cipher.final(), cipher.getAuthTag()]).toString("base64");
  },
  decrypt: async text => {
    if (decryptionHeld) await decryptionHeld;
    const bytes = Buffer.from(text, "base64"), decipher = crypto.createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString();
  },
};
const makeCache = () => createTaskDisplayCache({encryption,now:()=>now,ttlMs:1000,maxEntries:2,
  persistence:createEncryptedConversationDisplayCacheFilePersistence({filePath:file,contractVersion:TASK_DISPLAY_CACHE_FILE_VERSION})});
const scope = {center:"https://center.test",centerInstanceId:"synthetic",tenantScope:"synthetic",actorKey:"actor-one",employeeId:"worker",taskId:"task-one"};
const event = (seq,eventType,data) => ({contractVersion:"task-event.v1",taskId:scope.taskId,seq,taskRevision:seq,eventType,occurredAt:"2026-10-13T01:00:00Z",data});
const events=[event(1,"task.result_available",{resultKind:"conversation_history"}),event(2,"task.state_changed",{status:"completed",code:"worker_settled",waitReasonCode:null,lastErrorCode:null,attemptCount:1,recoveryCount:0})];
const eventPage={ok:true,contractVersion:"digital-employee-task-events.v1",task:{id:scope.taskId,status:"completed"},events,nextAfterSeq:2,latestSeq:2,minAvailableSeq:1,hasMore:false,terminal:true,resetRequired:false};
const resultPage={ok:true,contractVersion:"digital-employee-task-result.v1",employeeId:scope.employeeId,taskId:scope.taskId,result:{role:"assistant",text:"PRIVATE_REPORT_SENTINEL",createdAt:"2026-10-13T01:00:00Z"},toolPayload:"DO_NOT_CACHE_TOOL_PAYLOAD"};
let requests=0,active=true,auth=true,denied=false,listHeld=null;
let listPage={ok:true,contractVersion:"current-user-runtime-tasks.v1",queues:[],tasks:[]};
let cache=makeCache();
const service = createDesktopMyTasksService({displayCache:cache,centerScope:()=>({center:scope.center,centerInstanceId:scope.centerInstanceId,tenantScope:scope.tenantScope}),canReadCachedDetail:()=>auth,
  isExpectedActor:(actor,version)=>active && actor===scope.actorKey && version===1,
  desktopFetch:async url=>{requests++;const reject=denied;if(url==="/api/me/runtime-tasks" && listHeld)await listHeld;return new Response(JSON.stringify(reject?{}:url==="/api/me/runtime-tasks"?listPage:url.endsWith("/result")?resultPage:eventPage),{status:reject?403:200});}});
const request={employeeId:scope.employeeId,taskId:scope.taskId,expectedActorKey:scope.actorKey,expectedActorContextVersion:1};
try {
  const first=await service.detail(request);assert.equal(requests,2);assert.equal(first.result.text,"PRIVATE_REPORT_SENTINEL");
  const stored=await fs.readFile(file,"utf8");assert(!stored.includes("SENTINEL"));assert(!stored.includes(scope.actorKey));assert(!stored.includes("TOOL_PAYLOAD"));
  const second=await service.detail(request);assert.equal(requests,2,"reopen uses encrypted display without Center requests");assert.equal(second.displayCache.source,"local_encrypted_cache");
  const reopened=makeCache();assert.equal((await reopened.read(scope)).result.text,first.result.text,"restart retains encrypted result");
  for(const changed of [{actorKey:"actor-two"},{center:"https://other.test"},{tenantScope:"other"},{employeeId:"other"},{taskId:"other"}]) assert.equal(await cache.read({...scope,...changed}),null);
  assert.equal(await cache.read(scope,{revision:3}),null,"a changed canonical revision cannot use old cache");
  await service.detail({...request,force:true});assert.equal(requests,4,"explicit refresh reads Center");
  denied=true;await assert.rejects(()=>service.detail({...request,force:true}),/access_denied/);await new Promise(r=>setImmediate(r));assert.equal(await cache.read(scope),null,"access denial clears account cache");denied=false;
  const detail=await service.detail(request);now+=1001;assert.equal(await cache.read(scope),null,"TTL expires");
  await cache.write(scope,detail);assert(await cache.read(scope));
  let release;encryptionHeld=new Promise(r=>release=r);const late=cache.write(scope,detail);await new Promise(r=>setImmediate(r));const clear=cache.clearActor(scope);release();await late;await clear;encryptionHeld=null;
  assert.equal(await cache.read(scope),null,"logout fences in-flight encryption before persistence");
  await service.list(request);await service.detail(request);
  let endDecrypt;decryptionHeld=new Promise(r=>endDecrypt=r);const expiring=service.detail(request);await new Promise(r=>setImmediate(r));
  const beforeExpiry=requests;auth=false;endDecrypt();decryptionHeld=null;
  assert.equal((await expiring).displayCache,undefined);assert.equal(requests,beforeExpiry+2,"expiry during decrypt cannot return cache");auth=true;
  await service.detail(request);
  let endTtl;decryptionHeld=new Promise(r=>endTtl=r);const ttlExpired=service.detail(request);await new Promise(r=>setImmediate(r));
  const beforeTtl=requests;now+=1001;endTtl();decryptionHeld=null;
  assert.equal((await ttlExpired).displayCache,undefined);assert.equal(requests,beforeTtl+2,"cache TTL expiring during decrypt forces a fresh read");
  let endList;listHeld=new Promise(r=>endList=r);const staleList=service.list(request);const observedStale=assert.rejects(()=>staleList,/actor_changed/);await new Promise(r=>setImmediate(r));
  denied=true;await assert.rejects(()=>service.detail({...request,force:true}),/access_denied/);denied=false;endList();listHeld=null;await observedStale;
  const beforeStale=requests;assert.equal((await service.detail(request)).displayCache,undefined);assert.equal(requests,beforeStale+2,"old200 cannot unlock denial or repopulate cache");
  await service.list(request);await service.detail(request);assert.equal((await service.detail(request)).displayCache.source,"local_encrypted_cache","a new verified list recovers cache access");
  let finishOldList;listHeld=new Promise(r=>finishOldList=r);const oldList=service.list(request);const observedOld=assert.rejects(()=>oldList,/actor_changed/);await new Promise(r=>setImmediate(r));
  denied=true;await assert.rejects(()=>service.detail({...request,force:true}),/access_denied/);denied=false;
  listHeld=null;await service.list(request);await service.detail(request);
  finishOldList();await observedOld;
  assert.equal((await service.detail(request)).displayCache.source,"local_encrypted_cache","stale epoch rejection cannot clear a newer verified cache");
  const queueRevision="a".repeat(64),row={id:scope.taskId,contractVersion:"digital-employee-runtime-task.v2",employeeId:scope.employeeId,status:"completed",statusLabel:"已完成",revision:2,queue:{contractVersion:"current-user-runtime-task-queue.v1",lane:"employee",position:null,revision:queueRevision,reorderable:false}};
  listPage={ok:true,contractVersion:"current-user-runtime-tasks.v1",queues:[{contractVersion:"current-user-runtime-task-queue.v1",employee:{id:scope.employeeId,name:"Worker",version:"v1"},runningTaskIds:[],queuedTaskIds:[],revision:queueRevision,reorderable:false,reorderReason:"not_enough_tasks"}],tasks:[row]};
  await service.list(request);await service.detail(request);
  let finishDecrypt;decryptionHeld=new Promise(r=>finishDecrypt=r);const changing=service.detail(request);await new Promise(r=>setImmediate(r));
  listPage={...listPage,tasks:[{...row,revision:3}]};await service.list(request);const beforeChange=requests;finishDecrypt();decryptionHeld=null;
  assert.equal((await changing).displayCache,undefined);assert.equal(requests,beforeChange+2,"revision changed during decrypt forces fresh reads");
  active=false;await assert.rejects(()=>service.detail(request),/actor_changed/);
  console.log("Encrypted task display: real normalization, reopen/restart, owner/Center/tenant fencing, refresh/denial, TTL and logout race passed");
} finally {await fs.rm(root,{recursive:true,force:true});}
