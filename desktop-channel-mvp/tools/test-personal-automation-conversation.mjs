import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { transformWithEsbuild } from 'vite';
import * as automationCalendar from '../src/lib/automationCalendar.js';
import * as workbenchAutomationScope from '../src/lib/workbenchAutomationScope.js';
async function component(file,name,page=null){
 const source=await readFile(new URL(`../src/components/${file}`,import.meta.url),'utf8');
 const {code}=await transformWithEsbuild(source,file,{loader:'jsx',format:'cjs',jsx:'automatic'});
 const module={exports:{}};const jsx=(type,props)=>({type,props});
 vm.runInNewContext(code,{module,require: id => id==='../hooks/useAutomationReportRead.js'?{useAutomationReportRead:()=>''}:id==='../lib/automationCalendar.js'?automationCalendar:id==='../lib/workbenchAutomationScope.js'?workbenchAutomationScope:id==='react/jsx-runtime'?{jsx,jsxs:jsx}:id==='react'?{useEffect(){},useRef:v=>({current:v}),useState:v=>{const initial=typeof v==='function'?v():v;return [page && initial?.automations ? page : initial,()=>{}];},useMemo:fn=>fn()}:new Proxy({},{get:(_,key)=>key}),window:{}});
 return module.exports[name];
}
function nodes(node){if(!node || typeof node!=='object')return [];return [node,...[node.props?.children].flat(Infinity).flatMap(nodes)];}
const ConversationMessage=await component('conversation/ConversationMessage.jsx','ConversationMessage');
const record={automationId:'pa_one',sourceTaskId:'task_one',intervalSeconds:14400,state:'active'};
let opened=null;
const render=(message,automations)=>nodes(ConversationMessage({message,automations,onOpenAutomation:v=>opened=v}));
assert.equal(render({role:'assistant',taskId:'task_one',content:'已安排'},[]).filter(n=>n.props?.className==='personal-automation-card').length,0,'model text alone never creates a success card');
assert.equal(render({role:'assistant',taskId:'task_other',content:'x'},[record]).filter(n=>n.props?.className==='personal-automation-card').length,0);
const card=render({role:'assistant',taskId:'task_one',content:''},[record]).find(n=>n.props?.className==='personal-automation-card');assert.ok(card,'saved automation remains visible even if final model response is empty');card.props.onClick();assert.equal(opened,record);
function content(node){if(typeof node==='string'||typeof node==='number')return String(node);if(!node || typeof node!=='object')return '';return [node?.props?.children].flat(Infinity).map(content).join('');}
const Panel=await component('PersonalAutomationsPanel.jsx','PersonalAutomationsPanel',{notifications:[],automations:[60,90,3600].map((intervalSeconds,i)=>({...record,automationId:`pa_${i}`,employeeId:'employee',intervalSeconds,expiresAt:'2099-01-01T00:00:00.000Z',maxRuns:3,runCount:0,revision:1}))});
const panel=Panel({initialAutomations:[]}), panelNodes=nodes(panel);
assert.ok(!panelNodes.some(n=>['form','input','select','textarea'].includes(n.type)),'management has no manual creation inputs');
assert.ok(!panelNodes.some(n=>n.type==='button' && /创建|新建/.test(content(n))),'creation remains a conversation action');
assert.equal(panelNodes.filter(n=>n.type==='article').length,0,'default task list does not wrap runs in rules');
assert.equal(panelNodes.find(n=>n.type==='PersonalAutomationRuns').props.rules.length,3);
const workbenchRules=scope=>nodes(Panel({initialAutomations:[],workbenchScope:scope})).find(n=>n.type==='PersonalAutomationRuns').props.rules;
assert.equal(workbenchRules({employeeIds:['employee'],taskIds:['task_one']}).length,3,'current task retains its own schedules');
assert.equal(workbenchRules({employeeIds:['employee'],taskIds:['task_other']}).length,0,'same employee schedules from another task stay hidden');
assert.equal(workbenchRules({employeeIds:['other_employee'],taskIds:['task_one']}).length,0,'workbench employee scope stays bounded');
const source={id:'source-config-task',employeeId:'configurator',taskTitle:'Configuration provenance'};
assert.equal(automationCalendar.automationSourceTask({sourceTaskId:source.id,employeeId:'execution-target'},[source]),source,'configuration provenance is separate from execution employee');
console.log('Conversation saved-card authority/navigation, flat task list, bounded workbench and delegated source identity passed (component logic, not visual acceptance).');
