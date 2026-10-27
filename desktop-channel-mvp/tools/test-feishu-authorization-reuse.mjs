import assert from 'node:assert/strict';
import {createDesktopFeishuAuthorization} from '../electron/desktop-feishu-authorization.mjs';
import {FEISHU_PERMISSIONS,FEISHU_BATCH_EXCLUDED_SCOPES} from '../shared/feishu-authorization-scopes.mjs';
const required=FEISHU_PERMISSIONS.find(item=>item.id==='calendar').scopes.filter(scope=>!FEISHU_BATCH_EXCLUDED_SCOPES.includes(scope));
let granted=[...required,'bitable:app'],available=[...required],associated=true,unknown=false,authVerified=true,loginCalls=0,poll;
const service=createDesktopFeishuAuthorization({actorContext:()=>({key:'fixture-a',version:1}),isExpectedActor:()=>true,
 connection:{check:async()=>{},status:async()=>({state:associated?'authenticated':'disconnected'})},
 qr:async()=>'',
 run:async(args,{signal}={})=>{
 if(args[0]==='profile')return {value:[{name:'fixture'}]};
 if(args[1]==='status')return {value:{appId:'cli_fixtureapp',verified:authVerified,identities:{user:{verified:authVerified,status:'ready',tokenStatus:'valid',openId:'fixture-open',scope:granted.join(' ')}}}};
 if(args[1]==='scopes'){if(unknown)throw Error('PRIVATE_NETWORK');return {value:{userScopes:available}};}
 if(args.includes('--no-wait')){loginCalls++;return {value:{verification_url:'https://accounts.feishu.cn/fixture',device_code:'PRIVATE_DEVICE_CODE',expires_in:60}};}
 return new Promise(resolve=>{poll=resolve;signal.addEventListener('abort',()=>resolve({failed:true,value:{}}),{once:true});});
 }});
const begin=()=>service.request({action:'begin',permissions:['calendar']});
assert.equal((await begin()).phase,'already_authorized');assert.equal(loginCalls,0,'manual button reuses fully verified scopes');
assert.equal((await begin()).phase,'already_authorized');assert.equal(loginCalls,0,'repeated click never requests login');
available=required.slice(1);assert.equal((await begin()).phase,'needs_app_permission');assert.equal(loginCalls,0,'application gaps are not another user login');
available=[...required];granted=granted.filter(scope=>scope!==required[0]);
const state=await begin();assert.equal(state.phase,'waiting');assert.equal(loginCalls,1);assert.equal(state.retainedScopeCount,granted.length);
await service.request({action:'cancel'});
unknown=true;assert.equal((await begin()).phase,'app_permissions_unavailable');assert.equal(loginCalls,1);unknown=false;
authVerified=false;assert.equal((await begin()).phase,'existing_login_unverified');assert.equal(loginCalls,1);authVerified=true;
associated=false;assert.equal((await begin()).phase,'existing_login_unverified');assert.equal(loginCalls,1);
service.clear();
console.log('Manual Feishu QR: already-authorized no login, app gaps separate, missing user scope keeps old grants, unknown/app/account proof fails closed passed');
