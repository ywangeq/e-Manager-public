import { classifyCenterSessionIdentity } from "../electron/center-session-identity.mjs";
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../electron/main.mjs',import.meta.url),'utf8');
function extract(name){
  const start=source.indexOf(`function ${name}(`);
  assert.ok(start>=0);
  const end=Math.min(...['\nfunction ','\nasync function '].map(x=>source.indexOf(x,start+1)).filter(x=>x>=0));
  return `${source.slice(start-6,start)==='async '?'async ':''}${source.slice(start,end)}`;
}
const status=source.slice(source.indexOf('  ipcMain.handle("desktop:get-system-status"'),source.indexOf('  ipcMain.handle("desktop:revalidate-session"'));
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
function abortable(promise,signal){return new Promise((resolve,reject)=>{
  signal.addEventListener('abort',()=>reject(new Error('request canceled')),{once:true});
  promise.then(value=>{if(!signal.aborted)resolve(value);});
});}
for(const group of [false,true]) for(const failure of (group ? [null,'cookie'] : [null,'cookie','cli'])){
  const cli=deferred(),cookie=deferred(),oldStatus=deferred(),oldRevalidate=deferred();
  const calls={cleanup:0,prepared:0,aborted:0,history:[],disposed:[],remote:0,cacheActors:[]};
  const diagnostics=[];
  const scope=vm.createContext({ GROUP_STUDIO:group,classifyCenterSessionIdentity,recordDeviceReadDiagnostic(event){diagnostics.push(event);},
    activeActorKey:'actor-a',activeActorContextVersion:1,desktopLogoutPromise:null,desktopLogoutInProgress:false,
    sessionRevalidationPromise:null,desktopIdentityRequests:new Map(),desktopLogoutCliCleanup:null,quitting:true,serverUrl:'https://center.example',
    conversationHistoryBootstrap:{},activeActorProjection:{},retiredDataflowSessionCleanup:null,
    cleanMessage:x=>String(x||''),cleanStringList:x=>x||[],Date,AbortController,
    setTimeout:fn=>{if(failure==='cookie')queueMicrotask(fn);return {unref(){}};},clearTimeout(){},
    managedLarkCli:{prepareCurrentUserLogout:()=>{calls.prepared++;return ()=>{calls.cleanup++;return calls.cleanup===1?cli.promise:Promise.resolve({failed:false,value:{ok:true,loggedOut:false,reason:'not_logged_in'}});};},clear(){},setAuthorizationBusy(){}},
    feishuAuthorization:{clear(){}},feishuCliConnection:{clear(){}},subsystemConnections:{clear(){}},
    localCalendarService:null,localPersonalAutomationDispatcher:null,feishuCalendarProjection:{setContext(){}},desktopDeviceTools:null,
    desktopPresenceClient:null,desktopTaskFollowService:{abortAll(){calls.aborted++;}},
    abortDesktopAssistantRequests(){calls.aborted++;},desktopSandboxMainDispatch:{cancelAndClear(){}},
    desktopArtifactDeliveryService:{cleanup:()=>new Promise(()=>{})},taskDisplayCenterScope:()=>({}),taskDisplayCache:{clearActor:scope=>{calls.cacheActors.push(scope.actorKey);return new Promise(()=>{});}},confirmationOutbox:null,
    clearDesktopMaterialState(){},clearConversationHistoryActor:key=>{calls.history.push(key);return new Promise(()=>{});},
    disposeDataflowCredentialRuntime:options=>calls.disposed.push(options.clearPartition),
    stopReleaseUpdateRuntime(){},ensureReleaseUpdateService(){},restartReleaseUpdateSignalClient:async()=>{},
    ensureLocalCalendar:async()=>{},recoverPendingConfirmations(){},releaseUpdateState:{signal:{status:'ready'}},
    desktopSandboxDeviceSession:{rotate(){}},desktopEmployeeToolIds:new Map(),desktopEmployeeMaterialContracts:new Map(),
    loginWindow:{close(){}},notifyDesktopSystemStatusChanged(){},
    session:{defaultSession:{cookies:{remove:()=>failure==='cookie'?Promise.reject(new Error('cookie cleanup failed')):cookie.promise}}},
    desktopFetch:(path,options)=>{
      if(path==='/api/me')return abortable(oldStatus.promise,options.signal);
      if(path==='/api/auth/session/revalidate')return abortable(oldRevalidate.promise,options.signal);
      assert.equal(path,'/api/auth/logout');calls.remote++;
      assert.ok(options.signal,'remote revocation has an actual cancellation signal');
      return failure==='cookie'?new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true})):Promise.resolve({ok:true});
    },ipcMain:{handle:(_,handler)=>{calls.status=handler;}},assertMainSender(){}
  });
  vm.runInContext([extract('setActiveActorKey'),extract('logoutDesktopSession'),extract('fetchDesktopIdentity'),extract('revalidateDesktopSession'),status].join('\n'),scope);
  const previousStatus=calls.status({}),previousRevalidate=scope.revalidateDesktopSession('periodic');
  const logout=scope.logoutDesktopSession();
  assert.equal(scope.activeActorKey,'','execution identity revokes before blocked CLI/history/artifact cleanup');
  assert.deepEqual(calls.cacheActors,['actor-a'],'cache cleanup uses the captured old actor and cannot delay logout');
  assert.equal(scope.activeActorContextVersion,2);
  assert.ok(calls.aborted>=2);
  assert.deepEqual(calls.history,['actor-a']);
  assert.deepEqual(calls.disposed,[true],'old DataFlow partition is retired by its existing owner');
  assert.equal(scope.logoutDesktopSession(),logout,'duplicate logout shares one cleanup');
  scope.setActiveActorKey('actor-b');assert.equal(scope.activeActorKey,'','new identity waits for old token/cookie cleanup');
  assert.equal((await calls.status({})).authenticated,false);
  cli.resolve({failed:failure==='cli',value:{ok:true,loggedOut:true}});await new Promise(r=>setImmediate(r));
  if(failure!=='cookie'){assert.equal(scope.desktopLogoutInProgress,true,'cookie removal still fences login');cookie.resolve();}
  const result=await logout;assert.equal(result.ok,!failure);
  if (group) assert.equal(diagnostics.length,0,'Group enterprise exit never reports CLI credential logout');
  else { assert.equal(diagnostics[0].code,'enterprise_logout_started');
    assert.equal(diagnostics.at(-1).code,failure==='cli'?'enterprise_logout_failed':'enterprise_logout_completed'); }
  assert(!JSON.stringify(diagnostics).includes('actor-a'));
  assert.equal(calls.cleanup,group?0:1);assert.equal(calls.prepared,group?0:1);assert.equal(calls.remote,1);
  if(!failure)scope.setActiveActorKey('actor-b');
  else assert.equal(scope.desktopLogoutInProgress,true,'failed remote and cookie cleanup remains fail closed and retryable');
  const response={ok:true,status:200,headers:{get:()=> 'application/json'},json:async()=>({ok:true,session:{employeeId:'actor-a'}})};
  oldStatus.resolve(response);oldRevalidate.resolve(response);
  assert.equal((await previousStatus).authenticated,false);
  assert.equal((await previousRevalidate).ok,false);
  assert.equal(scope.activeActorKey,failure?'':'actor-b','late pre-logout identity cannot resurrect or replace current identity');
  if(failure==='cli'){
    assert.equal(result.error,'desktop_cli_logout_cleanup_failed');
    assert.equal((await scope.logoutDesktopSession()).ok,true,'retry finishes the retained old-namespace cleanup with no current actor');
    assert.equal(calls.prepared,1,'retry does not recapture a different identity');
    assert.equal(calls.cleanup,2);
    assert.equal(scope.desktopLogoutInProgress,false);
    assert.equal(scope.desktopLogoutCliCleanup,null);
    scope.setActiveActorKey('actor-b');assert.equal(scope.activeActorKey,'actor-b');
  }
}
console.log('Group logout preserves credentials while revoking runtime identity;2.x captured cleanup/retry and both duplicate/late-response/cookie failure fences passed.');

// Renderer copy is driven by main's actual packaged-product flag, not its URL.
const environment=source.slice(source.indexOf('  ipcMain.handle("desktop:get-environment"'),source.indexOf('  ipcMain.handle("desktop:get-update-state"'));
for (const group of [false,true]) {
  let read;
  vm.runInNewContext(environment,{GROUP_STUDIO:group,ipcMain:{handle:(_id,fn)=>read=fn},assertMainSender(){},expanded:true,
    process:{platform:'fixture'},app:{getVersion:()=> 'fixture'},products:{displayVersion:()=> 'fixture'},PACKAGED_PRODUCT:{},
    releaseUpdateChannel:'beta',serverUrl:'https://fixture.test',serverUrlSource:'managed'});
  assert.equal(read({}).preserveFeishuOnLogout,group);
}
const cockpit=fs.readFileSync(new URL('../src/components/PersonalCockpit.jsx',import.meta.url),'utf8');
const app=fs.readFileSync(new URL('../src/App.jsx',import.meta.url),'utf8');
assert(cockpit.includes('preserveFeishuOnLogout = false'));
assert(app.includes('preserveFeishuOnLogout={environment.preserveFeishuOnLogout === true}'));
assert(source.includes('GROUP_STUDIO ? "退出企业登录（保留飞书授权）" : "退出企业登录（同步注销飞书）"'));
console.log('Packaged-product logout copy: Group preserve versus ordinary revoke flag and renderer wiring passed');
