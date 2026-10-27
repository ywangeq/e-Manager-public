import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { transformWithEsbuild } from "vite";
import * as failures from "../shared/device-operation-failures.mjs";
const source=await readFile(new URL('../src/components/DeviceExecutionNotices.jsx',import.meta.url),'utf8');
const {code}=await transformWithEsbuild(source,'DeviceExecutionNotices.jsx',{loader:'jsx',format:'cjs',jsx:'automatic'});
let notices=[],pendingEffects=[],cleanup,listener,onStatus,onLogin,resolveStatus;
let status={authenticated:true,actorContextVersion:1};
const api={onDeviceExecutionFailure:fn=>{listener=fn;return ()=>{listener=null;};},
  onSystemStatusChanged:fn=>{onStatus=fn;return ()=>{};},onLoginStateChanged:fn=>{onLogin=fn;return ()=>{};},
  getSystemStatus:()=>resolveStatus ? new Promise(resolve=>{resolveStatus.push(resolve);}) : Promise.resolve(status)};
const jsx=(type,props)=>({type,props});
const module={exports:{}};
vm.runInNewContext(code,{module,exports:module.exports,window:{desktopChannel:api},require:id=>{
 if(id==='react')return {useState:()=>[notices,update=>{notices=typeof update==='function'?update(notices):update;}],useEffect:fn=>{pendingEffects.push(fn);}};
 if(id==='react/jsx-runtime')return {jsx,jsxs:jsx};
 if(id.includes('device-operation-failures'))return failures;
 if(id.endsWith('.css'))return {};
 return {WarningCircle:'warning-icon',X:'close-icon'};
}});
const render=()=>{pendingEffects=[];const tree=module.exports.DeviceExecutionNotices({desktopApi:api});return tree;};
render();cleanup=pendingEffects[0]();
const notice={actorContextVersion:1,taskId:'fixture-task',toolCallId:'fixture-call',code:'cli_permission_denied'};
await listener(notice);assert.equal(notices.length,1);
assert.match(JSON.stringify(render()),/飞书未授予本次操作需要的权限/);
assert.match(JSON.stringify(render()),/cli_permission_denied/);
await listener({...notice,code:'device_execution_claim_expired'});assert.equal(notices.length,1,"same operation notice is replaced, never duplicated");
assert.match(JSON.stringify(render()),/执行时限已结束/);
for(const value of [{...notice,code:'PRIVATE_ERROR'}, {...notice,path:'PRIVATE_PATH'}, {...notice,actorContextVersion:2}])await listener(value);
assert.equal(notices.length,1);assert(!JSON.stringify(render()).includes('PRIVATE_'));
// A delayed identity read cannot publish across logout or another actor.
resolveStatus=[];const late=listener({...notice,toolCallId:'delayed'});onLogin();resolveStatus[0](status);await late;
assert.equal(notices.length,0);
resolveStatus=null;await listener(notice);status={authenticated:true,actorContextVersion:2};await onStatus();assert.equal(notices.length,0);
status={authenticated:true,actorContextVersion:1};await listener(notice);
let tree=render();const section=tree.props.children[0];section.props.children[0].props.children[1].props.onClick();assert.equal(notices.length,0,"explicit dismiss");
await listener(notice);resolveStatus=[];const unmounted=listener({...notice,toolCallId:'after-unmount'});cleanup();resolveStatus[0](status);await unmounted;
assert.equal(notices.length,1,"unmounted async read cannot add a notice");assert.equal(listener,null);
console.log('Actual notice component: Chinese reason/code, deduplication, dismissal, identity/logout/unmount fencing and private-data rejection passed');
