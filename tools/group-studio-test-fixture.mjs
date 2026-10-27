import { groupContentDigest } from "../server/agent-runtime/group-contracts-v1.mjs";

export const actor = {tenantScope:"tenant-alpha", actorIssuer:"fixture-sso", actorSubjectDigest:"a".repeat(64)};
export const otherActor = {...actor, actorSubjectDigest:"b".repeat(64)};
export const otherTenant = {...actor, tenantScope:"tenant-beta"};
export const budget = {maxSteps:8, maxParallel:2, maxRepairRounds:1, maxQuestions:4, maxTokens:4000, maxDurationMs:60000, maxCostMicros:50000};
export const ref = id => ({kind:"artifact_ref", refId:id});
export function goal(scope = actor) {
  return {contractVersion:"work-goal.v1", ...scope, goalId:"goal", revision:1, idempotencyKey:"goal-1", objectiveRef:ref("objective"), objectiveDigest:"c".repeat(64), phase:"adopted", budget:{...budget}, completionConditions:["document-reviewed.v1"], inputRefs:[]};
}
export function group(scope = actor) {
  return {contractVersion:"group-version.v1", ...scope, groupId:"group", version:1, idempotencyKey:"group-1", members:[
    {employeeId:"researcher", employeeVersion:"1.2.0", roleRef:ref("research-role"), coordinator:false},
    {employeeId:"editor", employeeVersion:"2.1.0", roleRef:ref("editor-role"), coordinator:true},
  ]};
}
export function step(id, employeeId="researcher", dependencies=[]) {
  return {contractVersion:"group-step.v1", stepId:id, employeeId, employeeVersion:employeeId==="researcher"?"1.2.0":"2.1.0", kind:employeeId==="researcher"?"delegate":"summary", instructionRef:ref(`instruction-${id}`), dependsOn:dependencies, optionalDependsOn:[], inputArtifactIds:[], inputRefIds:[], required:true, completionConditions:["document-reviewed.v1"], reworkOfStepId:null, round:0};
}
export function plan(scope = actor) {
  return {contractVersion:"group-plan.v1", ...scope, goalId:"goal", goalRevision:1, groupId:"group", groupVersion:1, planId:"plan", revision:1, instructionRevision:1, idempotencyKey:"plan-1", steps:[step("research"),step("summary","editor",["research"])], resourceScope:[], inputRefs:[], budget:{...budget}, completionConditions:["document-reviewed.v1"]};
}
export function run(scope = actor) {
  return {contractVersion:"group-run.v1", ...scope, runId:"run", goalId:"goal", goalRevision:1, groupId:"group", groupVersion:1, planId:"plan", planRevision:1, idempotencyKey:"run-1", casRevision:0, activation:"active", cancelRequested:false, parentTaskId:null, stepBindings:[]};
}
export function question(scope = actor) {
  return {contractVersion:"group-question.v1", ...scope, questionId:"question", runId:"run", planRevision:1, instructionRevision:1, senderStepId:"research", recipientKind:"employee", recipientEmployeeId:"editor", messageId:"message", replyTo:null, bodyRef:ref("question-body"), answerRef:null, contextArtifactIds:[], required:true, deadline:"2026-09-11T12:00:00.000Z", status:"open", casRevision:0};
}
export function seed(repository, scope = actor, customPlan = plan(scope)) {
  const groups = repository.groups;
  groups.createGoal(scope,goal(scope));
  groups.createGroupVersion(scope,group(scope));
  groups.createPlan(scope,customPlan);
  return groups.createRun(scope,run(scope));
}
export function submission(scope=actor, stepValue=plan(scope).steps[0], runValue=run(scope)) {
  const key = groupContentDigest({...scope,runId:runValue.runId,planId:runValue.planId,planRevision:runValue.planRevision,stepId:stepValue.stepId,round:stepValue.round});
  return {taskId:`group_task_${key}`, ...scope, employeeId:stepValue.employeeId, employeeVersion:stepValue.employeeVersion, sessionId:null, sourceSystemId:"group_studio", channelId:"desktop", taskType:"group_step", submissionScope:`group:${runValue.runId}`, idempotencyKey:key, inputDigest:groupContentDigest(stepValue), executionInputRef:stepValue.instructionRef, maxRecoveries:0, createdAt:"2026-09-11T00:00:00.000Z", availableAt:"2026-09-11T00:00:00.000Z"};
}
export function completeNext(repository, status="completed") {
  const task=repository.claimNext({tenantScope:actor.tenantScope,workerIdDigest:"d".repeat(64),now:new Date("2026-09-11T00:00:01.000Z")});
  if (!task) throw new Error("fixture_task_missing");
  repository.settleWithLease({tenantScope:task.tenantScope,taskId:task.taskId,leaseId:task.lease.leaseId,workerIdDigest:task.lease.workerIdDigest,fencingToken:task.lease.fencingToken,status,terminalEvidenceDigest:"e".repeat(64),now:new Date("2026-09-11T00:00:02.000Z")});
  return task;
}
