import assert from "node:assert/strict";
import {createPersonalAutomationWorkspace} from "../electron/personal-automation-workspace.mjs";
let actor={actorKey:"owner",version:1,center:"https://center.test"},created=0,executed=0,bound=0,discarded=[];
const material={selectionRef:"synthetic-selection",workspaceInputDigest:"a".repeat(64),expiresAt:new Date(Date.now()+60000).toISOString()};
const workspace=createPersonalAutomationWorkspace({context:()=>actor,createSelection:()=>{created++;return {...material};},
 discardSelection:id=>discarded.push(id),bindTask:value=>{bound++;return value;},execute:async()=>{executed++;}});
const request={key:"manual:rule:request",employeeId:"employee"};
assert.deepEqual(workspace.prepare(request),workspace.prepare(request));assert.equal(created,1,"same pending request keeps its immutable selection");
const binding={contractVersion:"device-sandbox-task-material-binding.v1",taskId:"task",taskInputDigest:"b".repeat(64),workspaceInputDigest:material.workspaceInputDigest};
assert.equal(workspace.accept({key:request.key,task:{id:"task",employeeId:"employee"},binding}),true);
assert.equal(workspace.accept({key:request.key,task:{id:"task",employeeId:"employee"},binding}),false);assert.equal(executed,1);
workspace.prepare(request);workspace.accept({key:request.key,task:{id:"task",employeeId:"employee"}});assert.equal(executed,1,"replay without new binding never executes");
workspace.prepare(request);actor={...actor,version:2};workspace.accept({key:request.key,task:{id:"task",employeeId:"employee"},binding});assert.equal(bound,1,"late old actor receipt cannot bind");
workspace.prepare(request);assert.throws(()=>workspace.accept({key:request.key,task:{id:"task",employeeId:"employee"},binding:{...binding,workspaceInputDigest:"c".repeat(64)}}));assert.equal(executed,1);
workspace.prepare(request);actor={...actor,center:"https://other.test"};workspace.accept({key:request.key,task:{id:"task",employeeId:"employee"},binding});assert.equal(executed,1);
assert.equal(discarded.length,5);
console.log("Automation workspace: immutable retry, once-only receipt, actor/Center fencing and digest rejection passed");
