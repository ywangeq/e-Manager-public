import assert from 'node:assert/strict';
import {createDesktopFeishuCliConnection} from '../electron/desktop-feishu-cli-connection.mjs';
import {createDesktopSubsystemConnections} from '../electron/desktop-subsystem-connections.mjs';
import {subsystemConnectionPresentation} from '../src/lib/subsystemConnectionPresentation.js';
import {createManagedCliExecutionAdapter} from '../electron/managed-cli-execution-adapter.mjs';
import {CLI_CATALOG_DIGEST,cliArgvDigest} from '../shared/cli-execution-contract.mjs';

let clock=Date.parse('2026-10-20T03:00:00Z');
let actor={key:'fixture-a',version:1,identitySource:'fortress-sso-v3',feishuUnionId:'fixture-union-a'};
let auth,info,metadataFailure=false,centerFailure=false,gate=null;
let centerReads=0,remoteCliReads=0,localReads=0,business=0,revocations=0;
const intents=new Set();
const intentStore={has:key=>intents.has(key),set:(key,value)=>value?intents.add(key):intents.delete(key)};
const validAuth=(id='a')=>({appId:'cli_fixture',verified:true,identities:{user:{openId:`fixture-open-${id}`,status:'ready',tokenStatus:'valid',verified:true,expiresAt:new Date(clock+60_000).toISOString()}}});
function login(id='a') { auth=validAuth(id);info={ok:true,identity:'user',data:{open_id:`fixture-open-${id}`,union_id:`fixture-union-${id}`}}; }
login();
const expected=(key,version)=>actor?.key===key && actor?.version===version;
const make=()=>createDesktopFeishuCliConnection({persistentAssociation:true,actorContext:()=>actor,intentStore,now:()=>clock,isExpectedActor:expected,
  onCredentialChange:()=>revocations++,
  readActor:async()=>{centerReads++;if(centerFailure)throw Error('private-network');return actor&&{...actor};},
  run:async args=>{
    if(args[0]==='auth' && !args.includes('--verify')) {localReads++;if(metadataFailure)throw Object.assign(Error('private-network'),{code:'cli_query_failed'});return structuredClone(auth);}
    remoteCliReads++;
    if(gate){const pending=gate;gate=null;await pending;}
    return args[0]==='auth'?structuredClone(auth):structuredClone(info);
  }});
let connection=make();
await connection.check();assert.equal(centerReads,0,'no silent first association');
await connection.connect();assert.equal((await connection.status()).state,'authenticated');
assert.equal(connection.recheckIntervalMs,undefined,'Group has no50s full-verification timer');
const originalTime=(await connection.status()).verifiedAt;
const initialReads=[centerReads,remoteCliReads];
for(let index=0;index<5;index++) {
 clock+=24*60*60*1000;
 assert.equal((await connection.status()).state,'authenticated','elapsed time/access expiry never expires association');
 await connection.check();
 assert.equal(await connection.executeAssociatedOperation(async()=>++business),index+1);
}
assert.deepEqual([centerReads,remoteCliReads],initialReads,'ordinary checks and operations make no Center/user_info/--verify calls');
assert.equal((await connection.status()).verifiedAt,originalTime);
assert(localReads>0,'current local CLI metadata still fences account changes');
// The official business CLI refreshes its own credentials, without another identity handshake.
auth.identities.user.status='needs_refresh';auth.identities.user.tokenStatus='needs_refresh';
await connection.executeAssociatedOperation(async()=>{auth=validAuth();return 'renewed';});
assert.equal((await connection.status()).state,'authenticated');assert.deepEqual([centerReads,remoteCliReads],initialReads);
// Permission denial is operation-local, whereas explicit login revocation invalidates proof.
connection.observeCliResult({failed:true,value:{ok:false,error:{type:'authorization',code:'missing_scopes'}}},connection.associationGeneration());
assert.equal((await connection.status()).state,'authenticated');
connection.observeCliResult({failed:true,value:{ok:false,error:{type:'authentication',code:'refresh_token_revoked'}}},connection.associationGeneration());
assert.equal((await connection.status()).state,'expired');
let dispatched=false;await assert.rejects(connection.executeAssociatedOperation(async()=>{dispatched=true;}),error=>error.code==='cli_authorization_required');assert.equal(dispatched,false);
assert.deepEqual([centerReads,remoteCliReads],initialReads,'known revocation never causes repeated full checks on ordinary operations');
login();await connection.connect();assert.equal((await connection.status()).state,'authenticated');
const restoredReads=[centerReads,remoteCliReads];
// A transient transport failure keeps the same association generation and history.
const generation=connection.associationGeneration(),authenticatedAt=(await connection.status()).authenticatedAt;
await assert.rejects(connection.executeAssociatedOperation(async()=>{throw Object.assign(Error('PRIVATE_NETWORK'),{code:'cli_query_failed'});}));
let state=await connection.status();assert.equal(state.state,'unavailable');assert.equal(state.authenticatedAt,authenticatedAt);assert.equal(connection.associationGeneration(),generation);
const view=subsystemConnectionPresentation({...state,associationOnly:true,actions:['check','disconnect']});assert.equal(view.label,'已关联 · 连接异常');assert.equal(view.action,'check');assert(view.message.includes('无需重复扫码'));
assert(!JSON.stringify(state).includes('PRIVATE_'));
centerFailure=true;await connection.check();assert.equal((await connection.status()).state,'authenticated','recovery uses retained binding and local metadata, not Center identity');
assert.deepEqual([centerReads,remoteCliReads],restoredReads);centerFailure=false;
metadataFailure=true;await connection.check();assert.equal((await connection.status()).state,'unavailable');assert.equal(connection.associationGeneration(),generation);
metadataFailure=false;await connection.check();assert.equal((await connection.status()).state,'authenticated');
// Navigation and normal5min checks do not introduce a hidden full verification loop.
const service=createDesktopSubsystemConnections({actorContext:()=>actor,isExpectedActor:expected,adapters:new Map([['lark-cli-openapi',connection]]),personalConnectionIds:['lark-cli-openapi']});
service.configure([]);await service.checkAll();service.configure([]);await service.checkAll();service.clear();
assert.deepEqual([centerReads,remoteCliReads],restoredReads);
// Official local login drift triggers one full match, then cannot use the old proof.
login('b');await connection.check();assert.equal((await connection.status()).state,'account_blocked');assert(connection.associationGeneration()>generation);
actor={...actor,key:'fixture-b',version:2,feishuUnionId:'fixture-union-b'};connection.clear();await connection.connect();assert.equal((await connection.status()).state,'authenticated');
// Same-user enterprise logout/relogin retains preference but requires a fresh association proof.
connection.clear();actor={...actor,version:3};const beforeRelogin=centerReads;
await connection.check();assert.equal((await connection.status()).state,'authenticated');assert(centerReads>beforeRelogin);
// Cancel and disconnect fence late results, including a full verification from a retired login.
const aborted=new AbortController();aborted.abort();dispatched=false;
await assert.rejects(connection.executeAssociatedOperation(async()=>{dispatched=true;},{signal:aborted.signal}),error=>error.code==='cli_canceled');assert.equal(dispatched,false);
let release;gate=new Promise(resolve=>release=resolve);const pending=connection.connect();await new Promise(resolve=>setImmediate(resolve));
await connection.disconnect();release();await pending;assert.equal((await connection.status()).state,'disconnected');assert(!intents.has(actor.key));
const readsAfterDisconnect=centerReads;await connection.check();assert.equal(centerReads,readsAfterDisconnect);
// An overlapping verification from another actor cannot overwrite the new account.
login('b');let releaseOld;gate=new Promise(resolve=>releaseOld=resolve);const old=connection.connect();await new Promise(resolve=>setImmediate(resolve));
actor={key:'fixture-a',version:4,identitySource:'fortress-sso-v3',feishuUnionId:'fixture-union-a'};connection.clear();login();await connection.connect();releaseOld();await old;
assert.equal((await connection.status()).state,'authenticated');assert.equal(connection.verifiedCacheBinding().openId,'fixture-open-a');
let releaseBusiness,started;const beginning=new Promise(resolve=>started=resolve);
const running=connection.executeAssociatedOperation(async()=>{started();await new Promise(resolve=>releaseBusiness=resolve);return 'PRIVATE_RESULT';});
await beginning;actor={...actor,version:5};connection.clear();releaseBusiness();await assert.rejects(running,/cli_actor_changed/);
// Structured revoked-login failures propagate through the same business adapter.
login();await connection.connect();const argv=['calendar','+list'];
const adapter=createManagedCliExecutionAdapter({connection,cli:{execute:async()=>({failed:true,value:{ok:false,error:{type:'authentication',code:'refresh_token_revoked'}}})}});
const result=await adapter.execute({executableId:'lark-cli',catalogDigest:CLI_CATALOG_DIGEST,mode:'execute',argv,operation:{domain:'calendar',path:'calendar/+list',risk:'read',argvDigest:cliArgvDigest(argv)}},{});
assert.equal(result.code,'cli_authorization_required');assert.equal((await connection.status()).state,'expired');
assert(revocations>0);
console.log('Group3 persistent association: continued use/refresh/relogin/account drift/disconnect/revocation/network recovery/version and cancel fences passed');

// The authorization page reuses the connection proof and current local CLI scopes.
const {createDesktopFeishuAuthorization}=await import('../electron/desktop-feishu-authorization.mjs');
const {FEISHU_PERMISSIONS}=await import('../shared/feishu-authorization-scopes.mjs');
login();await connection.connect();const inspectionCalls=[];
const permissions=FEISHU_PERMISSIONS.flatMap(item=>item.scopes);
const authorization=createDesktopFeishuAuthorization({reuseAssociation:true,actorContext:()=>actor,isExpectedActor:expected,connection,
  now:()=>clock,run:async args=>{
    inspectionCalls.push(args);
    if(args[0]==='profile')return {value:[{name:'synthetic'}]};
    if(args[1]==='scopes')return {value:{userScopes:permissions}};
    return {value:{appId:'cli_fixture',identities:{user:{...auth.identities.user,verified:false,scope:permissions.join(' ')}}}};
  }});
const readBudget=[centerReads,remoteCliReads];
for(let i=0;i<3;i++) {
 const snapshot=await authorization.request({action:'inspect'});
 assert(snapshot.permissions.items.every(item=>item.state==='granted'));
}
assert(inspectionCalls.every(args=>!args.includes('--verify')&&!args.includes('user_info')));
assert.deepEqual([centerReads,remoteCliReads],readBudget,'normal authorization inspection never repeats full identity verification');
authorization.clear();
console.log('Group authorization page reuses the same association and official local scope metadata without online identity probes');

const retiredGeneration=connection.associationGeneration();
await connection.connect();
connection.observeCliResult({failed:true,value:{ok:false,error:{type:'authentication',code:'refresh_token_revoked'}}},retiredGeneration);
assert.equal((await connection.status()).state,'authenticated','late authentication failure cannot revoke a newer association');
let observedGeneration;
const generationAdapter=createManagedCliExecutionAdapter({connection:{associationGeneration:()=>31,executeAssociatedOperation:async operation=>operation(),observeCliResult:(_,version)=>observedGeneration=version},cli:{execute:async()=>({value:{ok:true}})}});
await generationAdapter.execute({executableId:'lark-cli',catalogDigest:CLI_CATALOG_DIGEST,mode:'execute',argv,operation:{domain:'calendar',path:'calendar/+list',risk:'read',argvDigest:cliArgvDigest(argv)}},{});
assert.equal(observedGeneration,31,'business result observation is bound to the captured association');
