import { desktopTaskStatusLabel } from "../shared/desktop-task-timeline.mjs";
import { cockpitStatusTone } from "../src/lib/cockpitStatusTone.js";
import { sortedAutomations, automationNextLabel, automationTaskTitle } from "../src/lib/automationCalendar.js";
import { matchesWorkbenchAutomation, workbenchScheduledRules } from "../src/lib/workbenchAutomationScope.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import { transformWithEsbuild } from "vite";

const source = await fs.readFile(new URL("../src/components/PersonalAutomationsPanel.jsx", import.meta.url), "utf8");
const { code } = await transformWithEsbuild(source, "panel.jsx", { loader: "jsx", format: "cjs", jsx: "automatic" });
let index = 0, slots = [], effects = [], calls = [], runStatus = "running", lateDetail, resolveTaskDetail;
const react = {
  useState(initial) { const n = index++; if (!(n in slots)) slots[n] = typeof initial === "function" ? initial() : initial; return [slots[n], value => { slots[n] = typeof value === "function" ? value(slots[n]) : value; }]; },
  useRef(initial) { const n = index++; if (!(n in slots)) slots[n] = { current: initial }; return slots[n]; },
  useEffect(fn) { effects.push(fn); },
};
const jsx = (type, props) => typeof type === "function" ? type(props) : ({ type, props });
const sandbox = { module: { exports: {} }, Date, crypto:{randomUUID:()=>"11111111-1111-4111-8111-111111111111"}, window: { setInterval: () => 1, clearInterval() {} }, document: { visibilityState: "visible" }, require(name) {
  if (name === "../lib/automationCalendar.js") return { sortedAutomations, automationNextLabel, automationTaskTitle };
  if (name === "react") return react;
  if (name === "../../shared/desktop-task-timeline.mjs") return {desktopTaskStatusLabel};
  if (name === "../lib/cockpitStatusTone.js") return {cockpitStatusTone};
  if (name === "./PersonalAutomationRuns.jsx") return {PersonalAutomationRuns:"Runs"};
  if (name === "./TaskListRow.jsx") return {TaskListRow:props=>jsx("button",{className:"task-record-row",onClick:props.onSelect,children:[props.title,props.meta,props.statusLabel]})};
  if (name === "../hooks/useAutomationReportRead.js") return { useAutomationReportRead: () => "" };
  if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
  if (name === "@phosphor-icons/react") return new Proxy({}, { get: (_, key) => key });
  if (name === "../lib/workbenchAutomationScope.js") return { matchesWorkbenchAutomation };
  if (name === "./AutomationCalendar.jsx") return { AutomationCalendar: "Calendar" };
  if (name === "./AutomationTaskHeader.jsx") return { AutomationTaskHeader:props=>jsx("header",{children:[props.status,props.actions]}) };
  if (name === "./AutomationRequirementsSettings.jsx") return { AutomationRequirementsSettings:"Requirements" };
  if (name === "./AutomationScheduleSettings.jsx") return { AutomationScheduleSettings:"Settings" };
  if (name === "./AutomationSettingsDialog.jsx") return { AutomationSettingsDialog:"Dialog" };
  if (name === "./LocalCalendarTask.jsx") return { LocalCalendarTask:"LocalCalendar" };
  throw new Error(name);
} };
vm.runInNewContext(code, sandbox);
const rules = [{ automationId: "selected", sourceTaskId: "task-a", lastTaskId: "run-a", employeeId: "worker", state: "active", runCount: 1, maxRuns: 3, intervalSeconds: 120, expiresAt: "2026-10-09T00:00:00Z" }, { automationId: "other", sourceTaskId: "task-b", lastTaskId: "run-b", employeeId: "worker", state: "active", runCount: 1, maxRuns: 3, intervalSeconds: 120, expiresAt: "2026-10-09T00:00:00Z" }];
const desktopApi = { async personalAutomations(request) {
  calls.push(request);
  if (request.action === "list") return { ok: true, automations: rules, notifications: [{ automationId: "selected", taskId: "selected-run", status: "failed" }, { automationId: "other", taskId: "other-run", status: "completed", output:{state:"available",textAvailable:true,artifactCount:0} }] };
  if (request.action === "detail") {
    const result = { ok: true, automation: rules.find(rule => rule.automationId === request.automationId), runs: [{ taskId: "selected-run", scheduledFor: "2026-10-08T01:00:00Z", status: runStatus }] };
    if (calls.filter(call => call.action === "detail").length === 1) return new Promise(resolve => { lateDetail = () => resolve({ ...result, runs: [{ ...result.runs[0], status: "failed", scheduledFor:"1900-01-01T00:00:00Z" }] }); });
    return result;
  }
  throw new Error("read-only test unexpectedly dispatched a change");
}, getMyTaskDetail: async () => new Promise(resolve => { resolveTaskDetail = resolve; }) };
const props = { desktopApi, selectedOnly: true, selectedAutomationId: "selected", tasks: [], renderTaskDetail: (task,state) => jsx("TaskDetails", {task,state}) };
const render = () => { index = 0; effects = []; return sandbox.module.exports.PersonalAutomationsPanel(props); };
const nodes = tree => tree == null || tree === false ? [] : Array.isArray(tree) ? tree.flatMap(nodes) : typeof tree === "object" ? [tree, ...nodes(tree.props?.children)] : [tree];
render();
const cleanups = effects.map(fn => fn()).filter(fn => typeof fn === "function");
await new Promise(setImmediate);
let tree=render();
const child=nodes(tree).find(node=>node.type==="Runs");
assert.equal(child.props.rules.length,1);
assert.equal(child.props.rules[0].automationId,"selected");
assert.equal(nodes(tree).filter(node=>node.type==="article").length,0,"task list contains no parent schedule cards");
assert.equal(nodes(tree).some(node=>node.props?.children==="查看执行要求"),false,"legacy projection does not enable local requirements editing");
assert.ok(calls.every(call=>call.action==="list"),"opening the list does not mutate or execute schedules");
props.selectedOnly=false;
props.workbenchScope={employeeIds:["worker"],taskIds:["task-a"]};
assert.equal(nodes(render()).find(node=>node.type==="Runs").props.rules.length,1);
props.workbenchScope={...props.workbenchScope,taskIds:[]};
assert.equal(nodes(render()).find(node=>node.type==="Runs").props.rules.length,0,"empty scope cannot expand into all employee histories");
props.workbenchScope=null;
cleanups.forEach(fn=>fn());
console.log("Flat task entry is read-only and keeps exact selected/workbench schedule scope");

const badgeScope = {employeeIds:["worker"],taskIds:["task-a"]};
const badgeNow = Date.parse("2026-10-08T00:00:00Z");
assert.deepEqual(workbenchScheduledRules(rules, badgeScope, badgeNow).map(rule => rule.automationId), ["selected"]);
assert.equal(workbenchScheduledRules(rules, {...badgeScope, taskIds:[]}, badgeNow).length, 0);
for (const state of ["disabled", "exhausted"]) assert.equal(workbenchScheduledRules([{...rules[0],state}], badgeScope, badgeNow).length, 0);
for (const state of ["paused", "attention_required"]) assert.equal(workbenchScheduledRules([{...rules[0],state}], badgeScope, badgeNow).length, 1);
assert.equal(workbenchScheduledRules(rules, badgeScope, Date.parse("2026-10-10T00:00:00Z")).length, 0);

// Returning to the cockpit uses its existing actor-scoped snapshot while list refresh is pending.
slots = []; index = 0;
props.selectedOnly = false; props.workbenchScope = null; props.selectedAutomationId = "";
props.initialAutomations = rules;
let resolveRefresh;
props.desktopApi = { personalAutomations: () => new Promise(resolve => {resolveRefresh = resolve;}) };
tree = render();
nodes(tree).find(n=>n.type==="button" && n.props.children==="定时设置").props.onClick();
tree=render();
assert.equal(nodes(tree).filter(n => n.type === "article").length, 2);
assert.ok(!nodes(tree).some(n => n.props?.role === "status"), "known list does not flash initial loading");
const cachedCleanup = effects[1]();
resolveRefresh({ok:false});
await new Promise(setImmediate);
tree = render();
assert.equal(nodes(tree).filter(n => n.type === "article").length, 2, "refresh failure preserves known rules");
assert.ok(nodes(tree).some(n => n.props?.role === "alert"));
assert.ok(nodes(tree).filter(n => n.props?.className === "personal-automation-action is-danger").every(n => n.props.disabled));
cachedCleanup();
slots = []; props.initialAutomations = [];
tree = render();
assert.ok(nodes(tree).includes("还没有个人定时任务。"), "known empty list is loaded");
console.log("Cockpit schedule snapshot prevents reentry loading and retains failed-refresh rows safely");
{
 slots=[];let uuid=0,fail=true;const requests=[];
 sandbox.crypto.randomUUID=()=>`11111111-1111-4111-8111-${String(++uuid).padStart(12,"0")}`;
 props.initialAutomations=[{...rules[0],dispatchOwner:"device",manualExecutionAvailable:true,revision:1,state:"paused"}];
 props.desktopApi={async personalAutomations(request){
  if(request.action==="runOnce"){requests.push(request);return fail?{ok:false,status:"personal_automation_unavailable"}:{ok:true,task:{id:"manual-task"}};}
  return {ok:true,automations:props.initialAutomations,notifications:[]};
 }};
 nodes(render()).find(n=>n.type==="button" && n.props.children==="定时设置").props.onClick();
 let button=nodes(render()).find(n=>n.type==="button" && n.props.children==="立即执行一次");
 assert.ok(button && !button.props.disabled,"paused local rule still permits a deliberate manual run");
 button.props.onClick();await new Promise(setImmediate);
 const refresh=nodes(render()).find(n=>n.type==="button" && n.props["aria-label"]==="刷新定时任务");
 await refresh.props.onClick();fail=false;
 nodes(render()).find(n=>n.type==="button" && n.props.children==="立即执行一次").props.onClick();await new Promise(setImmediate);
 assert.equal(requests[1].input.requestId,requests[0].input.requestId,"uncertain submission retries the same request rather than duplicating work");
 assert.equal(requests[1].input.expectedRevision,1);
 nodes(render()).find(n=>n.type==="button" && n.props.children==="立即执行一次").props.onClick();await new Promise(setImmediate);
 assert.notEqual(requests[2].input.requestId,requests[1].input.requestId,"a later deliberate click creates an independent manual request");
 assert.equal(requests.every(request=>Object.keys(request.input).sort().join(",")==="expectedRevision,requestId"),true);
}
console.log("Manual local automation button permits paused runs and preserves uncertain-request idempotency");

slots=[];props.initialAutomations=rules;props.desktopApi={async personalAutomations(){return {ok:true,requirementsAvailable:true,automations:rules,notifications:[]};}};
render();await effects[1]();await new Promise(setImmediate);
assert.equal(nodes(render()).some(n=>n.props?.children==='查看执行要求'),false,'no additional requirements entry for capable clients');
nodes(render()).find(n=>n.type==='button' && n.props.children==='定时设置').props.onClick();
let settingsTree=nodes(render());
settingsTree.find(n=>n.type==='button' && n.props.children==='设置').props.onClick();
assert.ok(nodes(render()).some(n=>n.type==='Requirements'),'requirements stay inside existing task settings');

// A rejected list operation must not contaminate a newly opened settings dialog.
slots=[];
const pendingRule={...rules[0],revision:3,state:"attention_required",reasonCode:"submission_unknown"};
const settingsRequests=[];
props.initialAutomations=[pendingRule];
props.desktopApi={async personalAutomations(request){
 settingsRequests.push(request);
 if(request.action==="change")return {ok:false,status:"personal_automation_busy"};
 return {ok:true,requirementsAvailable:true,automations:[pendingRule],notifications:[]};
}};
render();await effects[1]();await new Promise(setImmediate);
nodes(render()).find(n=>n.type==="button" && n.props.children==="定时设置").props.onClick();
nodes(render()).find(n=>n.type==="button" && n.props.className?.includes("is-danger")).props.onClick();
await new Promise(setImmediate);
assert.ok(nodes(render()).some(n=>n.props?.role==="alert"),"failed operation is visible before opening settings");
const beforeOpen=settingsRequests.length;
nodes(render()).find(n=>n.type==="button" && n.props.children==="设置").props.onClick();
const reopened=nodes(render());
assert.equal(reopened.some(n=>n.props?.role==="alert"),false,"old list error is not carried into settings");
assert.equal(reopened.some(n=>n.props?.children==="核对上次提交"),false,"internal acknowledgement recovery is not a user task");
assert.equal(reopened.some(n=>typeof n === "string" && n.includes("上次提交")),false);
assert.ok(reopened.some(n=>n.type==="Requirements"),"pending submission still permits instruction inspection");
assert.equal(settingsRequests.length,beforeOpen,"opening settings neither changes a rule nor executes it");
console.log("Settings clear unrelated operation errors and explain unknown submission without mutation");

slots=[];let currentRevision=1;const independentRequests=[];
props.initialAutomations=[{...rules[0],revision:currentRevision,dispatchOwner:'device',manualExecutionAvailable:true}];
props.desktopApi={async personalAutomations(request){
 if(request.action==='runOnce'){
  independentRequests.push(request);assert.equal(request.input.expectedRevision,currentRevision);
  currentRevision+=2;
  return independentRequests.length===1?{ok:false,status:'personal_automation_submission_unknown'}:{ok:true};
 }
 return {ok:true,automations:[{...props.initialAutomations[0],revision:currentRevision}],notifications:[]};
}};
nodes(render()).find(n=>n.type==='button' && n.props.children==='定时设置').props.onClick();
const clickManual=()=>{const button=nodes(render()).find(n=>n.type==='button' && n.props.children==='立即执行一次');assert(!button.props.disabled);button.props.onClick();};
clickManual();await new Promise(setImmediate);clickManual();await new Promise(setImmediate);
assert.equal(independentRequests.length,2);assert.equal(independentRequests[1].input.expectedRevision,3);
assert.notEqual(independentRequests[0].input.requestId,independentRequests[1].input.requestId);
console.log('Unknown manual submission refreshes revision and permits a distinct deliberate next execution without a separate refresh');
