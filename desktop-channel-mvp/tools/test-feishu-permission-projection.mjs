import assert from 'node:assert/strict';
import {projectFeishuPermissions} from '../electron/desktop-feishu-authorization.mjs';
import {FEISHU_PERMISSIONS} from '../shared/feishu-authorization-scopes.mjs';
const mail=FEISHU_PERMISSIONS.find(item=>item.id==='mail'),scopes=mail.scopes;
const auth=grants=>({value:{verified:true,identities:{user:{status:'ready',verified:true,tokenStatus:'valid',scope:grants.join(' ')}}}});
const app=grants=>({value:{userScopes:grants,count:grants.length}});
const view=(user,application)=>projectFeishuPermissions({auth:user,app:application,associated:true,now:1000});
const mailbox=v=>v.items.find(item=>item.id==='mail');
let value=mailbox(view(auth([scopes[0]]),app([scopes[0]])));
assert.equal(value.state,'partial');assert.equal(value.grantedCount,1);assert.equal(value.appEnabledCount,1);
assert.equal(value.scopeStates[0].userState,'granted');assert.equal(value.scopeStates[1].appState,'not_enabled');
value=mailbox(view(auth(scopes),{failed:true,value:{userScopes:[]}}));
assert.equal(value.state,'granted');assert.equal(value.appEnabledCount,0);assert.equal(value.missingAppCount,0);assert.equal(value.unknownCount,scopes.length);
assert.equal(view(auth(scopes),{failed:true,value:{userScopes:[]}}).phase,'unavailable');
value=mailbox(view({...auth(scopes),failed:true},app(scopes)));assert.equal(value.grantedCount,0);assert(value.scopeStates.every(s=>s.userState==='unknown'));
for(const application of [app([]),{value:{userScopes:null,count:0}}]){const result=view(auth([]),application);assert.equal(result.phase,'ready');assert.equal(mailbox(result).missingAppCount,scopes.length);}
for(const application of [{value:{userScopes:null}},{value:{userScopes:['bad scope']}},{value:{}},{failed:true,value:{userScopes:null,count:0}}]){const result=view(auth([]),application);assert.equal(result.phase,'unavailable');assert.equal(mailbox(result).missingAppCount,0);}
assert.equal(mailbox(view(auth(scopes),app(scopes))).state,'granted');
assert.equal(mailbox(projectFeishuPermissions({auth:auth(scopes),app:app(scopes),associated:false,now:1000})).state,'cli_granted');
assert.equal(mailbox(view({value:{identities:{user:{status:'missing',scope:scopes.join(' ')}}}},app(scopes))).grantedCount,0);
console.log('Per-scope permissions: partial grants, app/identity failures, successful empty scopes, malformed response and association distinction passed');

const {createDesktopFeishuAuthorization}=await import('../electron/desktop-feishu-authorization.mjs');
for(const failure of ['app','user']){
 const service=createDesktopFeishuAuthorization({actorContext:()=>({key:'fixture',version:1}),isExpectedActor:()=>true,connection:{status:async()=>({state:'authenticated'})},run:async args=>{
  if(args[0]==='profile')return{value:[{name:'fixture'}]};
  if(args[1]==='status'){if(failure==='user')throw new Error('synthetic-transport');return auth(scopes);}
  if(args[1]==='scopes'){if(failure==='app')throw new Error('synthetic-parse');return app(scopes);}
 }});
 const result=(await service.request({action:'inspect'})).permissions;
 assert.equal(result.phase,'unavailable');assert.equal(mailbox(result).grantedCount,failure==='app'?scopes.length:0);
 assert.equal(mailbox(result).state,failure==='app'?'granted':'unknown');
}
let actorVersion=1,releaseStatus;
const service=createDesktopFeishuAuthorization({actorContext:()=>({key:'fixture',version:actorVersion}),isExpectedActor:(key,version)=>version===actorVersion,
 connection:{status:async()=>new Promise(resolve=>releaseStatus=resolve)},run:async args=>args[0]==='profile'?{value:[{name:'fixture'}]}:args[1]==='status'?auth(scopes):app(scopes)});
const pending=service.request({action:'inspect'});
while(!releaseStatus)await new Promise(resolve=>setImmediate(resolve));
actorVersion=2;service.clear();releaseStatus({state:'authenticated'});await pending;
assert.equal((await service.request({action:'status'})).permissions.items.length,0,'old actor cannot publish late connection-status evidence');
console.log('Service single-side thrown failure and late connection-status actor fence passed');
