import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {deviceExecutionAdapterDigest} from '../shared/device-execution-operation-v1.mjs';
import {FEISHU_AUTHORIZATION_DESCRIPTOR as legacy} from '../shared/feishu-authorization-operation.mjs';
import {FEISHU_SCOPED_AUTHORIZATION_DESCRIPTOR as descriptor,normalizeScopedAuthorizationInput,feishuScopePlan} from '../shared/feishu-scoped-authorization.mjs';
import {createDesktopFeishuAuthorization} from '../electron/desktop-feishu-authorization.mjs';
import {createFeishuScopedAuthorizationAdapter} from '../electron/feishu-scoped-authorization-adapter.mjs';
import {feishuAuthorizationNavigation} from '../src/lib/feishuAuthorizationNavigation.js';

// Published authorization v1 contracts remain byte-stable when scoped authorization is added.
const publishedContractHashes = {
  'feishu-authorization-operation.mjs': 'be17d51955b4366f0e6123b5edf4e36b5eae4654e27b43d01e631f49aadafc7e',
  'feishu-authorization-scopes.mjs': 'a50594a8ab20f09940887899551deaf2cc37be20bc7817b8e559433873cd9834',
};
for (const [file, expected] of Object.entries(publishedContractHashes)) {
  assert.equal(createHash('sha256').update(readFileSync(new URL('../shared/' + file,import.meta.url))).digest('hex'), expected);
}
assert.notEqual(deviceExecutionAdapterDigest(legacy),deviceExecutionAdapterDigest(descriptor));
const read='minutes:minutes.basic:read', write='minutes:minutes.upload:write', keep='calendar:calendar:read';
let actor={key:'fixture',version:1},available=[],granted=[keep],calls=[],poll,failApp=false,now=1000,appId='cli_fixtureapp',connects=0,qrHold=null;
const service=createDesktopFeishuAuthorization({actorContext:()=>({...actor}),isExpectedActor:(k,v)=>actor.key===k&&actor.version===v,now:()=>now,
 connection:{check:async()=>{},connect:async()=>{connects++;},status:async()=>({state:'authenticated'})},qr:async()=>{if(qrHold)await new Promise(resolve=>qrHold=resolve);return '';},
 run:async(args,options={})=>{
  calls.push(args);
  if(args[0]==='profile')return {value:[{name:'fixture',appId}]};
  if(args[1]==='status')return {value:{appId,verified:true,identities:{user:{status:'ready',openId:'private-user',verified:true,tokenStatus:'valid',scope:granted.join(' ')}}}};
  if(args[1]==='scopes')return failApp?{failed:true,value:{}}:{value:{userScopes:available,tenantScopes:[read,write]}};
  if(args[1]==='check'){const wanted=args[args.indexOf('--scope')+1].split(' ');return {value:{ok:wanted.every(s=>granted.includes(s)),granted,missing:wanted.filter(s=>!granted.includes(s))}};}
  if(args.includes('--no-wait'))return {value:{verification_url:'https://accounts.feishu.cn/fixture?user_code=private-code',device_code:'private-device',expires_in:60}};
  return new Promise(resolve=>{poll=resolve;options.signal.addEventListener('abort',()=>resolve({failed:true,value:{}}),{once:true});});
 }});
const adapter=createFeishuScopedAuthorizationAdapter({authorization:service});
const input={action:'request',scopes:[read]};
assert.throws(()=>descriptor.normalizeResult({ok:true,status:'completed',code:'',data:{phase:'ready',requiresUserAction:true}}));
assert.throws(()=>descriptor.normalizeResult({ok:false,status:'blocked',code:'connection_authorization_unavailable',data:{phase:'ready',requiresUserAction:false}}));
let result=await adapter.execute(input);descriptor.normalizeResult(result);
assert.equal(result.data.phase,'application_required');
let state=await service.request({action:'status'});
assert.deepEqual(new URL(state.verificationUrl).searchParams.get('scopes').split(','),[read],'request exactly missing interface, not minutes group or tenant scopes');
assert.deepEqual(state.requestedScopes,[read]);assert(!calls.some(a=>a[1]==='login'));
available=[read,write];state=await service.request({action:'inspect'});
assert.equal(state.phase,'application_ready','unrelated minutes scopes do not delay exact readiness');
result=await adapter.execute(input);assert.equal(result.data.phase,'user_consent_required');
const login=calls.find(a=>a.includes('--no-wait'));
assert.deepEqual(new Set(login[login.indexOf('--scope')+1].split(' ')),new Set([keep,read]));assert(!login.includes(write));
state=await service.request({action:'status'});assert.equal(state.retainedScopeCount,1);
granted=[keep,read];poll({value:{event:'authorization_complete',missing:[]}});await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));
assert.equal((await service.request({action:'status'})).phase,'complete','whole business group is not the completion gate');
calls=[];result=await adapter.execute(input);assert.equal(result.data.phase,'ready');assert(!calls.some(a=>a[1]==='login'),'reuse fresh verified grants');
await service.request({action:'cancel'});granted=[keep];failApp=true;calls=[];
result=await adapter.execute(input);assert.equal(result.ok,false);assert.equal(result.data.phase,'unavailable');assert(!calls.some(a=>a[1]==='login'));
failApp=false;
for(const value of [{...input,permissions:['minutes']},{...input,permissionType:'application'},{...input,url:'https://evil.test'},{...input,scopes:['minutes']},{...input,scopes:[read,read]},{...input,scopes:[]},{...input,scopes:['unknown:scope']}])assert.throws(()=>normalizeScopedAuthorizationInput(value));
assert.equal((await service.request({action:'request_scopes',scopes:[read],permissions:['minutes']})).ok,false);
const aborted=new AbortController();aborted.abort();assert.equal((await adapter.execute(input,{signal:aborted.signal})).ok,false);
await adapter.execute(input);state=await service.request({action:'status'});actor={key:'new',version:2};service.clear();
assert.equal((await service.request({action:'status'})).verificationUrl,'');poll?.({value:{event:'authorization_complete',missing:[]}});await new Promise(r=>setImmediate(r));assert.equal((await service.request({action:'status'})).phase,'idle');
// App switch after OAuth completion cannot attach another app or report success.
const beforeConnects=connects;await adapter.execute(input);appId='cli_otherapp';
poll({value:{event:'authorization_complete',missing:[]}});await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));
assert.equal((await service.request({action:'status'})).phase,'application_changed');assert.equal(connects,beforeConnects);
assert.equal((await service.request({action:'status'})).verificationUrl,'');
await service.request({action:'cancel'});await adapter.execute(input);appId='cli_thirdapp';
await service.request({action:'inspect'});assert.equal((await service.request({action:'status'})).phase,'idle','focus/app recheck removes stale QR');
// Mid-preparation abort cannot cancel a replacement actor's entry.
await service.request({action:'cancel'});available=[];qrHold=true;
const midAbort=new AbortController();const stale=adapter.execute(input,{signal:midAbort.signal});
while(typeof qrHold!=='function')await new Promise(r=>setImmediate(r));
const releaseQr=qrHold;qrHold=null;midAbort.abort();actor={key:'replacement',version:3};service.clear();
const replacement=await service.request({action:'request_scopes',scopes:[read]});assert.equal(replacement.phase,'application_waiting');
releaseQr();assert.equal((await stale).ok,false);assert.equal((await service.request({action:'status'})).entryId,replacement.entryId);

assert.deepEqual(feishuAuthorizationNavigation({actorContextVersion:2,scopes:[read]},2),{actorContextVersion:2,scopes:[read]});
assert.equal(feishuAuthorizationNavigation({actorContextVersion:1,scopes:[read]},2),null);
assert.equal(feishuAuthorizationNavigation({actorContextVersion:2,scopes:[read],url:'PRIVATE'},2),null);
const unavailable=feishuScopePlan({items:[{scopeStates:[{scope:read,appState:'enabled',userState:'unknown'}]}]},[read]);assert.equal(unavailable.nextAction,'inspect');
for(const privateValue of ['https:','private-user','private-code','private-device','qrImage','verificationUrl'])assert(!JSON.stringify(result).includes(privateValue));
await service.request({action:'cancel'});
console.log('Exact scopes: application/user split, no group/tenant expansion, retained grants, exact completion/reuse, unknown/mid-abort/actor/App-switch/privacy/input fences passed');
