import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSqliteExecutionTaskRepository } from "../server/agent-runtime/sqlite-runtime-task-repository.mjs";
import { createSqliteExecutionAdmissionRepository } from "../server/agent-runtime/execution-admission-repository.mjs";
import { createReferenceTaskAdmissionService } from "../server/agent-runtime/reference-task-admission-service.mjs";
import { createGroupExecutionContext } from "../server/agent-runtime/group-execution-context-v1.mjs";
import { createGroupConsultationService } from "../server/agent-runtime/group-consultation-service.mjs";
import { createExecutionTaskWorkerPump } from "../server/agent-runtime/execution-task-worker-pump.mjs";
import { createTaskArtifactService } from "../server/agent-runtime/task-artifact-service.mjs";
import { createTaskWorkspaceManager } from "../server/agent-runtime/task-workspace-manager.mjs";
import { actor, otherActor, goal, group, plan, run, submission } from "./group-studio-test-fixture.mjs";
import { groupContentDigest } from "../server/agent-runtime/group-contracts-v1.mjs";
import { executeRuntimeToolActivity } from "../server/agent-runtime/runtime-tool-activity-executor.mjs";
import { DEFAULT_PROVIDER_TIMEOUT_POLICY } from "../server/agent-runtime/provider-timeout-policy.mjs";

// Deterministic lifecycle/authority tests, not autonomous-model acceptance.
const root = await fs.mkdtemp(path.join(os.tmpdir(),"consult-runtime-"));
const repository = createSqliteExecutionTaskRepository({databasePath:path.join(root,"task.sqlite"),receiptEncryptionKey:Buffer.alloc(32,1)});
const admissions = createSqliteExecutionAdmissionRepository({databasePath:path.join(root,"admission.sqlite"),encryptionKey:Buffer.alloc(32,2)});
const session = {employeeId:"fixture-user",identitySource:"fixture-sso",permissions:["read"],role:"user"};
const employees = [{id:"researcher",version:"1.2.0"},{id:"editor",version:"2.1.0"}];
let authorized = true;
const admission = createReferenceTaskAdmissionService({admissionRepository:admissions,taskRepository:repository,
  resolveRecoverySession:async()=>session,resolveActor:()=>actor,resolveEmployee:id=>employees.find(e=>e.id===id),canInvokeEmployee:()=>authorized});
const contextResolver = createGroupExecutionContext({taskRepository:repository,recoverAdmission:task=>admission.recover(task)});
const workspaceManager = createTaskWorkspaceManager({baseRoot:path.join(root,"work")});
const artifacts = createTaskArtifactService({repository,workspaceManager,objectRoot:path.join(root,"objects")});
let consultationNow = null;
const pump = createExecutionTaskWorkerPump({repository,tenantScope:actor.tenantScope,workerIdDigest:"d".repeat(64),heartbeatIntervalMs:0,now:()=>new Date(consultationNow ?? Date.now())});
const texts = new Map();
const service = createGroupConsultationService({taskRepository:repository,contextResolver,admission,taskArtifactService:artifacts,workerPump:pump,
  now:()=>new Date(consultationNow ?? Date.now()),
  persistTextReference:async({text})=>{const refId=groupContentDigest({text});texts.set(refId,text);return {kind:"transcript_entry",refId};}});
try {
  const runtimeBudget={...plan().budget,maxDurationMs:DEFAULT_PROVIDER_TIMEOUT_POLICY.taskExecutionTotalMs};
  repository.groups.createGoal(actor,{...goal(),budget:runtimeBudget});repository.groups.createGroupVersion(actor,group());repository.groups.createPlan(actor,{...plan(),budget:runtimeBudget});repository.groups.createRun(actor,run());
  const initial = {...submission(),createdAt:new Date().toISOString(),availableAt:new Date().toISOString()};
  await admission.prepare({task:initial,session});
  const task = repository.groups.submitStep({actor,runId:"run",stepId:"research",expectedRevision:0,submission:initial}).task;
  let questionId, childTask;
  const start = {name:"consult_group_member",callId:"call-consult",arguments:{employeeId:"editor",question:"Synthetic experiment: precision improves but recall falls. Assess with evidence; no training.",contextArtifactIds:[]}};
  const first = await pump.execute(task.taskId,async ownership=>{
    const context = await contextResolver.resolve({task:ownership.task,actor});
    const tools = service.createToolExecutor({task:ownership.task,context});
    const result = await tools.execute(start);assert.equal(result.ok,true,JSON.stringify(result));questionId=result.questionId;
    assert.equal(repository.groups.readQuestion(actor,questionId).deadline,ownership.task.executionDeadlineAt,
      "default consultation does not shorten the parent canonical deadline");
    const again = await tools.execute(start);assert.equal(again.taskId,result.taskId,"idempotent start");
    childTask=repository.get(result.taskId,{tenantScope:actor.tenantScope});
    assert.equal(childTask.taskType,"group_consultation");
    assert.equal(texts.get(childTask.executionInputRef.refId),start.arguments.question);
    const pending=await tools.execute({name:"wait_group_answer",arguments:{questionId}});
    assert.equal(pending.executionWait.contractVersion,"agent-execution-wait.v1");
    const scoped=await tools.execute({name:"wait_group_answer",arguments:{questionId:"foreign-question"}});assert.equal(scoped.ok,false);
    return {settlement:{status:"waiting",waitReasonCode:"group_question_pending"}};
  });
  assert.equal(first.task.status,"waiting");assert.equal(first.task.lease,null,"waiting releases execution lease");
  const childContext=await contextResolver.resolve({task:childTask,actor});
  assert.equal(childContext.questionId,questionId);assert.equal(childContext.employeeId,"editor");
  const childTools=service.createToolExecutor({task:childTask,context:childContext});assert.equal(childTools.toolDefinitions().length,0,"no recursive consultation");
  await pump.execute(childTask.taskId,async ownership=>{
    const workspace=await workspaceManager.workspaceForTask(childTask.taskId,{create:true});
    await fs.writeFile(path.join(workspace.outputRoot,"assessment.md"),"Synthetic assessment with evidence; inspect threshold before changing training.");
    await artifacts.publishOutputArtifact({...ownership.task,...ownership.lease,relativePath:"assessment.md",fileName:"assessment.md",mimeType:"text/markdown"});
    return {settlement:{status:"completed"}};
  });
  consultationNow=Date.now()+121_000;
  assert(consultationNow<Date.parse(first.task.executionDeadlineAt));
  await service.reconcile(first.task);
  assert.equal(repository.groups.readQuestion(actor,questionId).status,"answered");
  assert.equal(repository.groups.readQuestion(actor,questionId).deadline,first.task.executionDeadlineAt,"elapsed-time recovery does not extend the saved deadline");
  assert.equal(repository.get(task.taskId,{tenantScope:actor.tenantScope}).status,"queued");
  await service.reconcile(first.task);
  const resumed = await pump.execute(task.taskId,async ownership=>{
    const context=await contextResolver.resolve({task:ownership.task,actor});const tools=service.createToolExecutor({task:ownership.task,context});
    employees[1].version="changed";
    assert.equal((await tools.execute({name:"wait_group_answer",arguments:{questionId}})).ok,false,"current recipient version rechecked");
    assert.equal(repository.groups.readQuestion(actor,questionId).status,"answered");employees[1].version="2.1.0";
    const answer=await tools.execute({name:"wait_group_answer",arguments:{questionId}});assert.equal(answer.ok,true,JSON.stringify(answer));
    assert.match(tools.agentResultFor(answer).content,/threshold/);assert.equal(answer.content,undefined,"answer excluded from safe Tool evidence");
    assert.equal(repository.groups.readQuestion(actor,questionId).status,"processed");
    const again=await tools.execute({name:"wait_group_answer",arguments:{questionId}});assert.equal(again.ok,true);assert.equal(repository.groups.readQuestion(actor,questionId).casRevision,2);
    const recovered=await executeRuntimeToolActivity({runtimeTask:ownership.task,toolExecutor:tools,toolCall:{name:"wait_group_answer",callId:"recover-read",arguments:{questionId}},recoverRecordedResult:true,recoverySequence:1});
    assert.equal(recovered.result.ok,true,"safe prepared consumption recovers after CAS without duplicate consume");
    assert.equal(repository.groups.readQuestion(actor,questionId).casRevision,2);
    await assert.rejects(executeRuntimeToolActivity({runtimeTask:ownership.task,toolExecutor:{execute:async()=>{throw Error("must not replay");},recoverRecordedResult:async()=>{throw Error("must not replay");}},toolCall:{name:"write_unknown",callId:"unknown",arguments:{}},recoverRecordedResult:true,recoverySequence:1}),{code:"agent_loop_continuation_effect_reconciliation_required"});
    authorized=false;assert.equal((await tools.execute({name:"wait_group_answer",arguments:{questionId}})).ok,false);authorized=true;
    await service.assertCompletion(ownership.task);
    return {settlement:{status:"completed"}};
  });
  assert.equal(resumed.task.status,"completed");
  consultationNow=null;
  for(const scenario of ["cancel","expiry"]){
    const nextRun={...run(),runId:`run-${scenario}`,idempotencyKey:`run-${scenario}`};repository.groups.createRun(actor,nextRun);
    const nextSubmission={...submission(actor,plan().steps[0],nextRun),createdAt:new Date().toISOString(),availableAt:new Date().toISOString()};await admission.prepare({task:nextSubmission,session});
    const next=repository.groups.submitStep({actor,runId:nextRun.runId,stepId:"research",expectedRevision:0,submission:nextSubmission}).task;
    await pump.execute(next.taskId,async ownership=>{
      const context=await contextResolver.resolve({task:ownership.task,actor}),tools=service.createToolExecutor({task:ownership.task,context});
      const invalid=await tools.execute({...start,callId:`invalid-${scenario}`,arguments:{...start.arguments,contextArtifactIds:["foreign-artifact"]}});
      assert.equal(invalid.ok,false);assert.equal(repository.groups.listQuestions(actor,nextRun.runId).length,0,"invalid context cannot partially insert question");
      const created=await tools.execute({...start,callId:`start-${scenario}`});assert.equal(created.ok,true);
      const q=repository.groups.readQuestion(actor,created.questionId);
      assert.equal(repository.groups.readQuestion(otherActor,q.questionId),null,"question isolated by actor");
      const altered=service.createToolExecutor({task:ownership.task,context:{...context,instructionRevision:context.instructionRevision+1}});
      assert.equal((await altered.execute({name:"wait_group_answer",arguments:{questionId:q.questionId}})).ok,false,"changed original instruction rejected");
      if(scenario==="expiry"){
        const future=createGroupConsultationService({taskRepository:repository,contextResolver,admission,taskArtifactService:artifacts,workerPump:pump,now:()=>new Date("2100-01-01"),persistTextReference:async()=>{throw Error("no new request");}});
        const expired=await future.createToolExecutor({task:ownership.task,context}).execute({name:"wait_group_answer",arguments:{questionId:q.questionId}});
        assert.equal(expired.error,"group_question_expired");
      }
      const active=repository.groups.readRun(actor,nextRun.runId);repository.groups.cancelRun({actor,runId:active.runId,expectedRevision:active.casRevision});
      assert.equal(repository.get(q.execution.recipientTaskId,{tenantScope:actor.tenantScope}).status,"canceled");
      assert.equal((await tools.execute({name:"wait_group_answer",arguments:{questionId:q.questionId}})).ok,false,"late consumption after cancel blocked");
      assert.throws(()=>repository.groups.answerQuestion({actor,questionId:q.questionId,expectedRevision:q.casRevision,answerRef:{kind:"artifact_ref",refId:"late-answer"},messageId:"late-answer",now:new Date().toISOString()}));
      return {settlement:{status:"canceled"}};
    });
  }
  const failedRun={...run(),runId:"run-child-failure",idempotencyKey:"run-child-failure"};repository.groups.createRun(actor,failedRun);
  const failureSubmission={...submission(actor,plan().steps[0],failedRun),createdAt:new Date().toISOString(),availableAt:new Date().toISOString()};
  await admission.prepare({task:failureSubmission,session});
  const failureParent=repository.groups.submitStep({actor,runId:failedRun.runId,stepId:"research",expectedRevision:0,submission:failureSubmission}).task;
  let failedQuestion;
  const waitingFailure=await pump.execute(failureParent.taskId,async ownership=>{
    const context=await contextResolver.resolve({task:ownership.task,actor}),tools=service.createToolExecutor({task:ownership.task,context});
    const created=await tools.execute({...start,callId:"child-failure"});assert.equal(created.ok,true);
    failedQuestion=repository.groups.readQuestion(actor,created.questionId);
    assert.equal((await tools.execute({name:"wait_group_answer",arguments:{questionId:created.questionId}})).status,"dependency_pending");
    return {settlement:{status:"waiting",waitReasonCode:"group_question_pending"}};
  });
  await pump.execute(failedQuestion.execution.recipientTaskId,async()=>({settlement:{status:"failed",lastErrorCode:"fixture_child_failure"}}));
  await service.reconcile(waitingFailure.task);
  assert.equal(repository.get(failureParent.taskId,{tenantScope:actor.tenantScope}).status,"queued","terminal child wakes the waiting parent");
  const failedParent=await pump.execute(failureParent.taskId,async ownership=>{
    const context=await contextResolver.resolve({task:ownership.task,actor}),tools=service.createToolExecutor({task:ownership.task,context});
    assert.equal((await tools.execute({name:"wait_group_answer",arguments:{questionId:failedQuestion.questionId}})).error,"group_consultation_failed");
    await assert.rejects(service.assertCompletion(ownership.task),{code:"group_question_pending"},"failed required consultation cannot become a successful delivery");
    return {settlement:{status:"blocked",lastErrorCode:"group_consultation_failed"}};
  });
  assert.equal(failedParent.task.status,"blocked");assert.equal(failedParent.task.lease,null);
  console.log("Group consultation lifecycle: canonical child, atomic/idempotent submit, minimal context, no recursion, released lease, answer return/consume, duplicate and revocation passed (synthetic authority test).");
} finally {pump.close();admissions.close();repository.close();await fs.rm(root,{recursive:true,force:true});}
