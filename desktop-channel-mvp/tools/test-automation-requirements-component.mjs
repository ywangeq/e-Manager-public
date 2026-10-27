import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {transformWithEsbuild} from 'vite';
const source=await readFile(new URL('../src/components/AutomationRequirementsSettings.jsx',import.meta.url),'utf8');
const transformed=await transformWithEsbuild(source,'AutomationRequirementsSettings.jsx',{loader:'jsx',format:'cjs',jsx:'automatic'});
const snapshot=(instruction='Original',revision=1,editable=true)=>({ok:true,automation:{automationId:'synthetic-rule',revision},requirements:{executionInstruction:instruction,editable,reason:editable?'':'personal_automation_input_unavailable'}});
function nodes(tree){return Array.isArray(tree)?tree.flatMap(nodes):tree && typeof tree==='object'?[tree,...nodes(tree.props?.children)]:[];}
function text(tree){return Array.isArray(tree)?tree.map(text).join(''):typeof tree==='string'?tree:tree && typeof tree==='object'?text(tree.props?.children):'';}
function harness(result=snapshot()){
 const slots=[],effects=[];let index=0,dirty=false,pending=[],tree;
 const state={result,calls:[],busy:[],saved:0};
 const react={useId:()=>{index++;return 'field';},useState(initial){const slot=index++;if(!(slot in slots))slots[slot]=initial;return [slots[slot],value=>{slots[slot]=typeof value==='function'?value(slots[slot]):value;dirty=true;}];},useRef(initial){const slot=index++;return slots[slot]??=( {current:initial});},useEffect(effect,deps){const slot=index++;if(effects[slot] && deps.every((v,i)=>Object.is(v,effects[slot].deps[i])))return;pending.push({slot,effect,deps});}};
 const jsx=(type,props)=>({type,props}),module={exports:{}};
 vm.runInNewContext(transformed.code,{module,exports:module.exports,require:name=>name==='react'?react:{jsx,jsxs:jsx}});
 const props={automationId:'synthetic-rule',desktopApi:{personalAutomations:async request=>{state.calls.push(request);return state.result;}},onSaved:async()=>{state.saved++;},onBusyChange:value=>state.busy.push(value)};
 state.render=()=>{index=0;dirty=false;tree=module.exports.AutomationRequirementsSettings(props);for(const item of pending.splice(0)){effects[item.slot]?.cleanup?.();effects[item.slot]={deps:item.deps,cleanup:item.effect()};}};
 state.flush=async()=>{for(let turn=0;turn<15;turn++){await new Promise(resolve=>setImmediate(resolve));if(!dirty)return;state.render();}assert.fail('component did not settle');};
 state.text=()=>text(tree);state.field=()=>nodes(tree).find(n=>n.type==='textarea');state.button=label=>nodes(tree).find(n=>n.type==='button' && text(n)===label);
 state.edit=async value=>{state.field().props.onChange({target:{value}});await state.flush();};
 state.save=async()=>{await tree.props.onSubmit({preventDefault(){}});await state.flush();};
 state.unmount=()=>effects.forEach(effect=>effect?.cleanup?.());state.render();return state;
}
{
 const h=harness();await h.flush();assert.equal(h.field().props.value,'Original');assert.equal(h.calls[0].input.includeRequirements,true);
 await h.edit('My draft');h.result={ok:false,status:'personal_automation_revision_conflict'};await h.save();assert.match(h.text(),/草稿已保留/);assert.equal(h.field().props.value,'My draft');assert.equal(h.saved,0);
 h.result=snapshot('Other editor',2);await h.button('读取最新版本').props.onClick();await h.flush();assert.equal(h.field().props.value,'My draft');assert.match(h.text(),/Other editor/);
 h.result=snapshot('My draft',3);await h.save();assert.equal(h.calls.at(-1).input.expectedRevision,2);assert.equal(h.calls.at(-1).input.executionInstruction,'My draft');assert.equal(h.saved,1);assert.match(h.text(),/已保存，仅影响后续/);assert.deepEqual(h.busy,[true,false,true,false]);
 h.result={ok:false,status:'SECRET_RAW_EXCEPTION'};await h.edit('Preserve');await h.save();assert.doesNotMatch(h.text(),/SECRET_RAW_EXCEPTION/);assert.equal(h.field().props.value,'Preserve');h.unmount();
}
{
 const h=harness(snapshot('',1,false));await h.flush();assert.equal(h.field().props.readOnly,true);assert.equal(h.button('保存'),undefined);assert.match(h.text(),/历史安排没有可读取/);h.unmount();
}
{
 let finish;const h=harness(new Promise(resolve=>{finish=resolve;}));h.unmount();finish(snapshot('stale private body'));await h.flush();assert.equal(h.field().props.value,'','late response after leaving cannot restore body');
}
console.log('Requirements component: explicit body load, draft-preserving CAS conflict, latest comparison, save revision, safe errors, history read-only and stale response fence passed.');
