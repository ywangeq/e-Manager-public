import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { normalizeExecutionTaskSettlement } from "../server/agent-runtime/runtime-task-contract-v1.mjs";
import { createSqliteExecutionTaskRepository } from "../server/agent-runtime/sqlite-runtime-task-repository.mjs";
import { createRuntimeSafeActivityProjector } from "../server/agent-runtime/runtime-safe-activity-projector.mjs";
import { downgradeExecutionTaskEventsToV8 } from "./execution-task-schema-test-fixture.mjs";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "digital-workforce-execution-task-"));
const databasePath = path.join(tempRoot, "execution-tasks.sqlite");
const actorOne = digest("actor-one");
const actorTwo = digest("actor-two");
const workerOne = digest("worker-one");
const workerTwo = digest("worker-two");
const terminalEvidence = digest("terminal-evidence-a1");
const tenantScope = "tenant-internal";
const t0 = new Date("2026-08-07T01:00:00.000Z");

try {
  const repository = createSqliteExecutionTaskRepository({ databasePath });
  assert.equal(repository.contractVersion, "execution-task-repository.v1");
  assert.equal(repository.deploymentScope, "single_center");
  assert.equal(repository.distributedCoordination, false);
  assert.equal(repository.schemaVersion, 25);
  assert.deepEqual(normalizeExecutionTaskSettlement({
    status: "completed",
    terminalEvidenceDigest: terminalEvidence,
  }), {
    status: "completed",
    lastErrorCode: null,
    resultSummary: null,
    terminalEvidenceDigest: terminalEvidence,
  });
  assert.throws(() => normalizeExecutionTaskSettlement({
    status: "completed",
    unsupportedEvidence: terminalEvidence,
  }), (error) => error?.code === "execution_task_settlement_invalid");

  const a1 = submit(repository, {
    key: "desktop-request-a1",
    input: "input-a1",
    employeeId: "employee-a",
    actorSubjectDigest: actorOne,
    createdAt: t0,
  });
  assert.equal(a1.created, true);
  assert.equal(a1.task.status, "queued");
  assert.equal(a1.task.waitReasonCode, "awaiting_worker");
  assert.equal(a1.task.attemptCount, 0);
  assert.equal(a1.task.executionDeadlineAt, null, "queue wait must not consume the execution timeout budget");
  assert.equal(a1.task.providerTimeoutPolicy.contractVersion, "provider-timeout-policy.v1");
  assert.equal(a1.task.providerTimeoutPolicy.taskExecutionTotalMs, 30 * 60 * 1000);
  assert.deepEqual(a1.task.executionInputRef, {
    kind: "transcript_entry",
    refId: "entry_desktop-request-a1",
  });

  const duplicate = submit(repository, {
    key: "desktop-request-a1",
    input: "input-a1",
    employeeId: "employee-a",
    actorSubjectDigest: actorOne,
    createdAt: t0,
  });
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.task.taskId, a1.task.taskId);
  assert.equal(repository.list({ tenantScope }).length, 1);

  assert.throws(
    () => submit(repository, {
      key: "desktop-request-a1",
      input: "different-input",
      employeeId: "employee-a",
      actorSubjectDigest: actorOne,
      createdAt: t0,
    }),
    (error) => error?.code === "execution_task_idempotency_conflict",
  );
  assert.throws(
    () => submit(repository, {
      key: "desktop-request-a1",
      input: "input-a1",
      employeeId: "employee-b",
      actorSubjectDigest: actorTwo,
      submissionScope: `desktop:${actorOne}:employee-a`,
      createdAt: t0,
    }),
    (error) => error?.code === "execution_task_idempotency_conflict",
    "an idempotency replay cannot cross immutable actor or employee identity",
  );

  const otherTenantTask = submit(repository, {
    key: "desktop-request-a1",
    input: "input-a1",
    employeeId: "employee-a",
    actorSubjectDigest: actorOne,
    submissionScope: `desktop:${actorOne}:employee-a`,
    tenant: "tenant-other",
    createdAt: t0,
  });
  assert.equal(otherTenantTask.created, true);
  assert.equal(repository.list({ tenantScope: "tenant-other" }).length, 1);
  assert.equal(repository.get(a1.task.taskId, { tenantScope: "tenant-other" }), null);

  const secondHandle = createSqliteExecutionTaskRepository({ databasePath });
  const duplicateFromSecondProcess = submit(secondHandle, {
    key: "desktop-request-a1",
    input: "input-a1",
    employeeId: "employee-a",
    actorSubjectDigest: actorOne,
    createdAt: t0,
  });
  assert.equal(duplicateFromSecondProcess.created, false);
  assert.equal(duplicateFromSecondProcess.task.taskId, a1.task.taskId);

  const a2 = submit(repository, {
    key: "desktop-request-a2",
    input: "input-a2",
    employeeId: "employee-a",
    actorSubjectDigest: actorOne,
    createdAt: t0,
    channelId: "trigger",
  }).task;
  const b1 = submit(repository, {
    key: "feishu-event-b1",
    input: "input-b1",
    employeeId: "employee-b",
    actorSubjectDigest: actorTwo,
    createdAt: new Date(t0.getTime() + 2_000),
    channelId: "feishu",
  }).task;
  assert.equal(repository.list({ tenantScope, order: "recent" })[0].taskId, b1.taskId);
  assert.equal(repository.list({ tenantScope, order: "recent", limit: 1, offset: 1 })[0].taskId, a2.taskId);
  assert.throws(
    () => repository.list({ tenantScope, offset: -1 }),
    (error) => error?.code === "execution_task_integer_invalid",
  );
  assert.throws(
    () => repository.list({ tenantScope, order: "unbounded" }),
    (error) => error?.code === "execution_task_list_order_invalid",
  );

  const claimedA1 = repository.claimNext({
    tenantScope,
    workerIdDigest: workerOne,
    leaseDurationMs: 10_000,
    maxGlobalLeases: 2,
    maxActorLeases: 2,
    maxEmployeeLeases: 1,
    now: new Date(t0.getTime() + 3_000),
  });
  assert.equal(claimedA1.taskId, a1.task.taskId);
  assert.equal(claimedA1.attemptCount, 1);
  assert.equal(claimedA1.fencingToken, 1);
  assert.equal(claimedA1.lease.workerIdDigest, workerOne);
  assert.equal(
    claimedA1.executionDeadlineAt,
    new Date(t0.getTime() + 3_000 + claimedA1.providerTimeoutPolicy.taskExecutionTotalMs).toISOString(),
    "the first claim must freeze the total execution deadline",
  );
  assert.equal(repository.get(a2.taskId, { tenantScope }).waitReasonCode, "employee_capacity");

  const claimedB1 = secondHandle.claimNext({
    tenantScope,
    workerIdDigest: workerTwo,
    leaseDurationMs: 10_000,
    maxGlobalLeases: 2,
    maxActorLeases: 2,
    maxEmployeeLeases: 1,
    now: new Date(t0.getTime() + 3_000),
  });
  assert.equal(claimedB1.taskId, b1.taskId, "another employee may run while employee A is occupied");

  assert.equal(secondHandle.claimNext({
    tenantScope,
    workerIdDigest: workerTwo,
    maxGlobalLeases: 2,
    maxActorLeases: 2,
    maxEmployeeLeases: 1,
    now: new Date(t0.getTime() + 3_000),
  }), null, "global capacity is enforced in the claim transaction");
  assert.equal(repository.get(a2.taskId, { tenantScope }).waitReasonCode, "global_capacity");
  const primaryActivityProjector = createRuntimeSafeActivityProjector({ taskId: claimedA1.taskId });
  const emptyPrimaryActivities = primaryActivityProjector.snapshot([]);

  const firstRuntimeEvidence = repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimedA1.taskId,
    leaseId: claimedA1.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimedA1.fencingToken,
    evidence: runtimeEvidence({
      activitySnapshot: emptyPrimaryActivities,
      model: "runtime-model-2026-08",
      reasoningEffort: "medium",
      status: "model_request_started",
    }),
    now: new Date(t0.getTime() + 4_000),
  });
  assert.equal(firstRuntimeEvidence.model, "runtime-model-2026-08");
  assert.equal(firstRuntimeEvidence.requestCount, 1);
  assert.equal(secondHandle.get(claimedA1.taskId, { tenantScope }).runtimeEvidence.model,
    "runtime-model-2026-08", "runtime evidence must be visible from another repository handle");

  const primaryStarted = primaryActivityProjector.start({
    sequence: 1,
    toolCall: { name: "inspect_workspace_file" },
  });
  repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimedA1.taskId,
    leaseId: claimedA1.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimedA1.fencingToken,
    evidence: runtimeEvidence({
      activitySnapshot: primaryActivityProjector.snapshot([primaryStarted]),
      model: "runtime-model-2026-08",
      reasoningEffort: "medium",
      status: "tool_call_started",
      toolCallCount: 1,
    }),
    now: new Date(t0.getTime() + 4_250),
  });
  const primaryCompleted = primaryActivityProjector.finish({
    activity: primaryStarted,
    status: "completed",
    toolCall: { name: "inspect_workspace_file" },
  });

  const completedRuntimeEvidence = repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimedA1.taskId,
    leaseId: claimedA1.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimedA1.fencingToken,
    evidence: runtimeEvidence({
      activitySnapshot: primaryActivityProjector.snapshot([primaryCompleted]),
      model: "runtime-model-2026-08",
      reasoningEffort: "medium",
      requestCount: 2,
      requestMetrics: [{
        sequence: 1,
        status: "received",
        inputItemCount: 1,
        inputCharacterCount: 64,
        inputTokens: 20,
        cachedInputTokens: 12,
        outputTokens: 6,
        totalTokens: 26,
        durationMs: 120,
      }, {
        sequence: 2,
        status: "received",
        inputItemCount: 3,
        inputCharacterCount: 192,
        inputTokens: 22,
        cachedInputTokens: 15,
        outputTokens: 11,
        totalTokens: 33,
        durationMs: 180,
      }],
      status: "tool_call_completed",
      toolCallCount: 1,
      usage: { inputTokens: 42, outputTokens: 17, totalTokens: 59 },
    }),
    now: new Date(t0.getTime() + 4_500),
  });
  assert.deepEqual(completedRuntimeEvidence.usage, { inputTokens: 42, outputTokens: 17, totalTokens: 59 });
  assert.equal(completedRuntimeEvidence.requestMetrics.length, 2);
  assert.deepEqual(completedRuntimeEvidence.requestMetrics[1], {
    sequence: 2,
    status: "received",
    inputItemCount: 3,
    inputCharacterCount: 192,
    inputTokens: 22,
    cachedInputTokens: 15,
    outputTokens: 11,
    totalTokens: 33,
    durationMs: 180,
  });
  assert.equal(repository.list({ tenantScope }).find((task) => task.taskId === claimedA1.taskId)
    .runtimeEvidence.activitySnapshot.activities[0].activityId, primaryStarted.activityId);
  assert.throws(() => repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimedA1.taskId,
    leaseId: claimedA1.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimedA1.fencingToken,
    evidence: { ...runtimeEvidence({ activitySnapshot: emptyPrimaryActivities }), rawPrompt: "must-not-persist" },
    now: new Date(t0.getTime() + 4_600),
  }), (error) => error?.code === "runtime_evidence_invalid",
  "raw prompts and unapproved evidence fields must be rejected");

  const requestStartMetric = {
    sequence: 3, status: "started", startedAt: new Date(t0.getTime() + 4_700).toISOString(),
    inputItemCount: 1, inputCharacterCount: 64, inputTokens: null, cachedInputTokens: null,
    outputTokens: null, totalTokens: null, durationMs: 0,
  };
  const requestIdentity = { tenantScope, taskId: claimedA1.taskId, leaseId: claimedA1.lease.leaseId,
    workerIdDigest: workerOne, fencingToken: claimedA1.fencingToken, now: new Date(t0.getTime() + 4_700) };
  const { updatedAt: evidenceUpdatedAt, ...completedEvidenceInput } = completedRuntimeEvidence;
  const startedEvidence = { ...completedEvidenceInput, status: "model_request_started", requestCount: 3,
    requestMetrics: [...completedRuntimeEvidence.requestMetrics, requestStartMetric] };
  repository.recordRuntimeEvidenceWithLease({ ...requestIdentity, evidence: startedEvidence });
  assert.equal(secondHandle.get(claimedA1.taskId, { tenantScope }).runtimeEvidence.requestMetrics.at(-1).startedAt,
    requestStartMetric.startedAt, "call time persists before response and survives another database handle");
  assert.throws(() => repository.recordRuntimeEvidenceWithLease({ ...requestIdentity,
    evidence: { ...startedEvidence, requestMetrics: [...completedRuntimeEvidence.requestMetrics,
      { ...requestStartMetric, status: "received", startedAt: t0.toISOString() }] } }),
    (error) => error.code === "runtime_evidence_progress_conflict", "completion cannot change the call time");
  repository.recordRuntimeEvidenceWithLease({ ...requestIdentity, evidence: { ...startedEvidence,
    status: "model_response_received", requestMetrics: [...completedRuntimeEvidence.requestMetrics,
      { ...requestStartMetric, status: "received", inputTokens: 30, outputTokens: 5, totalTokens: 35, durationMs: 100 }] } });
  assert.equal(secondHandle.get(claimedA1.taskId, { tenantScope }).runtimeEvidence.requestMetrics.at(-1).inputTokens, 30);

  const renewedA1 = repository.renewLease({
    tenantScope,
    taskId: claimedA1.taskId,
    leaseId: claimedA1.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimedA1.fencingToken,
    leaseDurationMs: 20_000,
    now: new Date(t0.getTime() + 5_000),
  });
  assert.equal(renewedA1.lease.expiresAt, "2026-08-07T01:00:25.000Z");
  assert.equal(repository.renewLease({
    tenantScope,
    taskId: claimedA1.taskId,
    leaseId: claimedA1.lease.leaseId,
    workerIdDigest: workerTwo,
    fencingToken: claimedA1.fencingToken,
    now: new Date(t0.getTime() + 5_000),
  }), null, "a different Worker cannot renew the lease");

  const completedA1 = repository.settleWithLease({
    tenantScope,
    taskId: renewedA1.taskId,
    leaseId: renewedA1.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: renewedA1.fencingToken,
    status: "completed",
    resultSummary: "completed_without_external_write",
    terminalEvidenceDigest: terminalEvidence,
    now: new Date(t0.getTime() + 6_000),
  });
  assert.equal(completedA1.status, "completed");
  assert.equal(completedA1.lease, null);
  assert.equal(completedA1.terminalEvidenceDigest, terminalEvidence);
  assert.equal(completedA1.runtimeEvidence.model, "runtime-model-2026-08");
  assert.equal(repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimedA1.taskId,
    leaseId: claimedA1.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimedA1.fencingToken,
    evidence: runtimeEvidence({ activitySnapshot: emptyPrimaryActivities }),
    now: new Date(t0.getTime() + 6_100),
  }), null, "runtime evidence writes must stop after the lease settles");

  const claimedA2 = repository.claimNext({
    tenantScope,
    workerIdDigest: workerOne,
    leaseDurationMs: 5_000,
    maxGlobalLeases: 2,
    maxActorLeases: 2,
    maxEmployeeLeases: 1,
    now: new Date(t0.getTime() + 6_000),
  });
  assert.equal(claimedA2.taskId, a2.taskId, "employee A keeps FIFO after its prior task settles");
  assert.throws(() => repository.settleWithLease({
    tenantScope,
    taskId: claimedA2.taskId,
    leaseId: claimedA2.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimedA2.fencingToken,
    status: "completed",
    terminalEvidenceDigest: "not-a-digest",
    now: new Date(t0.getTime() + 6_500),
  }), (error) => error?.code === "execution_task_digest_invalid");
  assert.equal(repository.get(a2.taskId, { tenantScope }).terminalEvidenceDigest, null);

  const recovered = repository.reconcileExpiredLeases({
    tenantScope,
    now: new Date(t0.getTime() + 14_000),
  });
  assert.deepEqual(recovered, { examined: 2, requeued: 2, lost: 0, timedOut: 0 });
  assert.equal(repository.get(a2.taskId, { tenantScope }).status, "queued");
  assert.equal(repository.get(a2.taskId, { tenantScope }).recoveryCount, 1);

  const reclaimedA2 = secondHandle.claimNext({
    tenantScope,
    workerIdDigest: workerTwo,
    employeeId: "employee-a",
    leaseDurationMs: 5_000,
    now: new Date(t0.getTime() + 14_000),
  });
  assert.equal(reclaimedA2.executionDeadlineAt, claimedA2.executionDeadlineAt, "lease recovery must not extend the frozen execution deadline");
  assert.equal(reclaimedA2.taskId, a2.taskId);
  assert.equal(reclaimedA2.fencingToken, 2);
  assert.equal(reclaimedA2.attemptCount, 2);

  assert.equal(repository.settleWithLease({
    tenantScope,
    taskId: claimedA2.taskId,
    leaseId: claimedA2.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimedA2.fencingToken,
    status: "completed",
    terminalEvidenceDigest: digest("stale-worker-evidence"),
    now: new Date(t0.getTime() + 15_000),
  }), null, "the expired Worker is fenced after the task is reclaimed");
  assert.equal(repository.get(a2.taskId, { tenantScope }).status, "running");
  assert.equal(repository.get(a2.taskId, { tenantScope }).terminalEvidenceDigest, null,
    "a stale Worker cannot write terminal evidence");

  const completedA2 = secondHandle.settleWithLease({
    tenantScope,
    taskId: reclaimedA2.taskId,
    leaseId: reclaimedA2.lease.leaseId,
    workerIdDigest: workerTwo,
    fencingToken: reclaimedA2.fencingToken,
    status: "completed",
    now: new Date(t0.getTime() + 15_000),
  });
  assert.equal(completedA2.status, "completed");
  assert.equal(completedA2.terminalEvidenceDigest, null, "ordinary settlements remain compatible with null evidence");
  assert.deepEqual(repository.summarizeUsageByEmployee({ tenantScope, employeeId: "employee-a" }), [{
    employeeId: "employee-a",
    totalTasks: 2,
    completedTasks: 2,
    triggerCompletedTasks: 1,
    nonTriggerCompletedTasks: 1,
    updatedAt: completedA2.updatedAt,
  }], "canonical usage includes completed Trigger tasks without crossing tenant or employee scope");

  repository.close();
  secondHandle.close();

  const reopened = createSqliteExecutionTaskRepository({ databasePath });
  assert.equal(reopened.get(a1.task.taskId, { tenantScope }).status, "completed");
  assert.equal(reopened.get(a1.task.taskId, { tenantScope }).terminalEvidenceDigest, terminalEvidence);
  assert.equal(reopened.get(a2.taskId, { tenantScope }).status, "completed");
  assert.equal(reopened.get(a2.taskId, { tenantScope }).terminalEvidenceDigest, null);

  const lostCandidate = submit(reopened, {
    key: "desktop-request-lost",
    input: "recoverable-input",
    employeeId: "employee-c",
    actorSubjectDigest: actorOne,
    createdAt: new Date(t0.getTime() + 20_000),
    maxRecoveries: 0,
  }).task;
  const firstLostLease = reopened.claimNext({
    tenantScope,
    workerIdDigest: workerOne,
    employeeId: "employee-c",
    leaseDurationMs: 1_000,
    now: new Date(t0.getTime() + 20_000),
  });
  assert.equal(firstLostLease.taskId, lostCandidate.taskId);
  assert.deepEqual(
    reopened.reconcileExpiredLeases({ tenantScope, now: new Date(t0.getTime() + 22_000) }),
    { examined: 1, requeued: 0, lost: 1, timedOut: 0 },
  );
  assert.equal(reopened.get(lostCandidate.taskId, { tenantScope }).status, "lost");
  assert.equal(reopened.claimNext({
    tenantScope,
    workerIdDigest: workerTwo,
    employeeId: "employee-c",
    now: new Date(t0.getTime() + 23_000),
  }), null);

  assert.throws(
    () => submit(reopened, {
      key: "unsafe-input-ref",
      input: "unsafe",
      employeeId: "employee-d",
      actorSubjectDigest: actorOne,
      createdAt: t0,
      refId: "/Users/private/raw-message.txt",
    }),
    (error) => error?.code === "execution_task_token_invalid",
    "local paths cannot be persisted as execution input references",
  );
  reopened.close();

  const quotaRepository = createSqliteExecutionTaskRepository({ databasePath: ":memory:" });
  const actorD1 = submit(quotaRepository, {
    key: "actor-capacity-d1",
    input: "input-d1",
    employeeId: "employee-d",
    actorSubjectDigest: actorOne,
    createdAt: t0,
  }).task;
  const actorE1 = submit(quotaRepository, {
    key: "actor-capacity-e1",
    input: "input-e1",
    employeeId: "employee-e",
    actorSubjectDigest: actorOne,
    createdAt: t0,
  }).task;
  const actorE2 = submit(quotaRepository, {
    key: "actor-capacity-e2",
    input: "input-e2",
    employeeId: "employee-e",
    actorSubjectDigest: actorTwo,
    createdAt: t0,
  }).task;
  assert.equal(quotaRepository.claimNext({
    tenantScope,
    workerIdDigest: workerOne,
    employeeId: actorD1.employeeId,
    maxActorLeases: 1,
    now: t0,
  }).taskId, actorD1.taskId);
  assert.equal(quotaRepository.claimNext({
    tenantScope,
    workerIdDigest: workerTwo,
    employeeId: actorE1.employeeId,
    maxActorLeases: 1,
    now: t0,
  }), null);
  assert.equal(quotaRepository.get(actorE1.taskId, { tenantScope }).waitReasonCode, "actor_capacity");
  assert.equal(
    quotaRepository.get(actorE2.taskId, { tenantScope }).waitReasonCode,
    "employee_fifo",
    "a later task cannot bypass an actor-blocked head for the same employee",
  );
  quotaRepository.close();

  const waitReasonRepository = createSqliteExecutionTaskRepository({ databasePath: ":memory:" });
  const globalTasks = ["g1", "g2", "g3", "g4"].map((suffix, index) => submit(waitReasonRepository, {
    key: `global-${suffix}`,
    input: `global-input-${suffix}`,
    employeeId: `employee-${suffix}`,
    actorSubjectDigest: index % 2 === 0 ? actorOne : actorTwo,
    createdAt: t0,
  }).task);
  const globalLeaseOne = waitReasonRepository.claimNext({
    tenantScope,
    workerIdDigest: workerOne,
    employeeId: globalTasks[0].employeeId,
    maxGlobalLeases: 2,
    maxActorLeases: 4,
    now: t0,
  });
  waitReasonRepository.claimNext({
    tenantScope,
    workerIdDigest: workerTwo,
    employeeId: globalTasks[1].employeeId,
    maxGlobalLeases: 2,
    maxActorLeases: 4,
    now: t0,
  });
  assert.equal(waitReasonRepository.claimNext({
    tenantScope,
    workerIdDigest: workerOne,
    maxGlobalLeases: 2,
    maxActorLeases: 4,
    now: t0,
  }), null);
  assert.equal(
    waitReasonRepository.get(globalTasks[3].taskId, { tenantScope }).waitReasonCode,
    "global_capacity",
  );
  waitReasonRepository.settleWithLease({
    tenantScope,
    taskId: globalLeaseOne.taskId,
    leaseId: globalLeaseOne.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: globalLeaseOne.fencingToken,
    status: "completed",
    now: new Date(t0.getTime() + 1),
  });
  assert.equal(waitReasonRepository.claimNext({
    tenantScope,
    workerIdDigest: workerOne,
    maxGlobalLeases: 3,
    maxActorLeases: 4,
    now: new Date(t0.getTime() + 1),
  }).taskId, globalTasks[2].taskId);
  assert.equal(
    waitReasonRepository.get(globalTasks[3].taskId, { tenantScope }).waitReasonCode,
    "awaiting_worker",
    "wait reasons are recomputed after capacity changes",
  );
  waitReasonRepository.close();

  const cancellationRepository = createSqliteExecutionTaskRepository({ databasePath: ":memory:" });
  const queuedToCancel = submit(cancellationRepository, {
    key: "desktop-cancel-queued",
    input: "queued cancellation input",
    employeeId: "employee-cancel",
    actorSubjectDigest: actorOne,
    createdAt: t0,
  }).task;
  const canceledQueued = cancellationRepository.cancel({
    tenantScope,
    taskId: queuedToCancel.taskId,
    reasonCode: "operator_requested",
    now: new Date(t0.getTime() + 1),
  });
  assert.equal(canceledQueued.changed, true);
  assert.equal(canceledQueued.task.status, "canceled");
  assert.equal(cancellationRepository.claimNext({
    tenantScope,
    workerIdDigest: workerOne,
    employeeId: queuedToCancel.employeeId,
    now: new Date(t0.getTime() + 2),
  }), null, "a canceled queued task cannot be claimed");

  const runningToCancel = submit(cancellationRepository, {
    key: "desktop-cancel-running",
    input: "running cancellation input",
    employeeId: "employee-cancel-running",
    actorSubjectDigest: actorOne,
    createdAt: t0,
  }).task;
  const canceledLease = cancellationRepository.claimNext({
    tenantScope,
    workerIdDigest: workerOne,
    employeeId: runningToCancel.employeeId,
    now: t0,
  });
  const canceledRunning = cancellationRepository.cancel({
    tenantScope,
    taskId: runningToCancel.taskId,
    reasonCode: "operator_requested",
    now: new Date(t0.getTime() + 1),
  });
  assert.equal(canceledRunning.task.status, "canceled");
  assert(canceledRunning.task.fencingToken > canceledLease.fencingToken);
  assert.equal(cancellationRepository.settleWithLease({
    tenantScope,
    taskId: canceledLease.taskId,
    leaseId: canceledLease.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: canceledLease.fencingToken,
    status: "completed",
    now: new Date(t0.getTime() + 2),
  }), null, "Desktop cancellation fences a late Worker settlement");
  assert.equal(cancellationRepository.cancel({
    tenantScope,
    taskId: runningToCancel.taskId,
    now: new Date(t0.getTime() + 3),
  }).reason, "not_cancelable");
  cancellationRepository.close();

  const evidenceStatusRepository = createSqliteExecutionTaskRepository({ databasePath: ":memory:" });
  for (const status of ["completed", "failed", "blocked", "timed_out"]) {
    const task = submit(evidenceStatusRepository, {
      key: `terminal-evidence-${status}`,
      input: `terminal evidence ${status}`,
      employeeId: `employee-terminal-${status}`,
      actorSubjectDigest: actorOne,
      createdAt: t0,
    }).task;
    const claim = evidenceStatusRepository.claimNext({
      tenantScope,
      employeeId: task.employeeId,
      workerIdDigest: workerOne,
      now: t0,
    });
    const evidence = digest(`terminal-evidence:${status}`);
    const settled = evidenceStatusRepository.settleWithLease({
      tenantScope,
      taskId: task.taskId,
      leaseId: claim.lease.leaseId,
      workerIdDigest: workerOne,
      fencingToken: claim.fencingToken,
      status,
      terminalEvidenceDigest: evidence,
      now: new Date(t0.getTime() + 1),
    });
    assert.equal(settled.status, status);
    assert.equal(settled.terminalEvidenceDigest, evidence);
  }
  evidenceStatusRepository.close();

  const migrationPath = path.join(tempRoot, "execution-tasks-v5.sqlite");
  const preMigration = createSqliteExecutionTaskRepository({ databasePath: migrationPath });
  const legacyTask = submit(preMigration, {
    key: "legacy-v5-terminal",
    input: "legacy v5 terminal",
    employeeId: "employee-legacy-v5",
    actorSubjectDigest: actorOne,
    createdAt: t0,
  }).task;
  const legacyClaim = preMigration.claimNext({
    tenantScope,
    employeeId: legacyTask.employeeId,
    workerIdDigest: workerOne,
    now: t0,
  });
  preMigration.settleWithLease({
    tenantScope,
    taskId: legacyTask.taskId,
    leaseId: legacyClaim.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: legacyClaim.fencingToken,
    status: "completed",
    now: new Date(t0.getTime() + 1),
  });
  preMigration.close();
  const downgrade = new DatabaseSync(migrationPath);
  downgradeExecutionTaskEventsToV8(downgrade);
  downgrade.exec(`
    DROP INDEX execution_tasks_queue_order_idx;
    ALTER TABLE execution_tasks DROP COLUMN queue_order;
    DROP TABLE execution_task_runtime_tool_efficiency;
    DROP TABLE execution_task_runtime_provenance;
    DROP INDEX execution_task_runtime_activities_order_idx;
    DROP TABLE execution_task_runtime_activities;
    DROP INDEX execution_task_artifacts_object_expiry_v11_idx;
    DROP INDEX execution_reusable_artifact_grants_expiry_v11_idx;
    DROP INDEX execution_reusable_artifact_grants_source_expiry_v11_idx;
    DROP TABLE execution_artifact_ref_retirements;
    DROP TABLE execution_artifact_object_lifecycle;
    DROP TABLE execution_reusable_artifact_grants;
    DROP TABLE execution_task_artifacts;
    DROP TABLE execution_artifact_objects;
    DROP TABLE execution_task_runtime_evidence;
    DROP TABLE execution_provider_attempt_receipts;
    DROP TABLE execution_desktop_sandbox_dispatch_attempts;
    ALTER TABLE execution_tasks DROP COLUMN terminal_evidence_digest;
    DROP TABLE IF EXISTS group_step_bindings;
    DROP TABLE IF EXISTS group_history_deleted;
    DROP TABLE IF EXISTS group_metadata;
    DROP TABLE IF EXISTS personal_automation_notifications; DROP TABLE IF EXISTS personal_automation_runs; DROP TABLE IF EXISTS personal_automations; UPDATE execution_task_schema SET version = 5 WHERE singleton = 1;
  `);
  downgrade.close();
  const migrated = createSqliteExecutionTaskRepository({ databasePath: migrationPath });
  assert.equal(migrated.schemaVersion, 25);
  assert.equal(migrated.get(legacyTask.taskId, { tenantScope }).terminalEvidenceDigest, null,
    "v5 terminal history must not receive fabricated evidence");
  assert.equal(migrated.get(legacyTask.taskId, { tenantScope }).runtimeEvidence, null,
    "legacy history must remain explicitly unknown instead of receiving fabricated runtime evidence");
  migrated.close();
  const migratedDatabase = new DatabaseSync(migrationPath);
  assert.equal(migratedDatabase.prepare("SELECT version FROM execution_task_schema WHERE singleton=1").get().version, 25);
  assert.equal(migratedDatabase.prepare("SELECT terminal_evidence_digest FROM execution_tasks WHERE task_id=?")
    .get(legacyTask.taskId).terminal_evidence_digest, null);
  migratedDatabase.close();
  const migrationReopened = createSqliteExecutionTaskRepository({ databasePath: migrationPath });
  assert.equal(migrationReopened.get(legacyTask.taskId, { tenantScope }).terminalEvidenceDigest, null);
  migrationReopened.close();

  testSafeActivityEvidencePersistence(tempRoot);
  testProviderDiagnosticPersistence(tempRoot);
  testPreModelActivityPersistence(tempRoot);
  testLegacyRuntimeEvidenceMigration(tempRoot);

  const weakSchemaPath = path.join(tempRoot, "execution-tasks-v6-weak-check.sqlite");
  fs.copyFileSync(migrationPath, weakSchemaPath);
  const weakSchema = new DatabaseSync(weakSchemaPath);
  const executionTasksSql = weakSchema.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'execution_tasks'
  `).get().sql;
  const weakenedSql = executionTasksSql.replace(
    /terminal_evidence_digest TEXT\s+CHECK\s*\(\s*terminal_evidence_digest IS NULL OR\s*\(length\(terminal_evidence_digest\) = 64 AND terminal_evidence_digest NOT GLOB '\*\[\^a-f0-9\]\*'\)\s*\)/,
    "terminal_evidence_digest TEXT",
  );
  assert.notEqual(weakenedSql, executionTasksSql);
  if (typeof weakSchema.enableDefensive === "function") weakSchema.enableDefensive(false);
  weakSchema.exec("PRAGMA writable_schema = ON");
  weakSchema.prepare("UPDATE sqlite_master SET sql = ? WHERE type = 'table' AND name = 'execution_tasks'")
    .run(weakenedSql);
  weakSchema.exec("PRAGMA writable_schema = OFF");
  if (typeof weakSchema.enableDefensive === "function") weakSchema.enableDefensive(true);
  weakSchema.close();
  assert.throws(() => createSqliteExecutionTaskRepository({ databasePath: weakSchemaPath }),
    (error) => error?.code === "execution_task_schema_unsupported");
  console.log("execution task SQLite repository tests passed");
} finally {
  fs.rmSync(tempRoot, { force: true, recursive: true });
}

function submit(repository, {
  key,
  input,
  employeeId,
  actorSubjectDigest,
  createdAt,
  channelId = "desktop",
  maxRecoveries = 2,
  refId = `entry_${key}`,
  submissionScope = `${channelId}:${actorSubjectDigest}:${employeeId}`,
  tenant = tenantScope,
}) {
  return repository.submitOrGet({
    tenantScope: tenant,
    actorIssuer: "fortress-sso",
    actorSubjectDigest,
    employeeId,
    employeeVersion: "v1",
    sessionId: `session_${employeeId}`,
    sourceSystemId: "digital-center",
    channelId,
    taskType: "agent_turn",
    submissionScope,
    idempotencyKey: key,
    inputDigest: digest(input),
    executionInputRef: {
      kind: "transcript_entry",
      refId,
    },
    maxRecoveries,
    createdAt,
  }, { now: createdAt });
}

function runtimeEvidence({
  activitySnapshot,
  blockedReason = "",
  model = "runtime-model-a",
  providerDiagnostic,
  requestMetrics,
  reasoningEffort = "high",
  requestCount = 1,
  status = "model_request_started",
  toolCallCount = 0,
  usage = { inputTokens: null, outputTokens: null, totalTokens: null },
} = {}) {
  return {
    contractVersion: "agent-runtime-evidence.v1",
    status,
    realModelRequested: true,
    provider: "managed-provider",
    model,
    reasoningEffort,
    adapter: "responses_api_tool_loop",
    requestCount,
    toolCallCount,
    activitySnapshot,
    usage,
    blockedReason,
    ...(requestMetrics ? { requestMetrics } : {}),
    ...(providerDiagnostic ? { providerDiagnostic } : {}),
  };
}

function testSafeActivityEvidencePersistence(root) {
  const safeDatabasePath = path.join(root, "execution-task-safe-activities.sqlite");
  const repository = createSqliteExecutionTaskRepository({ databasePath: safeDatabasePath });
  const submitted = submit(repository, {
    key: "safe-activity-task",
    input: "safe-activity-input",
    employeeId: "employee-safe-activity",
    actorSubjectDigest: actorOne,
    createdAt: t0,
  }).task;
  const claimed = repository.claimNext({
    tenantScope,
    workerIdDigest: workerOne,
    leaseDurationMs: 60_000,
    now: new Date(t0.getTime() + 1_000),
  });
  assert.equal(claimed.taskId, submitted.taskId);
  const projector = createRuntimeSafeActivityProjector({ taskId: claimed.taskId });
  const beforeTask = taskAuthoritySnapshot(repository.get(claimed.taskId, { tenantScope }));
  const beforeEvents = repository.listEvents({ tenantScope, taskId: claimed.taskId, afterSeq: 0, limit: 200 }).events;

  const firstStarted = projector.start({ sequence: 1, toolCall: { name: "read_workspace_text" } });
  const prematureCompleted = projector.finish({ activity: firstStarted, status: "completed", toolCall: { name: "read_workspace_text" } });
  assert.throws(() => repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimed.taskId,
    leaseId: claimed.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimed.fencingToken,
    evidence: safeRuntimeEvidence({
      activitySnapshot: projector.snapshot([prematureCompleted]),
      status: "tool_call_completed",
      toolCallCount: 1,
    }),
    now: new Date(t0.getTime() + 1_500),
  }), (error) => error?.code === "runtime_safe_activity_progress_conflict",
  "a terminal safe activity cannot be inserted without its persisted started state");
  repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimed.taskId,
    leaseId: claimed.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimed.fencingToken,
    evidence: safeRuntimeEvidence({
      activitySnapshot: projector.snapshot([firstStarted]),
      status: "tool_call_started",
      toolCallCount: 1,
    }),
    now: new Date(t0.getTime() + 2_000),
  });
  const firstCompleted = projector.finish({ activity: firstStarted, status: "completed", toolCall: { name: "read_workspace_text" } });
  repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimed.taskId,
    leaseId: claimed.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimed.fencingToken,
    evidence: safeRuntimeEvidence({
      activitySnapshot: projector.snapshot([firstCompleted]),
      status: "tool_call_completed",
      toolCallCount: 1,
    }),
    now: new Date(t0.getTime() + 3_000),
  });
  const poisonToolCall = {
    name: "provider__raw-command-private-tool",
    arguments: {
      prompt: "raw prompt must not persist",
      targetPayload: "private target payload",
      fileName: "private.txt",
      path: "/private/host/path",
      command: "private-command",
      argv: ["--secret"],
      cwd: "/private/cwd",
      env: { TOKEN: "credential" },
      stdout: "private stdout",
      stderr: "private stderr",
    },
  };
  const secondStarted = projector.start({ sequence: 2, toolCall: poisonToolCall });
  repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimed.taskId,
    leaseId: claimed.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimed.fencingToken,
    evidence: safeRuntimeEvidence({
      activitySnapshot: projector.snapshot([firstCompleted, secondStarted]),
      requestCount: 2,
      status: "tool_call_started",
      toolCallCount: 2,
    }),
    now: new Date(t0.getTime() + 3_500),
  });
  const secondBlocked = projector.finish({ activity: secondStarted, status: "blocked", toolCall: poisonToolCall });
  const finalEvidence = repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimed.taskId,
    leaseId: claimed.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimed.fencingToken,
    evidence: safeRuntimeEvidence({
      activitySnapshot: projector.snapshot([firstCompleted, secondBlocked]),
      requestCount: 2,
      status: "tool_call_completed",
      toolCallCount: 2,
    }),
    now: new Date(t0.getTime() + 4_000),
  });
  assert.equal(finalEvidence.activitySnapshot.activities[0].activityId, firstStarted.activityId);
  assert.notEqual(finalEvidence.activitySnapshot.activities[0].activityId, finalEvidence.activitySnapshot.activities[1].activityId);
  assert.deepEqual(finalEvidence.activitySnapshot.activities.map((activity) => activity.status), ["completed", "blocked"]);

  assert.throws(() => repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimed.taskId,
    leaseId: claimed.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimed.fencingToken,
    evidence: safeRuntimeEvidence({
      activitySnapshot: projector.snapshot([firstCompleted, { ...secondBlocked, status: "failed" }]),
      requestCount: 2,
      status: "tool_call_completed",
      toolCallCount: 2,
    }),
    now: new Date(t0.getTime() + 4_100),
  }), (error) => error?.code === "runtime_safe_activity_status_conflict",
  "terminal activity status cannot converge twice");
  assert.throws(() => repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimed.taskId,
    leaseId: claimed.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimed.fencingToken,
    evidence: safeRuntimeEvidence({
      activitySnapshot: projector.snapshot([{ ...firstCompleted, subjectId: "drifted-tool" }, secondBlocked]),
      requestCount: 2,
      status: "tool_call_completed",
      toolCallCount: 2,
    }),
    now: new Date(t0.getTime() + 4_200),
  }), (error) => error?.code === "runtime_safe_activity_identity_conflict",
  "canonical activity identity cannot drift");

  const afterTask = taskAuthoritySnapshot(repository.get(claimed.taskId, { tenantScope }));
  const afterEvents = repository.listEvents({ tenantScope, taskId: claimed.taskId, afterSeq: 0, limit: 200 }).events;
  assert.deepEqual(afterTask, beforeTask,
    "runtime activity writes cannot change task status, revision, terminal evidence, task update time, or event sequence");
  assert.deepEqual(afterEvents, beforeEvents, "runtime activity writes cannot append or rewrite task events");

  const secondHandle = createSqliteExecutionTaskRepository({ databasePath: safeDatabasePath });
  assert.deepEqual(
    secondHandle.get(claimed.taskId, { tenantScope }).runtimeEvidence.activitySnapshot,
    finalEvidence.activitySnapshot,
    "another repository handle must read the same canonical activity identity and status",
  );
  secondHandle.close();
  repository.close();

  const rawDatabase = new DatabaseSync(safeDatabasePath);
  const storedPayload = rawDatabase.prepare(`
    SELECT contract_version, tool_calls_json FROM execution_task_runtime_evidence
    WHERE tenant_scope = ? AND task_id = ?
  `).get(tenantScope, claimed.taskId);
  assert.equal(storedPayload.contract_version, "agent-runtime-evidence.v1",
    "schema v12 keeps historical model evidence on the physical v1 row contract");
  assert.deepEqual(JSON.parse(storedPayload.tool_calls_json), [],
    "schema v12 no longer overloads the legacy Tool-call JSON column");
  const storedActivities = rawDatabase.prepare(`
    SELECT activity_id, sequence, kind, subject_id, display_name, action_code,
      operation_code, status
    FROM execution_task_runtime_activities
    WHERE tenant_scope = ? AND task_id = ?
    ORDER BY sequence
  `).all(tenantScope, claimed.taskId);
  assert.equal(storedActivities.length, 2);
  assert.doesNotMatch(JSON.stringify(storedActivities),
    /provider__raw|raw prompt|target payload|private\.txt|private\/host|private-command|argv|private\/cwd|TOKEN|credential|stdout|stderr/,
    "SQLite activity rows must not retain Provider names, parameters, payloads, files, paths, commands, environment, output, or credentials");
  rawDatabase.close();

  const reopened = createSqliteExecutionTaskRepository({ databasePath: safeDatabasePath });
  assert.deepEqual(reopened.get(claimed.taskId, { tenantScope }).runtimeEvidence.activitySnapshot, finalEvidence.activitySnapshot,
    "SQLite reopen must preserve activity ids, sequences, ordering, and terminal statuses");
  reopened.close();
}

function testProviderDiagnosticPersistence(root) {
  const diagnosticsDatabasePath = path.join(root, "execution-task-provider-diagnostics.sqlite");
  const repository = createSqliteExecutionTaskRepository({ databasePath: diagnosticsDatabasePath });
  const submitted = submit(repository, {
    key: "provider-diagnostic-task",
    input: "provider-diagnostic-input",
    employeeId: "employee-provider-diagnostic",
    actorSubjectDigest: actorOne,
    createdAt: t0,
  }).task;
  const claimed = repository.claimNext({
    tenantScope,
    workerIdDigest: workerOne,
    leaseDurationMs: 60_000,
    now: new Date(t0.getTime() + 1_000),
  });
  const projector = createRuntimeSafeActivityProjector({ taskId: claimed.taskId });
  const evidence = repository.recordRuntimeEvidenceWithLease({
    tenantScope,
    taskId: claimed.taskId,
    leaseId: claimed.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimed.fencingToken,
    evidence: runtimeEvidence({
      activitySnapshot: projector.snapshot([]),
      blockedReason: "model_request_invalid",
      providerDiagnostic: {
        contractVersion: "provider-runtime-diagnostic.v1",
        category: "http_error",
        httpStatus: 422,
        safeReasonCode: "http_422_request_rejected",
        retryable: false,
        phase: "request",
        attempt: 2,
        durationMs: 321,
        rawProviderBody: "private prompt secret upstream body",
      },
      status: "model_request_failed",
    }),
    now: new Date(t0.getTime() + 2_000),
  });
  assert.deepEqual(evidence.providerDiagnostic, {
    contractVersion: "provider-runtime-diagnostic.v1",
    category: "http_error",
    httpStatus: 422,
    safeReasonCode: "http_422_request_rejected",
    retryable: false,
        phase: "request",
        attempt: 2,
        durationMs: 321,
  });
  repository.close();

  const rawDatabase = new DatabaseSync(diagnosticsDatabasePath);
  const stored = rawDatabase.prepare(`
    SELECT provider_diagnostic_json FROM execution_task_runtime_evidence
    WHERE tenant_scope = ? AND task_id = ?
  `).get(tenantScope, claimed.taskId);
  assert.deepEqual(JSON.parse(stored.provider_diagnostic_json), evidence.providerDiagnostic);
  assert.doesNotMatch(stored.provider_diagnostic_json, /rawProviderBody|private|prompt|secret|upstream/i,
    "Provider diagnostics must not persist raw upstream request or response material");
  rawDatabase.close();

  const reopened = createSqliteExecutionTaskRepository({ databasePath: diagnosticsDatabasePath });
  assert.deepEqual(
    reopened.get(claimed.taskId, { tenantScope }).runtimeEvidence.providerDiagnostic,
    evidence.providerDiagnostic,
    "SQLite reopen must preserve only the safe Provider diagnostic projection",
  );
  reopened.close();
}

function testPreModelActivityPersistence(root) {
  const activityDatabasePath = path.join(root, "execution-task-pre-model-activity.sqlite");
  const repository = createSqliteExecutionTaskRepository({ databasePath: activityDatabasePath });
  const submitted = submit(repository, {
    key: "pre-model-activity-task",
    input: "pre-model-activity-input",
    employeeId: "employee-pre-model-activity",
    actorSubjectDigest: actorOne,
    createdAt: t0,
  }).task;
  const claimed = repository.claimNext({
    tenantScope,
    employeeId: submitted.employeeId,
    workerIdDigest: workerOne,
    leaseDurationMs: 60_000,
    now: new Date(t0.getTime() + 1_000),
  });
  const projector = createRuntimeSafeActivityProjector({ taskId: claimed.taskId });
  const beforeTask = taskAuthoritySnapshot(repository.get(claimed.taskId, { tenantScope }));
  const beforeEvents = repository.listEvents({ tenantScope, taskId: claimed.taskId, afterSeq: 0, limit: 200 }).events;
  const started = projector.start({ sequence: 1, toolCall: { name: "read_workspace_text" } });
  const startedState = repository.recordRuntimeActivityWithLease({
    tenantScope,
    taskId: claimed.taskId,
    leaseId: claimed.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimed.fencingToken,
    activitySnapshot: projector.snapshot([started]),
    now: new Date(t0.getTime() + 2_000),
  });
  assert.equal(startedState.activitySnapshot.activities[0].status, "started");
  assert.equal(repository.get(claimed.taskId, { tenantScope }).runtimeEvidence, null,
    "a pre-model Tool activity must not fabricate model runtime evidence");
  const completed = projector.finish({
    activity: started,
    status: "completed",
    toolCall: { name: "read_workspace_text" },
  });
  const completedState = repository.recordRuntimeActivityWithLease({
    tenantScope,
    taskId: claimed.taskId,
    leaseId: claimed.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimed.fencingToken,
    activitySnapshot: projector.snapshot([completed]),
    now: new Date(t0.getTime() + 3_000),
  });
  assert.equal(completedState.activitySnapshot.activities[0].activityId, started.activityId);
  assert.equal(completedState.activitySnapshot.activities[0].sequence, started.sequence);
  assert.equal(completedState.activitySnapshot.activities[0].status, "completed");
  assert.deepEqual(taskAuthoritySnapshot(repository.get(claimed.taskId, { tenantScope })), beforeTask);
  assert.deepEqual(
    repository.listEvents({ tenantScope, taskId: claimed.taskId, afterSeq: 0, limit: 200 }).events,
    beforeEvents,
    "standalone activity writes must not append task events",
  );
  assert.throws(() => repository.recordRuntimeActivityWithLease({
    tenantScope,
    taskId: claimed.taskId,
    leaseId: claimed.lease.leaseId,
    workerIdDigest: workerOne,
    fencingToken: claimed.fencingToken,
    activitySnapshot: projector.snapshot([{ ...completed, status: "failed" }]),
    now: new Date(t0.getTime() + 3_100),
  }), (error) => error?.code === "runtime_safe_activity_status_conflict");
  repository.close();
  const reopened = createSqliteExecutionTaskRepository({ databasePath: activityDatabasePath });
  const replayed = reopened.get(claimed.taskId, { tenantScope });
  assert.equal(replayed.runtimeEvidence, null);
  assert.deepEqual(replayed.activitySnapshot, completedState.activitySnapshot,
    "SQLite reopen must replay a pre-model confirmed Tool identity without evidence or event guesses");
  reopened.close();
}

function testLegacyRuntimeEvidenceMigration(root) {
  const legacyDatabasePath = path.join(root, "execution-task-legacy-activity-v11.sqlite");
  const repository = createSqliteExecutionTaskRepository({ databasePath: legacyDatabasePath });
  const submitted = submit(repository, {
    key: "legacy-runtime-activity-task",
    input: "legacy-runtime-activity-input",
    employeeId: "employee-legacy-runtime-activity",
    actorSubjectDigest: actorOne,
    createdAt: t0,
  }).task;
  repository.close();
  const rawDatabase = new DatabaseSync(legacyDatabasePath);
  rawDatabase.exec(`
    DROP INDEX execution_tasks_queue_order_idx;
    ALTER TABLE execution_tasks DROP COLUMN queue_order;
    DROP TABLE execution_task_runtime_tool_efficiency;
    DROP TABLE execution_task_runtime_provenance;
    DROP INDEX execution_task_runtime_activities_order_idx;
    DROP TABLE execution_task_runtime_activities;
    DROP TABLE execution_desktop_sandbox_dispatch_attempts;
    ALTER TABLE execution_task_runtime_evidence DROP COLUMN request_metrics_json;
    ALTER TABLE execution_task_runtime_evidence DROP COLUMN provider_diagnostic_json;
    DROP TABLE IF EXISTS group_step_bindings;
    DROP TABLE IF EXISTS group_history_deleted;
    DROP TABLE IF EXISTS group_metadata;
    DROP TABLE IF EXISTS personal_automation_notifications; DROP TABLE IF EXISTS personal_automation_runs; DROP TABLE IF EXISTS personal_automations; UPDATE execution_task_schema SET version = 11 WHERE singleton = 1;
  `);
  rawDatabase.prepare(`
    INSERT INTO execution_task_runtime_evidence (
      tenant_scope, task_id, contract_version, status, real_model_requested,
      provider, model, reasoning_effort, adapter, request_count, tool_call_count,
      tool_calls_json, input_tokens, output_tokens, total_tokens, blocked_reason, updated_at
    ) VALUES (?, ?, 'agent-runtime-evidence.v1', 'tool_call_completed', 1,
      'managed-provider', 'legacy-model', 'medium', 'responses_api_tool_loop', 1, 2,
      ?, 3, 2, 5, '', ?)
  `).run(
    tenantScope,
    submitted.taskId,
    JSON.stringify([{
      sequence: 1,
      name: "provider__private-command-private-tool",
      skillId: "legacy-unproven-skill",
      status: "completed",
    }]),
    new Date(t0.getTime() + 2_000).toISOString(),
  );
  rawDatabase.close();

  const migrated = createSqliteExecutionTaskRepository({ databasePath: legacyDatabasePath });
  assert.equal(migrated.schemaVersion, 25);
  const activity = migrated.get(submitted.taskId, { tenantScope }).activitySnapshot.activities[0];
  assert.deepEqual({
    kind: activity.kind,
    subjectId: activity.subjectId,
    displayName: activity.displayName,
    actionCode: activity.actionCode,
    status: activity.status,
  }, {
    kind: "tool",
    subjectId: "declared-tool",
    displayName: "执行已声明 Tool",
    actionCode: "tool.execute",
    status: "completed",
  });
  migrated.close();
  const checked = new DatabaseSync(legacyDatabasePath);
  const payload = checked.prepare(`
    SELECT tool_calls_json FROM execution_task_runtime_evidence
    WHERE tenant_scope = ? AND task_id = ?
  `).get(tenantScope, submitted.taskId).tool_calls_json;
  const safeRows = JSON.stringify(checked.prepare(`
    SELECT * FROM execution_task_runtime_activities
    WHERE tenant_scope = ? AND task_id = ?
  `).all(tenantScope, submitted.taskId));
  assert.equal(payload, "[]", "v11 migration must remove raw legacy Tool names from the overloaded JSON column");
  assert.doesNotMatch(safeRows, /provider__private|private-command|legacy-unproven-skill/);
  checked.close();
}

function safeRuntimeEvidence({
  activitySnapshot,
  requestCount = 1,
  status = "model_request_started",
  toolCallCount = 0,
} = {}) {
  return {
    contractVersion: "agent-runtime-evidence.v1",
    status,
    realModelRequested: true,
    provider: "managed-provider",
    model: "runtime-model-safe-activity",
    reasoningEffort: "high",
    adapter: "responses_api_tool_loop",
    requestCount,
    toolCallCount,
    activitySnapshot,
    usage: { inputTokens: null, outputTokens: null, totalTokens: null },
    blockedReason: "",
  };
}

function taskAuthoritySnapshot(task) {
  return {
    status: task.status,
    revision: task.revision,
    latestEventSeq: task.latestEventSeq,
    terminalEvidenceDigest: task.terminalEvidenceDigest,
    updatedAt: task.updatedAt,
  };
}

function digest(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}
