import assert from 'node:assert/strict';
import {createDesktopFeishuAuthorization, feishuApplicationPermissionUrl} from '../electron/desktop-feishu-authorization.mjs';
import {createFeishuAuthorizationAdapter} from '../electron/feishu-authorization-adapter.mjs';
import {FEISHU_PERMISSIONS} from '../shared/feishu-authorization-scopes.mjs';
import {FEISHU_AUTHORIZATION_DESCRIPTOR as descriptor} from '../shared/feishu-authorization-operation.mjs';
import {effectiveCliArgv} from '../shared/cli-execution-contract.mjs';

let actor = {key:'fixture-a',version:1}, now=1000, appId='cli_fixtureapp', available=[], granted=[], failApp=false, qrFails=false;
let calls=[], releaseQr, userPoll;
const scopes=FEISHU_PERMISSIONS.find(item=>item.id==='mail').scopes;
const service=createDesktopFeishuAuthorization({actorContext:()=>({...actor}),isExpectedActor:(key,version)=>key===actor.key&&version===actor.version,now:()=>now,
 connection:{status:async()=>({state:'authenticated'}),connect:async()=>{},check:async()=>{}},
 qr:async()=>{if(releaseQr)await new Promise(resolve=>releaseQr=resolve);if(qrFails)throw Error('private-qr-error');return 'data:image/png;base64,fixture';},
 openExternal:async url=>calls.push(['open',url]),
 run:async(args,options={})=>{
   calls.push(args);
   if(args[0]==='profile')return {value:[{name:'fixture',appId}]};
   if(args[1]==='scopes'){if(failApp)throw Error('private-app-error');return {value:{userScopes:available}};}
   if(args[1]==='status')return {value:{appId,verified:true,identities:{user:{openId:'private-open-id',status:'ready',verified:true,tokenStatus:'valid',scope:granted.join(' ')}}}};
   if(args[1]==='check')return {value:{ok:true,granted:scopes,missing:[]}};
   if(args.includes('--no-wait'))return {value:{verification_url:'https://accounts.feishu.cn/fixture?user_code=private-state',device_code:'private-device-code',expires_in:60}};
   return await new Promise(resolve=>{userPoll=resolve;options.signal.addEventListener('abort',()=>resolve({failed:true,value:{}}),{once:true});});
 }});
const request={action:'application',permissions:['mail']};
let state=await service.request(request);
assert.equal(state.phase,'application_waiting');assert.equal(state.permissionType,'application');
const url=new URL(state.verificationUrl);
assert.equal(url.pathname,'/page/scope-apply');assert.equal(url.searchParams.get('clientID'),appId);
assert.deepEqual(new Set(url.searchParams.get('scopes').split(',')),new Set(scopes));
assert(!calls.some(args=>args[1]==='login'),'application opening never initiates user OAuth');
assert(!JSON.stringify(state).includes('private-open-id'));
await service.request({action:'open'});assert.equal(calls.at(-1)[1],state.verificationUrl);
available=[scopes[0]];state=await service.request({action:'inspect'});assert.equal(state.phase,'application_waiting');
assert.equal(state.permissions.items.find(item=>item.id==='mail').grantedCount,0,'app opening never grants user scope');
available=[...scopes];state=await service.request({action:'inspect'});assert.equal(state.phase,'application_ready');assert.equal(state.verificationUrl,'');assert.equal(state.qrImage,'');
assert.equal(state.permissions.items.find(item=>item.id==='mail').state,'needs_authorization');
state=await service.request({action:'begin',permissions:['mail']});assert.equal(state.phase,'waiting');assert.equal(state.permissionType,'user');
granted=[...scopes];userPoll({value:{event:'authorization_complete',missing:[]}});await new Promise(resolve=>setImmediate(resolve));
state=await service.request({action:'status'});assert.equal(state.phase,'complete');assert.equal(state.verificationUrl,'');
await service.request({action:'cancel'});available=[];qrFails=true;
state=await service.request(request);assert.equal(state.phase,'application_waiting');assert.equal(state.qrImage,'');assert(state.verificationUrl);
failApp=true;state=await service.request({action:'inspect'});assert.equal(state.permissions.phase,'unavailable');assert.notEqual(state.phase,'application_ready');failApp=false;
await service.request({action:'cancel'});state=await service.request(request);now+=300001;state=await service.request({action:'status'});assert.equal(state.phase,'application_expired');assert.equal(state.verificationUrl,'');
await service.request({action:'cancel'});state=await service.request(request);appId='cli_otherapp';state=await service.request({action:'inspect'});assert.equal(state.phase,'idle','app switch invalidates prepared entry');
state=await service.request(request);actor={key:'fixture-b',version:2};assert.equal((await service.request({action:'status'})).verificationUrl,'','actor fence clears entry');
assert.equal(feishuApplicationPermissionUrl('cli_bad&injected=1',scopes),'');assert.equal(feishuApplicationPermissionUrl(appId,['mail:read&other=1']),'');
const adapter=createFeishuAuthorizationAdapter({authorization:service});
const input={action:'request',permissionType:'application',permissions:['mail']};
const result=await adapter.execute(input,{});descriptor.normalizeResult(result);assert.equal(result.data.phase,'entry_prepared');
for(const privateText of ['https:','private-state','private-device-code','cli_otherapp','qrImage','verificationUrl'])assert(!JSON.stringify(result).includes(privateText));
assert.throws(()=>descriptor.normalizeInput({...input,url:'https://evil.test'}));assert.throws(()=>descriptor.normalizeInput({...input,permissions:['raw-scope']}));
assert.throws(()=>descriptor.normalizeResult({...result,data:{...result.data,url:'https://evil.test'}}));
assert.throws(()=>effectiveCliArgv(['auth','login']),'auth commands remain excluded from business CLI');
await service.request({action:'cancel'});
// A late canceled Device action cannot cancel a new actor's authorization.
const controller = new AbortController();releaseQr = true;qrFails = false;
const stale = adapter.execute(input, {signal:controller.signal});
while(typeof releaseQr !== 'function') await new Promise(resolve=>setImmediate(resolve));
const finishOldQr=releaseQr;releaseQr=null;
controller.abort();actor={key:'fixture-c',version:3};service.clear();
const newEntry=await service.request(request);assert.equal(newEntry.phase,'application_waiting');
finishOldQr();assert.equal((await stale).ok,false);
assert.equal((await service.request({action:'status'})).phase,'application_waiting','stale abort does not cancel new session');
await service.request({action:'cancel',entryId:state.entryId});assert.equal((await service.request({action:'status'})).entryId,newEntry.entryId,'old panel cleanup cannot cancel a new entry');
await service.request({action:'cancel'});
console.log('Feishu application/user split, verified refresh, QR fallback, expiry/actor/app fences, safe Device result and input injection passed');
