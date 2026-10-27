import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {transformWithEsbuild} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import * as catalog from '../shared/feishu-authorization-scopes.mjs';
import * as scoped from '../shared/feishu-scoped-authorization.mjs';
const source=await fs.readFile(new URL('../src/components/FeishuScopeRequest.jsx',import.meta.url),'utf8');
const {code}=await transformWithEsbuild(source,'FeishuScopeRequest.jsx',{loader:'jsx',format:'cjs',jsx:'automatic'});
const require=createRequire(import.meta.url),module={exports:{}};
vm.runInNewContext(code,{module,exports:module.exports,Map,require:name=>name.includes('feishu-authorization-scopes')?catalog:name.includes('feishu-scoped-authorization')?scoped:require(name)});
const Component=module.exports.FeishuScopeRequest,read='minutes:minutes.basic:read';
function render(state,requestedScopes=[read]){
 return renderToStaticMarkup(React.createElement(Component,{permissions:{phase:'ready',items:[{scopeStates:[{scope:read,...state}]}]},requestedScopes,busy:false,onRequest:()=>assert.fail('render cannot initiate authorization')}));
}
let html=render({appState:'not_enabled',userState:'needs_authorization'});
assert.match(html,/申请开通所缺接口/);assert.match(html,/应用负责人 \/ 管理员/);assert(!html.includes('minutes:minutes.upload:write'));assert(!html.includes('type="checkbox"'));
html=render({appState:'enabled',userState:'needs_authorization'});assert.match(html,/授权所缺权限给我的助理/);assert.match(html,/处理人：当前用户/);
html=render({appState:'enabled',userState:'granted'});assert.match(html,/所选权限已就绪/);assert.match(html,/已授权 · 保留/);assert.match(html,/button[^>]*disabled/);
html=render({appState:'unknown',userState:'unknown'});assert.match(html,/重新检查权限/);assert.match(html,/暂不申请/);
html=render({appState:'enabled',userState:'granted'},null);assert.match(html,/默认不选/);assert.match(html,/先选择本次所需权限/);assert(!html.includes('checked=""'),'general page never defaults to selecting scopes/groups');
assert.match(html,/重新扫码不能代替资源授权/);assert.match(html,/历史写入不会自动重放/);
console.log('Actual scope component: exact task rows, no default selection, application/user handlers, retained grants, unknown checks and resource-access guidance passed');
