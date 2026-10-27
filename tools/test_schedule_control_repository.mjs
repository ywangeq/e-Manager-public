import { restorePreManualScheduleTables } from "./schedule-manual-migration-test-fixture.mjs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createSqliteScheduleControlRepository as createRawSqliteScheduleControlRepository,
  projectScheduleRunTerminalEvidence,
} from "../server/agent-runtime/sqlite-schedule-control-repository.mjs";
import {
  createScheduleActivationSnapshot,
  createScheduleActivationSnapshotV2,
} from "../server/agent-runtime/schedule-activation-snapshot.mjs";
import {
  createScheduleBusinessOwnerAcceptanceCandidate,
  createScheduleBusinessOwnerAcceptanceCandidateV2,
  createScheduleBusinessOwnerAcceptanceRevision,
  createScheduleBusinessOwnerAcceptanceRevisionV2,
  projectScheduleBusinessOwnerAcceptanceProofV2,
} from "../server/agent-runtime/schedule-business-owner-acceptance.mjs";
import { createScheduleResultContract } from "../server/agent-runtime/schedule-result-contract.mjs";
import {
  createScheduleResultAlertContract,
  createScheduleResultProcessingAuthority,
  createScheduleResultProcessingBinding,
  createScheduleResultRetentionDefinition,
} from "../server/agent-runtime/schedule-result-processing-contract.mjs";
import { normalizeScheduleTaskExecutionDefinition } from "../server/agent-runtime/schedule-task-execution-definition.mjs";
import { scheduleTriggerSlotDigest } from "../server/agent-runtime/schedule-trigger-service.mjs";

const activationAcceptanceFixtures = new Map();
const processingAuthorityFixtures = new Map();
const taskExecutionDefinitionFixtures = new Map();
const acceptanceVersions = new Map();

function createSqliteScheduleControlRepository(options = {}) {
  let fixtureNow = "2026-08-09T00:00:00.000Z";
  const repositoryValue = createRawSqliteScheduleControlRepository({
    ...options,
    now: options.now || (() => fixtureNow),
    resolveProcessingAuthority: options.resolveProcessingAuthority || ((request) =>
      processingAuthorityFixtures.get(`${request.tenantScope}:${request.processingAuthorityDigest}`) || null),
    resolveTaskExecutionDefinition: options.resolveTaskExecutionDefinition || ((request) =>
      taskExecutionDefinitionFixtures.get(`${request.tenantScope}:${request.executionContractDigest}`) || null),
  });
  return Object.freeze({
    ...repositoryValue,
    activate(input = {}) {
      const acceptance = activationAcceptanceFixtures.get(input.activationSnapshot?.snapshotDigest);
      let activationInput = input;
      if (acceptance) {
        fixtureNow = input.activationSnapshot.createdAt;
        let currentControl = repositoryValue.getControl(acceptance.candidate);
        if (!currentControl) {
          currentControl = repositoryValue.initializeRegisteredControl({
            tenantScope: input.activationSnapshot.tenantScope,
            employeeId: input.activationSnapshot.employeeId,
            scheduleId: input.activationSnapshot.scheduleId,
            expectedControlVersion: 0,
            registrationVersion: input.activationSnapshot.registrationVersion,
            scheduleVersion: input.activationSnapshot.scheduleVersion,
            schedulePolicyDigest: input.activationSnapshot.schedulePolicyDigest,
            executionContractDigest: input.activationSnapshot.executionContractDigest,
            maxConcurrentRuns: input.activationSnapshot.maxConcurrentRuns,
            overlapWindowMinutes: input.activationSnapshot.overlapWindowMinutes,
            initializedAt: input.activationSnapshot.createdAt,
          });
          activationInput = { ...input, expectedControlVersion: currentControl.controlVersion };
        }
        const current = repositoryValue.getBusinessOwnerAcceptance(acceptance.candidate);
        if (current?.revisionDigest !== acceptance.revisionDigest) {
          repositoryValue.recordBusinessOwnerAcceptanceV2({
            revision: acceptance,
            expectedAcceptanceVersion: current?.acceptanceVersion || 0,
            expectedPreviousRevisionDigest: current?.revisionDigest || null,
          });
        }
      }
      return repositoryValue.activate(activationInput);
    },
  });
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "schedule-control-repository-"));
const databasePath = path.join(tempRoot, "schedule-control.sqlite");
let repository = createSqliteScheduleControlRepository({ databasePath });
const identity = {
  tenantScope: "tenant-anonymous",
  employeeId: "employee-alpha",
  scheduleId: "schedule-hourly",
};
const activatedAt = "2026-08-09T00:00:00.000Z";
const ownerOne = digest("scanner-one");
const ownerTwo = digest("scanner-two");

try {
  const registeredIdentity = {
    tenantScope: "tenant-anonymous",
    employeeId: "employee-registered",
    scheduleId: "schedule-registered",
  };
  const registered = repository.initializeRegisteredControl({
    ...registeredIdentity,
    expectedControlVersion: 0,
    registrationVersion: 1,
    scheduleVersion: "schedule-v1",
    schedulePolicyDigest: digest("registered-policy-v1"),
    executionContractDigest: digest("registered-execution-v1"),
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 30,
    initializedAt: "2026-08-09T00:00:00.000Z",
  });
  assert.equal(registered.activationState, "registered");
  assert.equal(registered.activationVersion, 0);
  assert.equal(registered.cursorAfter, null);
  assert.equal(registered.activatedAt, null);
  const preActivationStop = repository.emergencyStop({
    ...registeredIdentity,
    expectedControlVersion: 1,
    ...stopAudit("pre_activation_lock", "管理员在激活前锁定任务，等待进一步复核。"),
    stoppedAt: "2026-08-09T00:00:01.000Z",
  });
  assert.equal(preActivationStop.control.activationState, "registered");
  assert.equal(preActivationStop.control.cursorAfter, null);
  const preActivationClear = repository.clearEmergencyStop({
    ...registeredIdentity,
    expectedControlVersion: 2,
    ...stopAudit("pre_activation_review_complete", "复核完成，仅解除锁定，不激活任务。"),
    clearedAt: "2026-08-09T00:00:02.000Z",
  });
  assert.equal(preActivationClear.activationState, "registered");
  assert.equal(preActivationClear.effectiveActive, false);
  assert.equal(preActivationClear.cursorAfter, null);
  const registeredEvents = repository.listControlEvents({ ...registeredIdentity });
  assert.deepEqual(registeredEvents.map((event) => event.eventType), [
    "emergency_stop_cleared",
    "emergency_stop_engaged",
  ]);
  assert.equal(registeredEvents[0].actor.displayName, "测试管理员");
  assert.equal(registeredEvents[0].actor.identitySource, "fortress-sso-v3");

  const retiredIdentity = {
    tenantScope: "tenant-anonymous",
    employeeId: "employee-retired",
    scheduleId: "schedule-retired",
  };
  repository.initializeRegisteredControl({
    ...retiredIdentity,
    expectedControlVersion: 0,
    registrationVersion: 1,
    scheduleVersion: "schedule-v1",
    schedulePolicyDigest: digest("retired-policy-v1"),
    executionContractDigest: digest("retired-execution-v1"),
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
    initializedAt: "2026-08-09T00:00:00.000Z",
  });
  const retired = repository.retire({
    ...retiredIdentity,
    expectedControlVersion: 1,
    retiredAt: "2026-08-09T00:00:01.000Z",
  });
  assert.throws(() => repository.emergencyStop({
    ...retiredIdentity,
    expectedControlVersion: retired.controlVersion,
    ...stopAudit("retired_stop", "已退役任务不得重新进入急停状态。"),
    stoppedAt: "2026-08-09T00:00:02.000Z",
  }), hasCode("schedule_control_emergency_stop_transition_invalid"));

  const firstActivationSnapshot = activationSnapshot(identity, {
    activatedAt,
    activationVersion: 1,
    maxConcurrentRuns: 2,
    overlapWindowMinutes: 0,
  });
  const activated = repository.activate({
    activationSnapshot: firstActivationSnapshot,
    expectedControlVersion: 0,
  });
  assert.equal(activated.controlVersion, 2);
  assert.equal(activated.activationVersion, 1);
  assert.equal(activated.activationState, "active");
  assert.equal(activated.cursorAfter, activatedAt, "first activation starts at activatedAt and does not backfill history");
  assert.equal(activated.effectiveActive, true);
  assert.equal(activated.activationSnapshotDigest, firstActivationSnapshot.snapshotDigest);
  assert.equal(activated.activationSnapshotId, `schedule_activation_snapshot_${firstActivationSnapshot.snapshotDigest}`);
  assert.deepEqual(
    repository.getActivationSnapshot(activated.activationSnapshotId, { tenantScope: identity.tenantScope }),
    firstActivationSnapshot,
    "activation and its immutable snapshot commit atomically",
  );
  assert.equal(
    repository.getActivationSnapshot(activated.activationSnapshotId, { tenantScope: "tenant-other" }),
    null,
    "activation snapshots are tenant scoped",
  );
  const resolvedFirstActivation = repository.resolveActiveActivationSnapshot({
    ...identity,
    activationVersion: activated.activationVersion,
    activationSnapshotId: activated.activationSnapshotId,
    activationSnapshotDigest: activated.activationSnapshotDigest,
  });
  assert.deepEqual(Object.keys(resolvedFirstActivation).sort(), ["governedSchedule", "snapshot"]);
  assert.deepEqual(resolvedFirstActivation.snapshot, firstActivationSnapshot);
  assert.equal(resolvedFirstActivation.governedSchedule.contractVersion, "governed-schedule.v2");
  assert.throws(() => repository.resolveActiveActivationSnapshot({
    ...identity,
    tenantScope: "tenant-other",
    activationVersion: activated.activationVersion,
    activationSnapshotId: activated.activationSnapshotId,
    activationSnapshotDigest: activated.activationSnapshotDigest,
  }), hasCode("schedule_control_activation_snapshot_not_active"));

  const uncommittedIdentity = {
    tenantScope: identity.tenantScope,
    employeeId: "employee-invalid-generation",
    scheduleId: identity.scheduleId,
  };
  const uncommittedSnapshot = activationSnapshot(uncommittedIdentity, {
    activatedAt,
    activationVersion: 2,
    maxConcurrentRuns: 2,
    overlapWindowMinutes: 0,
  });
  assert.throws(() => repository.activate({
    activationSnapshot: uncommittedSnapshot,
    expectedControlVersion: 0,
  }), hasCode("schedule_control_activation_snapshot_version_conflict"));
  assert.equal(repository.getControl(uncommittedIdentity).activationState, "registered");
  assert.equal(repository.getActivationSnapshot(
    `schedule_activation_snapshot_${uncommittedSnapshot.snapshotDigest}`,
    { tenantScope: uncommittedIdentity.tenantScope },
  ), null, "snapshot insertion rolls back with a rejected activation");

  assert.throws(() => repository.activate({
    activationSnapshot: firstActivationSnapshot,
    expectedControlVersion: 1,
  }), hasCode("schedule_control_version_conflict"));

  const otherEmployeeIdentity = { ...identity, employeeId: "employee-beta" };
  const sameScheduleOtherEmployee = repository.activate({
    activationSnapshot: activationSnapshot(otherEmployeeIdentity, {
      activatedAt,
      activationVersion: 1,
      maxConcurrentRuns: 2,
      overlapWindowMinutes: 0,
    }),
    expectedControlVersion: 0,
  });
  assert.equal(sameScheduleOtherEmployee.employeeId, "employee-beta", "control identity includes employeeId");

  const leaseOne = repository.claimScannerLease({
    ...identity,
    ownerDigest: ownerOne,
    leaseDurationMs: 3_600_000,
    now: activatedAt,
  });
  assert.equal(leaseOne.fencingToken, 2);
  assert.equal(repository.claimScannerLease({
    ...identity,
    ownerDigest: ownerTwo,
    leaseDurationMs: 3_600_000,
    now: "2026-08-09T00:00:30.000Z",
  }), null);

  const noSlot = repository.commitCursorAndPrepareIntent({
    ...identity,
    ...leaseIdentity(leaseOne),
    expectedCursorAfter: activatedAt,
    throughInclusive: "2026-08-09T00:10:00.000Z",
    committedAt: "2026-08-09T00:10:00.000Z",
  });
  assert.equal(noSlot.intent, null);
  assert.equal(noSlot.control.cursorAfter, "2026-08-09T00:10:00.000Z");

  const firstPrepared = repository.commitCursorAndPrepareIntent({
    ...identity,
    ...leaseIdentity(leaseOne),
    expectedCursorAfter: "2026-08-09T00:10:00.000Z",
    throughInclusive: "2026-08-09T00:20:00.000Z",
    scheduledFor: "2026-08-09T00:15:00.000Z",
    overlapOutcome: "admitted",
    committedAt: "2026-08-09T00:20:00.000Z",
  });
  assert.equal(firstPrepared.intent.intentState, "prepared");
  assert.match(firstPrepared.intent.runId, /^schedule_run_[a-f0-9]{64}$/);
  assert.match(firstPrepared.intent.expectedTriggerId, /^schedule_trigger_[a-f0-9]{64}$/);
  assert.match(firstPrepared.intent.expectedExecutionTaskId, /^task_[a-f0-9]{64}$/);
  assert.equal(firstPrepared.control.cursorAfter, "2026-08-09T00:20:00.000Z");
  assert.equal(repository.listIncompleteIntents({ tenantScope: identity.tenantScope }).length, 1);

  repository.close();
  repository = createSqliteScheduleControlRepository({ databasePath });
  const restoredIntent = repository.getIntent(firstPrepared.intent.runId, { tenantScope: identity.tenantScope });
  assert.equal(restoredIntent.intentState, "prepared", "prepared outbox intent survives a process crash");
  assert.equal(restoredIntent.activationSnapshotId, activated.activationSnapshotId);
  assert.equal(restoredIntent.activationSnapshotDigest, activated.activationSnapshotDigest);
  assert.deepEqual(
    repository.getActivationSnapshot(activated.activationSnapshotId, { tenantScope: identity.tenantScope }),
    firstActivationSnapshot,
    "activation snapshot survives restart",
  );
  assert.equal(repository.getIntent(firstPrepared.intent.runId, { tenantScope: "tenant-other" }), null);
  assert.equal(repository.getControl(identity).cursorAfter, "2026-08-09T00:20:00.000Z", "cursor and intent commit atomically");

  const leaseTwo = repository.claimScannerLease({
    ...identity,
    ownerDigest: ownerTwo,
    leaseDurationMs: 60_000,
    now: "2026-08-09T01:00:01.000Z",
  });
  assert.equal(leaseTwo.fencingToken, leaseOne.fencingToken + 1);
  assert.throws(() => repository.commitCursorAndPrepareIntent({
    ...identity,
    ...leaseIdentity(leaseOne),
    expectedCursorAfter: "2026-08-09T00:20:00.000Z",
    throughInclusive: "2026-08-09T00:30:00.000Z",
    scheduledFor: "2026-08-09T00:30:00.000Z",
    committedAt: "2026-08-09T01:00:02.000Z",
  }), hasCode("schedule_control_scanner_fenced"));
  assert.equal(repository.getControl(identity).cursorAfter, "2026-08-09T00:20:00.000Z");
  assert.equal(repository.getIntent(
    deterministicRunId(identity, "2026-08-09T00:30:00.000Z"),
    { tenantScope: identity.tenantScope },
  ), null, "stale fence rolls back intent insertion");

  assert.throws(() => repository.markSubmitted({
    tenantScope: "tenant-other",
    runId: restoredIntent.runId,
    expectedIntentVersion: restoredIntent.intentVersion,
    executionTaskId: restoredIntent.expectedExecutionTaskId,
    submittedAt: "2026-08-09T00:20:59.000Z",
  }), hasCode("schedule_control_intent_not_found"));
  let submitted = repository.markSubmitted({
    tenantScope: identity.tenantScope,
    runId: restoredIntent.runId,
    expectedIntentVersion: restoredIntent.intentVersion,
    executionTaskId: restoredIntent.expectedExecutionTaskId,
    submittedAt: "2026-08-09T00:21:00.000Z",
  });
  assert.equal(submitted.intentState, "submitted");
  assert.equal(submitted.executionTaskId, restoredIntent.expectedExecutionTaskId);
  submitted = repository.observeExecutionTask({
    tenantScope: identity.tenantScope,
    runId: submitted.runId,
    expectedIntentVersion: submitted.intentVersion,
    taskStatus: "running",
    observedAt: "2026-08-09T00:22:00.000Z",
  });
  assert.equal(submitted.intentState, "submitted");
  assert.equal(submitted.observedTaskStatus, "running");

  const secondPrepared = repository.commitCursorAndPrepareIntent({
    ...identity,
    ...leaseIdentity(leaseTwo),
    expectedCursorAfter: "2026-08-09T00:20:00.000Z",
    throughInclusive: "2026-08-09T00:30:00.000Z",
    scheduledFor: "2026-08-09T00:30:00.000Z",
    committedAt: "2026-08-09T01:00:02.000Z",
  });
  assert.equal(secondPrepared.intent.intentState, "prepared");
  const reconcileRequired = repository.markReconcileRequired({
    tenantScope: identity.tenantScope,
    runId: secondPrepared.intent.runId,
    expectedIntentVersion: secondPrepared.intent.intentVersion,
    errorCode: "submission_outcome_unknown",
    reconciledAt: "2026-08-09T00:29:10.000Z",
  });
  assert.equal(reconcileRequired.intentState, "reconcile_required");
  assert.throws(() => repository.markReconcileRequired({
    tenantScope: identity.tenantScope,
    runId: reconcileRequired.runId,
    expectedIntentVersion: secondPrepared.intent.intentVersion,
    errorCode: "stale_reconcile_writer",
    reconciledAt: "2026-08-09T00:29:11.000Z",
  }), hasCode("schedule_control_intent_version_conflict"));

  const stopped = repository.emergencyStop({
    ...identity,
    expectedControlVersion: activated.controlVersion,
    ...stopAudit("operator_emergency_stop", "管理员发现运行风险，锁定任务。"),
    stoppedAt: "2026-08-09T00:29:30.000Z",
  });
  assert.equal(stopped.control.activationState, "paused", "emergency stop invalidates the active generation");
  assert.equal(stopped.control.emergencyStop.active, true);
  assert.equal(stopped.control.effectiveActive, false);
  assert.equal(stopped.control.scanner.leaseId, null);
  assert.equal(stopped.control.scanner.fencingToken, leaseTwo.fencingToken + 1);
  assert.equal(repository.getIntent(submitted.runId, { tenantScope: identity.tenantScope }).intentState, "cancel_requested");
  assert.equal(repository.getIntent(secondPrepared.intent.runId, { tenantScope: identity.tenantScope }).intentState, "skipped_emergency_stop");
  assert.equal(stopped.cancelOutbox.length, 2, "bound and crash-window deterministic task ids receive cancel outbox rows");
  assert.equal(repository.emergencyStop({
    ...identity,
    expectedControlVersion: stopped.control.controlVersion,
    ...stopAudit("operator_emergency_stop", "管理员发现运行风险，锁定任务。"),
    stoppedAt: "2026-08-09T00:29:31.000Z",
  }).control.controlVersion, stopped.control.controlVersion, "engaging an existing stop is idempotent");

  assert.throws(() => repository.commitCursorAndPrepareIntent({
    ...identity,
    ...leaseIdentity(leaseTwo),
    expectedCursorAfter: "2026-08-09T00:30:00.000Z",
    throughInclusive: "2026-08-09T00:45:00.000Z",
    scheduledFor: "2026-08-09T00:45:00.000Z",
    committedAt: "2026-08-09T01:00:03.000Z",
  }), hasCode("schedule_control_scanner_fenced"));

  assert.throws(() => repository.clearEmergencyStop({
    ...identity,
    expectedControlVersion: stopped.control.controlVersion,
    ...stopAudit("operator_review_complete", "未完成取消对账时不得解除急停锁。"),
    clearedAt: "2026-08-09T00:30:00.000Z",
  }), hasCode("schedule_control_cancellation_reconcile_pending"));
  for (const [index, outbox] of stopped.cancelOutbox.entries()) {
    const evidence = digest(`cancel-safe-evidence-${index}`);
    const currentIntent = repository.getIntent(outbox.runId, { tenantScope: identity.tenantScope });
    const preCanceled = currentIntent.executionTaskId === null;
    const canonicalTaskRevision = preCanceled ? 0 : 2;
    const canonicalTaskStatus = preCanceled ? "pre_canceled" : "canceled";
    const dispatched = repository.recordCancelDispatch({
      tenantScope: identity.tenantScope,
      cancelId: outbox.cancelId,
      runId: outbox.runId,
      emergencyStopVersion: outbox.emergencyStopVersion,
      expectedOutboxVersion: outbox.outboxVersion,
      canonicalTaskRevision,
      canonicalTaskStatus,
      effectState: "safe_terminal",
      effectEvidenceDigest: evidence,
      dispatchedAt: `2026-08-09T00:31:0${index}.000Z`,
    });
    assert.equal(dispatched.dispatchState, "dispatched");
    assert.equal(dispatched.reconcileState, "pending");
    assert.throws(() => repository.recordCancelDispatch({
      tenantScope: "tenant-other",
      cancelId: outbox.cancelId,
      runId: outbox.runId,
      emergencyStopVersion: outbox.emergencyStopVersion,
      expectedOutboxVersion: dispatched.outboxVersion,
      canonicalTaskRevision,
      canonicalTaskStatus,
      effectState: "safe_terminal",
      effectEvidenceDigest: evidence,
      dispatchedAt: "2026-08-09T00:31:05.000Z",
    }), hasCode("schedule_control_cancel_outbox_conflict"));
    const observed = repository.observeCancellationOutcome({
      tenantScope: identity.tenantScope,
      cancelId: outbox.cancelId,
      runId: outbox.runId,
      emergencyStopVersion: outbox.emergencyStopVersion,
      expectedOutboxVersion: dispatched.outboxVersion,
      expectedIntentVersion: currentIntent.intentVersion,
      canonicalTaskRevision,
      canonicalTaskStatus,
      effectState: "safe_terminal",
      effectEvidenceDigest: evidence,
      reconciledAt: `2026-08-09T00:31:1${index}.000Z`,
    });
    assert.equal(observed.outbox.reconcileState, "settled");
    assert.equal(observed.intent.intentState, "terminal_observed");
  }

  const cleared = repository.clearEmergencyStop({
    ...identity,
    expectedControlVersion: stopped.control.controlVersion,
    ...stopAudit("operator_review_complete", "管理员复核完成，解除急停锁；任务仍保持停用。"),
    clearedAt: "2026-08-09T00:32:00.000Z",
  });
  assert.equal(cleared.emergencyStop.active, false);
  assert.equal(cleared.activationState, "paused");
  assert.equal(cleared.effectiveActive, false, "clearing an emergency stop never resumes the Schedule");
  assert.equal(repository.clearEmergencyStop({
    ...identity,
    expectedControlVersion: cleared.controlVersion,
    ...stopAudit("operator_review_complete", "管理员复核完成，解除急停锁；任务仍保持停用。"),
    clearedAt: "2026-08-09T00:32:01.000Z",
  }).controlVersion, cleared.controlVersion, "clearing an absent stop is idempotent");

  const pausedStop = repository.emergencyStop({
    ...identity,
    expectedControlVersion: cleared.controlVersion,
    ...stopAudit("paused_incident", "暂停态继续保持急停保护。"),
    stoppedAt: "2026-08-09T00:32:02.000Z",
  });
  assert.equal(pausedStop.control.activationState, "paused");
  assert.equal(pausedStop.control.emergencyStop.active, true);
  const pausedCleared = repository.clearEmergencyStop({
    ...identity,
    expectedControlVersion: pausedStop.control.controlVersion,
    ...stopAudit("paused_review_complete", "暂停态取消收敛后仅解除急停锁。"),
    clearedAt: "2026-08-09T00:32:03.000Z",
  });
  assert.equal(pausedCleared.activationState, "paused");
  assert.equal(pausedCleared.emergencyStop.active, false);

  const historicalOutbox = new DatabaseSync(databasePath);
  historicalOutbox.prepare(`
    UPDATE schedule_cancel_outbox
    SET reconcile_state = 'reconcile_required'
    WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
      AND emergency_stop_version = ?
  `).run(identity.tenantScope, identity.employeeId, identity.scheduleId, stopped.control.emergencyStop.version);
  historicalOutbox.close();
  const historicalStop = repository.emergencyStop({
    ...identity,
    expectedControlVersion: pausedCleared.controlVersion,
    ...stopAudit("historical_reconcile", "旧代际取消证据未收敛时继续保持急停锁。"),
    stoppedAt: "2026-08-09T00:32:04.000Z",
  });
  assert.throws(() => repository.clearEmergencyStop({
    ...identity,
    expectedControlVersion: historicalStop.control.controlVersion,
    ...stopAudit("unsafe_historical_clear", "旧代际取消证据未收敛时不得解除急停锁。"),
    clearedAt: "2026-08-09T00:32:05.000Z",
  }), hasCode("schedule_control_cancellation_reconcile_pending"));
  const historicalRepair = new DatabaseSync(databasePath);
  historicalRepair.prepare(`
    UPDATE schedule_cancel_outbox
    SET reconcile_state = 'settled'
    WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
      AND emergency_stop_version = ?
  `).run(identity.tenantScope, identity.employeeId, identity.scheduleId, stopped.control.emergencyStop.version);
  historicalRepair.close();
  const historicalCleared = repository.clearEmergencyStop({
    ...identity,
    expectedControlVersion: historicalStop.control.controlVersion,
    ...stopAudit("historical_reconciled", "旧代际取消证据核对完成，仅解除急停锁。"),
    clearedAt: "2026-08-09T00:32:06.000Z",
  });

  const reactivated = repository.activate({
    activationSnapshot: activationSnapshot(identity, {
      activatedAt: "2026-08-09T00:40:00.000Z",
      activationVersion: 3,
      maxConcurrentRuns: 2,
      overlapWindowMinutes: 0,
    }),
    expectedControlVersion: historicalCleared.controlVersion,
  });
  assert.equal(reactivated.cursorAfter, "2026-08-09T00:40:00.000Z", "reactivation starts at now and never backfills a disabled interval");
  assert.equal(reactivated.activationVersion, 3);

  const leaseThree = repository.claimScannerLease({
    ...identity,
    ownerDigest: ownerOne,
    leaseDurationMs: 3_600_000,
    now: "2026-08-09T00:40:01.000Z",
  });
  const preparedBeforePause = repository.commitCursorAndPrepareIntent({
    ...identity,
    ...leaseIdentity(leaseThree),
    expectedCursorAfter: "2026-08-09T00:40:00.000Z",
    throughInclusive: "2026-08-09T00:50:00.000Z",
    scheduledFor: "2026-08-09T00:45:00.000Z",
    committedAt: "2026-08-09T00:50:00.000Z",
  }).intent;
  const paused = repository.pause({
    ...identity,
    expectedControlVersion: reactivated.controlVersion,
    pausedAt: "2026-08-09T00:50:01.000Z",
  });
  assert.equal(paused.activationState, "paused");
  assert.throws(() => repository.markSubmitted({
    tenantScope: identity.tenantScope,
    runId: preparedBeforePause.runId,
    expectedIntentVersion: preparedBeforePause.intentVersion,
    executionTaskId: preparedBeforePause.expectedExecutionTaskId,
    submittedAt: "2026-08-09T00:50:02.000Z",
  }), hasCode("schedule_control_intent_governance_changed"));

  runExecutionAdmissionTests(path.join(tempRoot, "run-execution.sqlite"));
  testRunExecutionLifecycleV5(path.join(tempRoot, "run-execution-lifecycle-v5.sqlite"));
  testRunResultReceiptLedger(path.join(tempRoot, "run-result-receipt.sqlite"));
  testBusinessOwnerAcceptanceLedger(path.join(tempRoot, "business-owner-acceptance.sqlite"));
  testBusinessOwnerAcceptanceAtomicRollback(path.join(tempRoot, "business-owner-acceptance-atomic.sqlite"));
  testBusinessOwnerAcceptanceHistoryCorruption(path.join(tempRoot, "business-owner-acceptance-history.sqlite"));
  testBusinessOwnerAcceptanceSchemaSafety(path.join(tempRoot, "business-owner-acceptance-schema.sqlite"));
  testV7BusinessOwnerAcceptanceMigration(path.join(tempRoot, "schedule-control-v7.sqlite"));
  testV10BusinessOwnerAcceptanceContractMigration(path.join(tempRoot, "schedule-control-v10.sqlite"));
  testV2ActivationGovernance(path.join(tempRoot, "schedule-control-v2-activation.sqlite"));
  testReregistrationBlockers(path.join(tempRoot, "schedule-control-reregistration-blockers.sqlite"));
  testV11ActivationSnapshotMigration(path.join(tempRoot, "schedule-control-v11-snapshot.sqlite"));
  testV5TaskLeaseExpiryMigration(path.join(tempRoot, "schedule-control-v5.sqlite"));
  testCancelOutboxV4(path.join(tempRoot, "schedule-cancel-outbox-v4.sqlite"));
  testV3OutboxMigration(path.join(tempRoot, "schedule-control-v3.sqlite"));
  testV4RunExecutionMigration(path.join(tempRoot, "schedule-control-v4.sqlite"));
  testV1ControlMigration(path.join(tempRoot, "schedule-control-v1.sqlite"));
  testV6ActivationSnapshotMigration(path.join(tempRoot, "schedule-control-v6.sqlite"));
  testMissingSnapshotBlocksCursorCommit(path.join(tempRoot, "schedule-control-missing-snapshot.sqlite"));

  const database = new DatabaseSync(databasePath, { readOnly: true });
  const tableNames = database.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'schedule_%'
    ORDER BY name
  `).all().map((row) => row.name);
  assert.deepEqual(tableNames, [
    "schedule_activation_snapshots",
    "schedule_business_owner_acceptance_heads",
    "schedule_business_owner_acceptance_revisions",
    "schedule_cancel_outbox",
    "schedule_control_events",
    "schedule_control_schema",
    "schedule_controls",
    "schedule_run_configurations",
    "schedule_run_executions",
    "schedule_run_intents",
    "schedule_run_result_receipts",
  ]);
  const columnNames = tableNames.flatMap((table) => database.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
  assert.equal(columnNames.some((name) => /payload|prompt|credential|secret|raw|result_text/i.test(name)), false);
  const serializedRows = JSON.stringify([
    ...database.prepare("SELECT * FROM schedule_controls").all(),
    ...database.prepare("SELECT * FROM schedule_activation_snapshots").all(),
    ...database.prepare("SELECT * FROM schedule_business_owner_acceptance_heads").all(),
    ...database.prepare("SELECT * FROM schedule_business_owner_acceptance_revisions").all(),
    ...database.prepare("SELECT * FROM schedule_run_intents").all(),
    ...database.prepare("SELECT * FROM schedule_run_result_receipts").all(),
    ...database.prepare("SELECT * FROM schedule_cancel_outbox").all(),
  ]);
  assert.doesNotMatch(serializedRows, /bearer|api[_ -]?key|contract body|raw prompt/i);
  database.close();

  console.log("schedule control repository tests passed");
} finally {
  try { repository.close(); } catch {}
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

function leaseIdentity(lease) {
  return {
    leaseId: lease.leaseId,
    ownerDigest: lease.ownerDigest,
    fencingToken: lease.fencingToken,
  };
}

function deterministicRunId(identityValue, scheduledFor) {
  return `schedule_run_${scheduleTriggerSlotDigest({ ...identityValue, scheduledFor })}`;
}

function testBusinessOwnerAcceptanceLedger(databasePathValue) {
  const acceptanceIdentity = {
    tenantScope: "tenant-owner-ledger",
    employeeId: "employee-owner-ledger",
    scheduleId: "schedule-owner-ledger",
  };
  const candidateOne = ownerAcceptanceCandidate(acceptanceIdentity);
  const acceptedOne = ownerAcceptanceRevision(candidateOne, 1, "accepted");
  let ownerRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });

  assert.equal(ownerRepository.getBusinessOwnerAcceptance(acceptanceIdentity), null);
  assert.deepEqual(ownerRepository.listBusinessOwnerAcceptanceHistory(acceptanceIdentity), []);
  const createdOne = ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: acceptedOne,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  });
  assert.equal(createdOne.created, true);
  assert.deepEqual(createdOne.acceptance, acceptedOne);
  assert.deepEqual(ownerRepository.getBusinessOwnerAcceptance(acceptanceIdentity), acceptedOne);
  assert.equal(ownerRepository.getBusinessOwnerAcceptance({
    ...acceptanceIdentity,
    tenantScope: "tenant-owner-ledger-other",
  }), null);
  const otherTenantIdentity = { ...acceptanceIdentity, tenantScope: "tenant-owner-ledger-other" };
  const otherTenantAccepted = ownerAcceptanceRevision(ownerAcceptanceCandidate(otherTenantIdentity), 1, "accepted");
  ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: otherTenantAccepted,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  });
  assert.deepEqual(ownerRepository.getBusinessOwnerAcceptance(otherTenantIdentity), otherTenantAccepted);
  assert.deepEqual(ownerRepository.getBusinessOwnerAcceptance(acceptanceIdentity), acceptedOne);

  const replay = ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: acceptedOne,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  });
  assert.equal(replay.created, false);
  assert.deepEqual(replay.acceptance, acceptedOne);
  const conflictingOne = createScheduleBusinessOwnerAcceptanceRevisionV2({
    acceptanceVersion: 1,
    actor: structuredClone(candidateOne.ownerAuthorization),
    candidate: candidateOne,
    decidedAt: "2026-08-09T08:01:01.500Z",
    decision: "accepted",
    validUntil: "2026-08-10T08:01:01.500Z",
  });
  assert.throws(() => ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: conflictingOne,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  }), hasCode("schedule_control_owner_acceptance_revision_conflict"));

  const refreshedOne = ownerAcceptanceRevision(candidateOne, 2, "accepted");
  assert.throws(() => ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: refreshedOne,
    expectedAcceptanceVersion: 1,
    expectedPreviousRevisionDigest: acceptedOne.revisionDigest,
  }), hasCode("schedule_control_owner_acceptance_refresh_not_allowed"));
  const revokedOne = ownerAcceptanceRevision(candidateOne, 2, "revoked");
  assert.throws(() => ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: revokedOne,
    expectedAcceptanceVersion: 1,
    expectedPreviousRevisionDigest: digest("wrong-previous-revision"),
  }), hasCode("schedule_control_owner_acceptance_previous_digest_conflict"));
  assert.equal(ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: revokedOne,
    expectedAcceptanceVersion: 1,
    expectedPreviousRevisionDigest: acceptedOne.revisionDigest,
  }).created, true);
  assert.throws(() => ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: acceptedOne,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  }), hasCode("schedule_control_owner_acceptance_version_conflict"), "historical replay is not a current-head replay");
  assert.throws(() => ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: ownerAcceptanceRevision(candidateOne, 3, "revoked"),
    expectedAcceptanceVersion: 2,
    expectedPreviousRevisionDigest: revokedOne.revisionDigest,
  }), hasCode("schedule_control_owner_acceptance_revoke_transition_invalid"));

  const acceptedAgain = ownerAcceptanceRevision(candidateOne, 3, "accepted");
  ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: acceptedAgain,
    expectedAcceptanceVersion: 2,
    expectedPreviousRevisionDigest: revokedOne.revisionDigest,
  });
  const candidateTwo = ownerAcceptanceCandidate(acceptanceIdentity, { scheduleVersion: "schedule-v2" });
  const acceptedTwo = ownerAcceptanceRevision(candidateTwo, 4, "accepted");
  ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: acceptedTwo,
    expectedAcceptanceVersion: 3,
    expectedPreviousRevisionDigest: acceptedAgain.revisionDigest,
  });
  assert.throws(() => ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: ownerAcceptanceRevision(candidateOne, 5, "revoked"),
    expectedAcceptanceVersion: 4,
    expectedPreviousRevisionDigest: acceptedTwo.revisionDigest,
  }), hasCode("schedule_control_owner_acceptance_revoke_transition_invalid"));
  assert.throws(() => ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: ownerAcceptanceRevision(candidateTwo, 5, "accepted"),
    expectedAcceptanceVersion: 4,
    expectedPreviousRevisionDigest: acceptedTwo.revisionDigest,
  }), hasCode("schedule_control_owner_acceptance_refresh_not_allowed"));

  assert.deepEqual(
    ownerRepository.listBusinessOwnerAcceptanceHistory(acceptanceIdentity, { limit: 2 }),
    [acceptedTwo, acceptedAgain],
  );
  assert.deepEqual(
    ownerRepository.listBusinessOwnerAcceptanceHistory(acceptanceIdentity, { limit: 2, beforeVersion: 3 }),
    [revokedOne, acceptedOne],
  );
  ownerRepository.close();

  ownerRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.deepEqual(ownerRepository.getBusinessOwnerAcceptance(acceptanceIdentity), acceptedTwo);
  ownerRepository.close();

  let rawDatabase = new DatabaseSync(databasePathValue);
  const headColumns = rawDatabase.prepare("PRAGMA table_info(schedule_business_owner_acceptance_heads)")
    .all().map((column) => column.name);
  assert.deepEqual(headColumns, [
    "tenant_scope", "employee_id", "schedule_id", "acceptance_version", "revision_digest", "updated_at",
  ]);
  rawDatabase.prepare(`
    UPDATE schedule_business_owner_acceptance_heads SET revision_digest = ?
    WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
  `).run(digest("corrupt-head"), acceptanceIdentity.tenantScope, acceptanceIdentity.employeeId, acceptanceIdentity.scheduleId);
  rawDatabase.close();
  ownerRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.throws(
    () => ownerRepository.getBusinessOwnerAcceptance(acceptanceIdentity),
    hasCode("schedule_control_owner_acceptance_head_invalid"),
  );
  ownerRepository.close();

  rawDatabase = new DatabaseSync(databasePathValue);
  rawDatabase.prepare(`
    UPDATE schedule_business_owner_acceptance_heads SET revision_digest = ?
    WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
  `).run(acceptedTwo.revisionDigest, acceptanceIdentity.tenantScope, acceptanceIdentity.employeeId, acceptanceIdentity.scheduleId);
  rawDatabase.prepare(`
    DELETE FROM schedule_business_owner_acceptance_revisions
    WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND acceptance_version = ?
  `).run(acceptanceIdentity.tenantScope, acceptanceIdentity.employeeId, acceptanceIdentity.scheduleId, 4);
  rawDatabase.close();
  ownerRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.throws(
    () => ownerRepository.getBusinessOwnerAcceptance(acceptanceIdentity),
    hasCode("schedule_control_owner_acceptance_head_invalid"),
  );
  ownerRepository.close();

  const missingHeadPath = `${databasePathValue}.missing-head`;
  ownerRepository = createSqliteScheduleControlRepository({ databasePath: missingHeadPath });
  ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: acceptedOne,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  });
  ownerRepository.close();
  rawDatabase = new DatabaseSync(missingHeadPath);
  rawDatabase.prepare("DELETE FROM schedule_business_owner_acceptance_heads").run();
  rawDatabase.close();
  ownerRepository = createSqliteScheduleControlRepository({ databasePath: missingHeadPath });
  assert.throws(
    () => ownerRepository.getBusinessOwnerAcceptance(acceptanceIdentity),
    hasCode("schedule_control_owner_acceptance_head_invalid"),
  );
  assert.throws(() => ownerRepository.recordBusinessOwnerAcceptanceV2({
    revision: acceptedOne,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  }), hasCode("schedule_control_owner_acceptance_version_conflict"));
  ownerRepository.close();
}

function testBusinessOwnerAcceptanceAtomicRollback(databasePathValue) {
  const atomicIdentity = {
    tenantScope: "tenant-owner-atomic",
    employeeId: "employee-owner-atomic",
    scheduleId: "schedule-owner-atomic",
  };
  const candidate = ownerAcceptanceCandidate(atomicIdentity);
  const accepted = ownerAcceptanceRevision(candidate, 1, "accepted");
  let atomicRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  atomicRepository.close();
  let rawDatabase = new DatabaseSync(databasePathValue);
  rawDatabase.exec(`
    CREATE TRIGGER abort_business_owner_acceptance_head
    BEFORE INSERT ON schedule_business_owner_acceptance_heads
    BEGIN
      SELECT RAISE(ABORT, 'fixture_head_write_aborted');
    END;
  `);
  rawDatabase.close();

  atomicRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.throws(() => atomicRepository.recordBusinessOwnerAcceptanceV2({
    revision: accepted,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  }), /fixture_head_write_aborted/);
  atomicRepository.close();
  rawDatabase = new DatabaseSync(databasePathValue, { readOnly: true });
  assert.equal(rawDatabase.prepare("SELECT COUNT(*) AS count FROM schedule_business_owner_acceptance_heads").get().count, 0);
  assert.equal(rawDatabase.prepare("SELECT COUNT(*) AS count FROM schedule_business_owner_acceptance_revisions").get().count, 0);
  rawDatabase.close();
}

function testBusinessOwnerAcceptanceHistoryCorruption(databasePathValue) {
  const historyIdentity = {
    tenantScope: "tenant-owner-history",
    employeeId: "employee-owner-history",
    scheduleId: "schedule-owner-history",
  };
  const candidateOne = ownerAcceptanceCandidate(historyIdentity);
  const acceptedOne = ownerAcceptanceRevision(candidateOne, 1, "accepted");
  const revokedOne = ownerAcceptanceRevision(candidateOne, 2, "revoked");
  const acceptedAgain = ownerAcceptanceRevision(candidateOne, 3, "accepted");
  const candidateTwo = ownerAcceptanceCandidate(historyIdentity, { scheduleVersion: "schedule-v2" });
  const acceptedTwo = ownerAcceptanceRevision(candidateTwo, 4, "accepted");
  let historyRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  for (const [revision, previous] of [
    [acceptedOne, null],
    [revokedOne, acceptedOne.revisionDigest],
    [acceptedAgain, revokedOne.revisionDigest],
    [acceptedTwo, acceptedAgain.revisionDigest],
  ]) {
    historyRepository.recordBusinessOwnerAcceptanceV2({
      revision,
      expectedAcceptanceVersion: revision.previousAcceptanceVersion,
      expectedPreviousRevisionDigest: previous,
    });
  }
  historyRepository.close();

  let rawDatabase = new DatabaseSync(databasePathValue);
  rawDatabase.prepare(`
    UPDATE schedule_business_owner_acceptance_revisions SET previous_revision_digest = ?
    WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND acceptance_version = 3
  `).run(digest("tampered-history-link"), historyIdentity.tenantScope, historyIdentity.employeeId, historyIdentity.scheduleId);
  rawDatabase.close();
  historyRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.throws(
    () => historyRepository.listBusinessOwnerAcceptanceHistory(historyIdentity, { limit: 2 }),
    hasCode("schedule_control_owner_acceptance_history_invalid"),
  );
  historyRepository.close();

  rawDatabase = new DatabaseSync(databasePathValue);
  rawDatabase.prepare(`
    UPDATE schedule_business_owner_acceptance_revisions SET previous_revision_digest = ?
    WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND acceptance_version = 3
  `).run(revokedOne.revisionDigest, historyIdentity.tenantScope, historyIdentity.employeeId, historyIdentity.scheduleId);
  rawDatabase.prepare(`
    DELETE FROM schedule_business_owner_acceptance_revisions
    WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND acceptance_version = 2
  `).run(historyIdentity.tenantScope, historyIdentity.employeeId, historyIdentity.scheduleId);
  rawDatabase.close();
  historyRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.throws(
    () => historyRepository.listBusinessOwnerAcceptanceHistory(historyIdentity, { limit: 3 }),
    hasCode("schedule_control_owner_acceptance_history_invalid"),
  );
  assert.throws(
    () => historyRepository.listBusinessOwnerAcceptanceHistory(historyIdentity, { limit: 2, beforeVersion: 3 }),
    hasCode("schedule_control_owner_acceptance_history_invalid"),
    "pagination validates the upper boundary anchor",
  );
  historyRepository.close();
}

function testBusinessOwnerAcceptanceSchemaSafety(databasePathValue) {
  let schemaRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  schemaRepository.close();
  let rawDatabase = new DatabaseSync(databasePathValue);
  rawDatabase.exec("DROP TABLE schedule_business_owner_acceptance_heads;");
  rawDatabase.close();
  assert.throws(
    () => createSqliteScheduleControlRepository({ databasePath: databasePathValue }),
    /incomplete schedule control SQLite v8 migration/,
  );
  rawDatabase = new DatabaseSync(databasePathValue, { readOnly: true });
  assert.equal(rawDatabase.prepare("SELECT version FROM schedule_control_schema WHERE singleton = 1").get().version, 15);
  assert.equal(rawDatabase.prepare(`
    SELECT COUNT(*) AS count FROM sqlite_master
    WHERE type = 'table' AND name = 'schedule_business_owner_acceptance_heads'
  `).get().count, 0, "v8 startup must not recreate a missing authority table");
  rawDatabase.close();

  const singleTablePath = `${databasePathValue}.v7-single`;
  schemaRepository = createSqliteScheduleControlRepository({ databasePath: singleTablePath });
  schemaRepository.close();
  rawDatabase = new DatabaseSync(singleTablePath);
  downgradeActivationSnapshotsToV11(rawDatabase);
  rawDatabase.exec(`
    DROP TABLE schedule_business_owner_acceptance_revisions;
    DROP TABLE IF EXISTS schedule_run_configurations;
    UPDATE schedule_control_schema SET version = 7 WHERE singleton = 1;
  `);
  rawDatabase.close();
  assert.throws(
    () => createSqliteScheduleControlRepository({ databasePath: singleTablePath }),
    /unsafe preexisting schedule control SQLite v8 acceptance schema/,
  );
  rawDatabase = new DatabaseSync(singleTablePath, { readOnly: true });
  assert.equal(rawDatabase.prepare("SELECT version FROM schedule_control_schema WHERE singleton = 1").get().version, 7);
  rawDatabase.close();

  const wrongConstraintPath = `${databasePathValue}.v7-wrong-constraint`;
  schemaRepository = createSqliteScheduleControlRepository({ databasePath: wrongConstraintPath });
  schemaRepository.close();
  rawDatabase = new DatabaseSync(wrongConstraintPath);
  downgradeActivationSnapshotsToV11(rawDatabase);
  rawDatabase.exec(`
    DROP TABLE schedule_business_owner_acceptance_heads;
    DROP TABLE schedule_business_owner_acceptance_revisions;
    CREATE TABLE schedule_business_owner_acceptance_heads (tenant_scope TEXT PRIMARY KEY);
    CREATE TABLE schedule_business_owner_acceptance_revisions (tenant_scope TEXT PRIMARY KEY);
    DROP TABLE IF EXISTS schedule_run_configurations;
    UPDATE schedule_control_schema SET version = 7 WHERE singleton = 1;
  `);
  rawDatabase.close();
  assert.throws(
    () => createSqliteScheduleControlRepository({ databasePath: wrongConstraintPath }),
    /unsafe preexisting schedule control SQLite v8 acceptance schema/,
  );
  rawDatabase = new DatabaseSync(wrongConstraintPath, { readOnly: true });
  assert.equal(rawDatabase.prepare("SELECT version FROM schedule_control_schema WHERE singleton = 1").get().version, 7);
  assert.deepEqual(
    rawDatabase.prepare("PRAGMA table_info(schedule_business_owner_acceptance_heads)").all().map((column) => column.name),
    ["tenant_scope"],
    "failed v7 migration must not rewrite a preexisting authority",
  );
  rawDatabase.close();
}

function testV7BusinessOwnerAcceptanceMigration(databasePathValue) {
  const migrationIdentity = {
    tenantScope: "tenant-owner-migration",
    employeeId: "employee-owner-migration",
    scheduleId: "schedule-owner-migration",
  };
  let migrationRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  migrationRepository.initializeRegisteredControl({
    ...migrationIdentity,
    expectedControlVersion: 0,
    registrationVersion: 1,
    scheduleVersion: "schedule-v1",
    schedulePolicyDigest: digest("owner-migration-policy"),
    executionContractDigest: digest("owner-migration-execution"),
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
    initializedAt: "2026-08-09T00:00:00.000Z",
  });
  migrationRepository.close();
  const legacy = new DatabaseSync(databasePathValue);
  restorePreManualScheduleTables(legacy);
  downgradeActivationSnapshotsToV11(legacy);
  legacy.exec(`
    ALTER TABLE schedule_run_executions DROP COLUMN canonical_terminal_evidence_digest;
    ALTER TABLE schedule_run_executions DROP COLUMN result_receipt_digest;
    ALTER TABLE schedule_run_executions DROP COLUMN result_receipt_requirement;
    DROP TABLE schedule_business_owner_acceptance_heads;
    DROP TABLE schedule_business_owner_acceptance_revisions;
    DROP TABLE schedule_run_result_receipts;
    DROP TABLE IF EXISTS schedule_run_configurations;
    UPDATE schedule_control_schema SET version = 7 WHERE singleton = 1;
  `);
  legacy.close();

  migrationRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.equal(migrationRepository.getControl(migrationIdentity).activationState, "registered");
  assert.equal(migrationRepository.getBusinessOwnerAcceptance(migrationIdentity), null);
  assert.deepEqual(migrationRepository.listBusinessOwnerAcceptanceHistory(migrationIdentity), []);
  migrationRepository.close();
  const inspected = new DatabaseSync(databasePathValue, { readOnly: true });
  assert.equal(inspected.prepare("SELECT version FROM schedule_control_schema WHERE singleton = 1").get().version, 15);
  assert.equal(inspected.prepare("SELECT COUNT(*) AS count FROM schedule_business_owner_acceptance_heads").get().count, 0);
  assert.equal(inspected.prepare("SELECT COUNT(*) AS count FROM schedule_business_owner_acceptance_revisions").get().count, 0);
  inspected.close();
}

function testV10BusinessOwnerAcceptanceContractMigration(databasePathValue) {
  const identityValue = {
    tenantScope: "tenant-owner-v10",
    employeeId: "employee-owner-v10",
    scheduleId: "schedule-owner-v10",
  };
  const legacyCandidate = ownerAcceptanceCandidateV1(identityValue);
  const legacyAcceptance = ownerAcceptanceRevisionV1(legacyCandidate, 1, "accepted");
  let migrationRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  migrationRepository.close();

  let rawDatabase = new DatabaseSync(databasePathValue);
  downgradeActivationSnapshotsToV11(rawDatabase);
  rawDatabase.exec(`
    ALTER TABLE schedule_business_owner_acceptance_revisions DROP COLUMN acceptance_contract_version;
    DROP TABLE IF EXISTS schedule_run_configurations;
    UPDATE schedule_control_schema SET version = 10 WHERE singleton = 1;
  `);
  rawDatabase.prepare(`
    INSERT INTO schedule_business_owner_acceptance_revisions (
      tenant_scope, employee_id, schedule_id, acceptance_version,
      revision_digest, previous_revision_digest, decision, candidate_digest,
      revision_json, decided_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    identityValue.tenantScope,
    identityValue.employeeId,
    identityValue.scheduleId,
    legacyAcceptance.acceptanceVersion,
    legacyAcceptance.revisionDigest,
    null,
    legacyAcceptance.decision,
    legacyAcceptance.candidate.candidateDigest,
    JSON.stringify(legacyAcceptance),
    legacyAcceptance.decidedAt,
  );
  rawDatabase.prepare(`
    INSERT INTO schedule_business_owner_acceptance_heads (
      tenant_scope, employee_id, schedule_id, acceptance_version, revision_digest, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    identityValue.tenantScope,
    identityValue.employeeId,
    identityValue.scheduleId,
    legacyAcceptance.acceptanceVersion,
    legacyAcceptance.revisionDigest,
    legacyAcceptance.decidedAt,
  );
  rawDatabase.close();

  migrationRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.deepEqual(migrationRepository.getBusinessOwnerAcceptance(identityValue), legacyAcceptance);
  assert.equal(migrationRepository.recordBusinessOwnerAcceptance, undefined, "v1 acceptance writer is not exposed");
  assert.throws(() => migrationRepository.recordBusinessOwnerAcceptanceV2({
    revision: legacyAcceptance,
    expectedAcceptanceVersion: 1,
    expectedPreviousRevisionDigest: legacyAcceptance.revisionDigest,
  }), hasCode("schedule_owner_acceptance_revision_v2_contract_invalid"));

  const candidateV2 = ownerAcceptanceCandidate(identityValue, { scheduleVersion: "schedule-v2" });
  const acceptanceV2 = ownerAcceptanceRevision(candidateV2, 2, "accepted");
  const continued = migrationRepository.recordBusinessOwnerAcceptanceV2({
    revision: acceptanceV2,
    expectedAcceptanceVersion: 1,
    expectedPreviousRevisionDigest: legacyAcceptance.revisionDigest,
  });
  assert.equal(continued.created, true);
  assert.deepEqual(migrationRepository.listBusinessOwnerAcceptanceHistory(identityValue), [
    acceptanceV2,
    legacyAcceptance,
  ]);
  migrationRepository.close();

  migrationRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.deepEqual(migrationRepository.getBusinessOwnerAcceptance(identityValue), acceptanceV2);
  migrationRepository.close();
  rawDatabase = new DatabaseSync(databasePathValue, { readOnly: true });
  assert.equal(rawDatabase.prepare("SELECT version FROM schedule_control_schema WHERE singleton = 1").get().version, 15);
  assert.deepEqual(rawDatabase.prepare(`
    SELECT acceptance_contract_version FROM schedule_business_owner_acceptance_revisions
    WHERE tenant_scope = ? ORDER BY acceptance_version
  `).all(identityValue.tenantScope).map((row) => row.acceptance_contract_version), [
    "schedule-business-owner-acceptance.v1",
    "schedule-business-owner-acceptance.v2",
  ]);
  rawDatabase.close();

  rawDatabase = new DatabaseSync(databasePathValue);
  rawDatabase.prepare(`
    UPDATE schedule_business_owner_acceptance_revisions
    SET acceptance_contract_version = ?
    WHERE tenant_scope = ? AND acceptance_version = 2
  `).run("schedule-business-owner-acceptance.v1", identityValue.tenantScope);
  rawDatabase.close();
  migrationRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.throws(
    () => migrationRepository.getBusinessOwnerAcceptance(identityValue),
    hasCode("schedule_control_owner_acceptance_record_invalid"),
    "the stored contract version and revision body must match exactly",
  );
  migrationRepository.close();

  const unsafePath = `${databasePathValue}.unsafe-preexisting`;
  migrationRepository = createSqliteScheduleControlRepository({ databasePath: unsafePath });
  migrationRepository.close();
  rawDatabase = new DatabaseSync(unsafePath);
  restorePreManualScheduleTables(rawDatabase);
  rawDatabase.exec("DROP TABLE IF EXISTS schedule_run_configurations");
  rawDatabase.prepare("UPDATE schedule_control_schema SET version = 10 WHERE singleton = 1").run();
  rawDatabase.close();
  assert.throws(
    () => createSqliteScheduleControlRepository({ databasePath: unsafePath }),
    /unsafe preexisting schedule control SQLite v11 acceptance contract schema/,
  );
  rawDatabase = new DatabaseSync(unsafePath, { readOnly: true });
  assert.equal(rawDatabase.prepare("SELECT version FROM schedule_control_schema WHERE singleton = 1").get().version, 10);
  rawDatabase.close();
}

function testV2ActivationGovernance(databasePathValue) {
  const identityValue = {
    tenantScope: "tenant-v2-activation",
    employeeId: "employee-v2-activation",
    scheduleId: "schedule-v2-activation",
  };
  const snapshot = activationSnapshot(identityValue, {
    activatedAt: "2026-08-09T09:00:00.000Z",
    activationVersion: 1,
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  const acceptance = activationAcceptanceFixtures.get(snapshot.snapshotDigest);
  let serverNow = "2026-08-09T09:00:01.000Z";
  const resolver = ({ tenantScope, processingAuthorityDigest }) =>
    processingAuthorityFixtures.get(`${tenantScope}:${processingAuthorityDigest}`) || null;
  const taskResolver = ({ tenantScope, executionContractDigest }) =>
    taskExecutionDefinitionFixtures.get(`${tenantScope}:${executionContractDigest}`) || null;
  let control = createRawSqliteScheduleControlRepository({
    databasePath: databasePathValue,
    now: () => serverNow,
    resolveProcessingAuthority: resolver,
    resolveTaskExecutionDefinition: taskResolver,
  });
  initializeSnapshotControl(control, snapshot);
  control.recordBusinessOwnerAcceptanceV2({
    revision: acceptance,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  });
  const active = control.activate({ activationSnapshot: snapshot, expectedControlVersion: 1 });
  assert.equal(active.activatedAt, serverNow);
  assert.equal(active.cursorAfter, serverNow, "caller snapshot time never controls the activation cursor");
  assert.equal(control.resolveActiveActivationSnapshot({
    ...identityValue,
    activationVersion: 1,
    activationSnapshotId: active.activationSnapshotId,
    activationSnapshotDigest: active.activationSnapshotDigest,
  }).snapshot.contractVersion, "schedule-activation-snapshot.v2");
  const dispatchLease = control.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("v2-dispatch-governance-scanner"),
    leaseDurationMs: 3_600_000,
    now: serverNow,
  });
  const dispatchIntent = control.commitCursorAndPrepareIntent({
    ...identityValue,
    ...leaseIdentity(dispatchLease),
    expectedCursorAfter: active.cursorAfter,
    throughInclusive: "2026-08-09T09:15:00.000Z",
    scheduledFor: "2026-08-09T09:15:00.000Z",
    committedAt: "2026-08-09T09:15:00.000Z",
  }).intent;

  const authorityKey = `${identityValue.tenantScope}:${snapshot.processingAuthorityDigest}`;
  const storedAuthority = processingAuthorityFixtures.get(authorityKey);
  processingAuthorityFixtures.delete(authorityKey);
  assert.throws(() => control.resolveActiveActivationSnapshot({
    ...identityValue,
    activationVersion: 1,
    activationSnapshotId: active.activationSnapshotId,
    activationSnapshotDigest: active.activationSnapshotDigest,
  }), hasCode("schedule_control_activation_processing_authority_invalid"));
  assert.throws(() => control.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("processing-authority-runtime-drift"),
    leaseDurationMs: 60_000,
    now: serverNow,
  }), hasCode("schedule_control_activation_processing_authority_invalid"));
  assert.throws(() => control.markSubmitted({
    tenantScope: dispatchIntent.tenantScope,
    runId: dispatchIntent.runId,
    expectedIntentVersion: dispatchIntent.intentVersion,
    executionTaskId: dispatchIntent.expectedExecutionTaskId,
    submittedAt: dispatchIntent.scheduledFor,
  }), hasCode("schedule_control_intent_governance_changed"));
  assert.equal(control.getIntent(dispatchIntent.runId, {
    tenantScope: dispatchIntent.tenantScope,
  }).intentState, "prepared", "a failed current-governance gate leaves the intent untouched");
  processingAuthorityFixtures.set(authorityKey, storedAuthority);

  const taskDefinitionKey = `${identityValue.tenantScope}:${snapshot.executionContractDigest}`;
  const storedTaskDefinition = taskExecutionDefinitionFixtures.get(taskDefinitionKey);
  taskExecutionDefinitionFixtures.delete(taskDefinitionKey);
  assert.throws(() => control.resolveActiveActivationSnapshot({
    ...identityValue,
    activationVersion: 1,
    activationSnapshotId: active.activationSnapshotId,
    activationSnapshotDigest: active.activationSnapshotDigest,
  }), hasCode("schedule_control_activation_task_definition_invalid"));
  assert.throws(() => control.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("task-definition-runtime-drift"),
    leaseDurationMs: 60_000,
    now: serverNow,
  }), hasCode("schedule_control_activation_task_definition_invalid"));
  assert.throws(() => control.markSubmitted({
    tenantScope: dispatchIntent.tenantScope,
    runId: dispatchIntent.runId,
    expectedIntentVersion: dispatchIntent.intentVersion,
    executionTaskId: dispatchIntent.expectedExecutionTaskId,
    submittedAt: dispatchIntent.scheduledFor,
  }), hasCode("schedule_control_intent_governance_changed"));
  taskExecutionDefinitionFixtures.set(taskDefinitionKey, storedTaskDefinition);

  const submittedIntent = control.markSubmitted({
    tenantScope: dispatchIntent.tenantScope,
    runId: dispatchIntent.runId,
    expectedIntentVersion: dispatchIntent.intentVersion,
    executionTaskId: dispatchIntent.expectedExecutionTaskId,
    submittedAt: dispatchIntent.scheduledFor,
  });
  assert.deepEqual(control.revalidateSubmittedIntent({
    tenantScope: submittedIntent.tenantScope,
    runId: submittedIntent.runId,
    expectedIntentVersion: submittedIntent.intentVersion,
    executionTaskId: submittedIntent.executionTaskId,
  }), submittedIntent);
  assert.throws(() => control.revalidateSubmittedIntent({
    tenantScope: submittedIntent.tenantScope,
    runId: submittedIntent.runId,
    expectedIntentVersion: submittedIntent.intentVersion,
    executionTaskId: "task-wrong-dispatch-binding",
  }), hasCode("schedule_control_execution_task_binding_mismatch"));

  const revokedAcceptance = createScheduleBusinessOwnerAcceptanceRevisionV2({
    acceptanceVersion: acceptance.acceptanceVersion + 1,
    actor: structuredClone(acceptance.candidate.ownerAuthorization),
    candidate: acceptance.candidate,
    decidedAt: "2026-08-09T09:00:00.500Z",
    decision: "revoked",
    validUntil: acceptance.validUntil,
  });
  control.recordBusinessOwnerAcceptanceV2({
    revision: revokedAcceptance,
    expectedAcceptanceVersion: acceptance.acceptanceVersion,
    expectedPreviousRevisionDigest: acceptance.revisionDigest,
  });
  assert.throws(() => control.revalidateSubmittedIntent({
    tenantScope: submittedIntent.tenantScope,
    runId: submittedIntent.runId,
    expectedIntentVersion: submittedIntent.intentVersion,
    executionTaskId: submittedIntent.executionTaskId,
  }), hasCode("schedule_control_intent_governance_changed"));
  assert.throws(() => control.resolveActiveActivationSnapshot({
    ...identityValue,
    activationVersion: 1,
    activationSnapshotId: active.activationSnapshotId,
    activationSnapshotDigest: active.activationSnapshotDigest,
  }), hasCode("schedule_control_activation_owner_acceptance_v2_required"));
  assert.throws(() => control.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("owner-revoked-runtime-drift"),
    leaseDurationMs: 60_000,
    now: serverNow,
  }), hasCode("schedule_control_activation_owner_acceptance_v2_required"));
  control.close();

  const legacyStoredSnapshot = legacySnapshotFromV2(snapshot);
  const legacySnapshotId = `schedule_activation_snapshot_${legacyStoredSnapshot.snapshotDigest}`;
  let rawDatabase = new DatabaseSync(databasePathValue);
  rawDatabase.prepare("DELETE FROM schedule_activation_snapshots WHERE snapshot_id = ?").run(active.activationSnapshotId);
  rawDatabase.prepare(`
    INSERT INTO schedule_activation_snapshots (
      snapshot_id, snapshot_version, snapshot_digest,
      tenant_scope, employee_id, schedule_id, activation_version,
      registration_version, schedule_version, snapshot_json, created_at,
      snapshot_contract_version, acceptance_candidate_digest,
      acceptance_revision_digest, acceptance_proof_digest, processing_authority_digest
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)
  `).run(
    legacySnapshotId,
    legacyStoredSnapshot.snapshotVersion,
    legacyStoredSnapshot.snapshotDigest,
    legacyStoredSnapshot.tenantScope,
    legacyStoredSnapshot.employeeId,
    legacyStoredSnapshot.scheduleId,
    legacyStoredSnapshot.activationVersion,
    legacyStoredSnapshot.registrationVersion,
    legacyStoredSnapshot.scheduleVersion,
    JSON.stringify(legacyStoredSnapshot),
    legacyStoredSnapshot.createdAt,
    legacyStoredSnapshot.contractVersion,
  );
  rawDatabase.prepare(`
    UPDATE schedule_controls SET activation_snapshot_id = ?, activation_snapshot_digest = ?
    WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
  `).run(
    legacySnapshotId,
    legacyStoredSnapshot.snapshotDigest,
    identityValue.tenantScope,
    identityValue.employeeId,
    identityValue.scheduleId,
  );
  rawDatabase.close();
  control = createRawSqliteScheduleControlRepository({
    databasePath: databasePathValue,
    now: () => serverNow,
    resolveProcessingAuthority: resolver,
    resolveTaskExecutionDefinition: taskResolver,
  });
  assert.deepEqual(control.getActivationSnapshot(legacySnapshotId, {
    tenantScope: identityValue.tenantScope,
  }), legacyStoredSnapshot, "historical v1 snapshots remain readable");
  assert.throws(() => control.resolveActiveActivationSnapshot({
    ...identityValue,
    activationVersion: 1,
    activationSnapshotId: legacySnapshotId,
    activationSnapshotDigest: legacyStoredSnapshot.snapshotDigest,
  }), hasCode("schedule_control_activation_snapshot_binding_mismatch"));
  assert.throws(() => control.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("legacy-v1-active-guard"),
    leaseDurationMs: 60_000,
    now: serverNow,
  }), hasCode("schedule_control_activation_snapshot_binding_mismatch"),
  "active runtime consumers reject even a structurally valid historical v1 snapshot");
  control.close();

  const missingIdentity = { ...identityValue, employeeId: "employee-v2-missing-owner" };
  const missingSnapshot = activationSnapshot(missingIdentity, {
    activatedAt: "2026-08-09T09:10:00.000Z",
    activationVersion: 1,
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  control = createRawSqliteScheduleControlRepository({
    databasePath: `${databasePathValue}.missing`,
    now: () => "2026-08-09T09:10:00.000Z",
    resolveProcessingAuthority: resolver,
    resolveTaskExecutionDefinition: taskResolver,
  });
  const missingAcceptance = activationAcceptanceFixtures.get(missingSnapshot.snapshotDigest);
  control.recordBusinessOwnerAcceptanceV2({
    revision: missingAcceptance,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  });
  assert.throws(() => control.activate({ activationSnapshot: missingSnapshot, expectedControlVersion: 1 }),
    hasCode("schedule_control_activation_registration_required"));
  assert.equal(control.getControl(missingIdentity), null);
  control.close();

  const staleIdentity = { ...identityValue, employeeId: "employee-v2-stale-owner" };
  const staleSnapshot = activationSnapshot(staleIdentity, {
    activatedAt: "2026-08-09T09:20:00.000Z",
    activationVersion: 1,
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  const staleAcceptance = activationAcceptanceFixtures.get(staleSnapshot.snapshotDigest);
  const currentSnapshot = activationSnapshot(staleIdentity, {
    activatedAt: "2026-08-09T09:20:01.000Z",
    activationVersion: 1,
    scheduleVersion: "schedule-v2",
    registrationVersion: 2,
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  const currentAcceptance = activationAcceptanceFixtures.get(currentSnapshot.snapshotDigest);
  control = createRawSqliteScheduleControlRepository({
    databasePath: `${databasePathValue}.stale`,
    now: () => "2026-08-09T09:20:01.000Z",
    resolveProcessingAuthority: resolver,
    resolveTaskExecutionDefinition: taskResolver,
  });
  initializeSnapshotControl(control, staleSnapshot);
  control.recordBusinessOwnerAcceptanceV2({
    revision: staleAcceptance,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  });
  control.recordBusinessOwnerAcceptanceV2({
    revision: currentAcceptance,
    expectedAcceptanceVersion: 1,
    expectedPreviousRevisionDigest: staleAcceptance.revisionDigest,
  });
  assert.throws(() => control.activate({ activationSnapshot: staleSnapshot, expectedControlVersion: 1 }),
    hasCode("schedule_control_activation_owner_acceptance_proof_mismatch"));
  control.close();

  const expiredIdentity = { ...identityValue, employeeId: "employee-v2-expired-owner" };
  const expiredSnapshot = activationSnapshot(expiredIdentity, {
    activatedAt: "2026-08-09T09:30:00.000Z",
    activationVersion: 1,
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  const expiredAcceptance = activationAcceptanceFixtures.get(expiredSnapshot.snapshotDigest);
  control = createRawSqliteScheduleControlRepository({
    databasePath: `${databasePathValue}.expired`,
    now: () => expiredAcceptance.validUntil,
    resolveProcessingAuthority: resolver,
    resolveTaskExecutionDefinition: taskResolver,
  });
  initializeSnapshotControl(control, expiredSnapshot);
  control.recordBusinessOwnerAcceptanceV2({
    revision: expiredAcceptance,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  });
  assert.throws(() => control.activate({ activationSnapshot: expiredSnapshot, expectedControlVersion: 1 }),
    hasCode("schedule_control_activation_owner_acceptance_not_current"));
  control.close();

  const mismatchIdentity = { ...identityValue, employeeId: "employee-v2-processing-drift" };
  const mismatchSnapshot = activationSnapshot(mismatchIdentity, {
    activatedAt: "2026-08-09T09:40:00.000Z",
    activationVersion: 1,
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  const mismatchAcceptance = activationAcceptanceFixtures.get(mismatchSnapshot.snapshotDigest);
  control = createRawSqliteScheduleControlRepository({
    databasePath: `${databasePathValue}.processing`,
    now: () => "2026-08-09T09:40:00.000Z",
    resolveProcessingAuthority: () => null,
    resolveTaskExecutionDefinition: taskResolver,
  });
  initializeSnapshotControl(control, mismatchSnapshot);
  control.recordBusinessOwnerAcceptanceV2({
    revision: mismatchAcceptance,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  });
  assert.throws(() => control.activate({ activationSnapshot: mismatchSnapshot, expectedControlVersion: 1 }),
    hasCode("schedule_control_activation_processing_authority_invalid"));
  control.close();

  const missingTaskIdentity = { ...identityValue, employeeId: "employee-v2-task-definition-missing" };
  const missingTaskSnapshot = activationSnapshot(missingTaskIdentity, {
    activatedAt: "2026-08-09T09:45:00.000Z",
    activationVersion: 1,
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  const missingTaskAcceptance = activationAcceptanceFixtures.get(missingTaskSnapshot.snapshotDigest);
  control = createRawSqliteScheduleControlRepository({
    databasePath: `${databasePathValue}.task-missing`,
    now: () => "2026-08-09T09:45:00.000Z",
    resolveProcessingAuthority: resolver,
    resolveTaskExecutionDefinition: () => null,
  });
  initializeSnapshotControl(control, missingTaskSnapshot);
  control.recordBusinessOwnerAcceptanceV2({
    revision: missingTaskAcceptance,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  });
  assert.throws(() => control.activate({ activationSnapshot: missingTaskSnapshot, expectedControlVersion: 1 }),
    hasCode("schedule_control_activation_task_definition_invalid"));
  assert.equal(control.getActivationSnapshot(
    `schedule_activation_snapshot_${missingTaskSnapshot.snapshotDigest}`,
    { tenantScope: missingTaskIdentity.tenantScope },
  ), null, "missing task definition leaves no activation snapshot behind");
  assert.equal(control.getControl(missingTaskIdentity).activationState, "registered");
  control.close();

  const mismatchedTaskIdentity = { ...identityValue, employeeId: "employee-v2-task-definition-mismatch" };
  const mismatchedTaskSnapshot = activationSnapshot(mismatchedTaskIdentity, {
    activatedAt: "2026-08-09T09:46:00.000Z",
    activationVersion: 1,
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  const mismatchedTaskAcceptance = activationAcceptanceFixtures.get(mismatchedTaskSnapshot.snapshotDigest);
  const mismatchedTaskResolution = structuredClone(taskExecutionDefinitionFixtures.get(
    `${mismatchedTaskIdentity.tenantScope}:${mismatchedTaskSnapshot.executionContractDigest}`,
  ));
  const expectedTaskResultDigest = mismatchedTaskResolution.definition.resultContractDigest;
  mismatchedTaskResolution.definition.resultContractDigest = "0".repeat(64);
  control = createRawSqliteScheduleControlRepository({
    databasePath: `${databasePathValue}.task-mismatch`,
    now: () => "2026-08-09T09:46:00.000Z",
    resolveProcessingAuthority: resolver,
    resolveTaskExecutionDefinition: () => mismatchedTaskResolution,
  });
  initializeSnapshotControl(control, mismatchedTaskSnapshot);
  control.recordBusinessOwnerAcceptanceV2({
    revision: mismatchedTaskAcceptance,
    expectedAcceptanceVersion: 0,
    expectedPreviousRevisionDigest: null,
  });
  assert.throws(() => control.activate({ activationSnapshot: mismatchedTaskSnapshot, expectedControlVersion: 1 }),
    hasCode("schedule_control_activation_task_definition_mismatch"));
  assert.equal(control.getControl(mismatchedTaskIdentity).activationState, "registered");
  mismatchedTaskResolution.definition.resultContractDigest = expectedTaskResultDigest;
  mismatchedTaskResolution.publishedAt = "2026-08-09T09:46:00.001Z";
  assert.throws(() => control.activate({ activationSnapshot: mismatchedTaskSnapshot, expectedControlVersion: 1 }),
    hasCode("schedule_control_activation_task_definition_mismatch"));
  assert.equal(control.getActivationSnapshot(
    `schedule_activation_snapshot_${mismatchedTaskSnapshot.snapshotDigest}`,
    { tenantScope: mismatchedTaskIdentity.tenantScope },
  ), null, "a future-published task definition cannot leave a snapshot behind");
  mismatchedTaskResolution.publishedAt = "2026-08-09T09:45:59.000Z";
  assert.equal(control.activate({ activationSnapshot: mismatchedTaskSnapshot, expectedControlVersion: 1 })
    .activationState, "active", "the same registered control activates after exact authority recovery");
  control.close();

  const legacySnapshot = legacySnapshotFromV2(snapshot);
  control = createRawSqliteScheduleControlRepository({
    databasePath: `${databasePathValue}.legacy-reject`,
    now: () => "2026-08-09T09:00:01.000Z",
    resolveProcessingAuthority: resolver,
    resolveTaskExecutionDefinition: taskResolver,
  });
  assert.throws(() => control.activate({ activationSnapshot: legacySnapshot, expectedControlVersion: 0 }),
    hasCode("schedule_activation_snapshot_v2_fields_invalid"));
  control.close();
}

function testReregistrationBlockers(databasePathValue) {
  const identityValue = {
    tenantScope: "tenant-reregister-blocked",
    employeeId: "employee-reregister-blocked",
    scheduleId: "schedule-reregister-blocked",
  };
  const control = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const active = activatePolicy(control, identityValue, {
    activatedAt: "2026-08-09T09:50:00.000Z",
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  const scanner = control.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("reregister-blocked-scanner"),
    leaseDurationMs: 3_600_000,
    now: "2026-08-09T09:50:00.000Z",
  });
  const intent = submitIntent(control, prepareIntent(control, identityValue, scanner, {
    expectedCursorAfter: "2026-08-09T09:50:00.000Z",
    scheduledFor: "2026-08-09T09:55:00.000Z",
  }));
  claimExecution(control, intent, { owner: "reregister-blocked-run", now: "2026-08-09T09:55:01.000Z" });
  const paused = control.pause({
    ...identityValue,
    expectedControlVersion: active.controlVersion,
    pausedAt: "2026-08-09T09:55:02.000Z",
  });
  const stopped = control.emergencyStop({
    ...identityValue,
    expectedControlVersion: paused.controlVersion,
    ...stopAudit("reregister_blocker_fixture", "验证未收敛账本阻断重登记。"),
    stoppedAt: "2026-08-09T09:55:03.000Z",
  });
  control.close();

  const database = new DatabaseSync(databasePathValue);
  database.prepare(`
    UPDATE schedule_controls
    SET emergency_stop_active = 0, emergency_stop_reason_code = NULL, emergency_stopped_at = NULL
    WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
  `).run(identityValue.tenantScope, identityValue.employeeId, identityValue.scheduleId);
  database.close();

  const reopened = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const pendingActivation = activationSnapshot(identityValue, {
    activatedAt: "2026-08-09T10:00:00.000Z",
    activationVersion: 3,
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  const pendingAcceptance = activationAcceptanceFixtures.get(pendingActivation.snapshotDigest);
  const currentAcceptance = reopened.getBusinessOwnerAcceptance(identityValue);
  reopened.recordBusinessOwnerAcceptanceV2({
    revision: pendingAcceptance,
    expectedAcceptanceVersion: currentAcceptance.acceptanceVersion,
    expectedPreviousRevisionDigest: currentAcceptance.revisionDigest,
  });
  const replacement = activationSnapshot(identityValue, {
    activatedAt: "2026-08-09T10:00:00.000Z",
    activationVersion: 3,
    registrationVersion: 2,
    scheduleVersion: "schedule-v2",
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  const activatePending = (repositoryValue) => repositoryValue.activate({
    activationSnapshot: pendingActivation,
    expectedControlVersion: stopped.control.controlVersion,
  });
  const reregister = () => reopened.initializeRegisteredControl({
    tenantScope: replacement.tenantScope,
    employeeId: replacement.employeeId,
    scheduleId: replacement.scheduleId,
    expectedControlVersion: stopped.control.controlVersion,
    registrationVersion: replacement.registrationVersion,
    scheduleVersion: replacement.scheduleVersion,
    schedulePolicyDigest: replacement.schedulePolicyDigest,
    executionContractDigest: replacement.executionContractDigest,
    maxConcurrentRuns: replacement.maxConcurrentRuns,
    overlapWindowMinutes: replacement.overlapWindowMinutes,
    initializedAt: replacement.createdAt,
  });
  const unchangedControl = reopened.getControl(identityValue);
  assert.throws(reregister, hasCode("schedule_control_registration_reconcile_pending"));
  assert.deepEqual(reopened.getControl(identityValue), unchangedControl, "incomplete intent rejects with zero control mutation");
  assert.throws(() => activatePending(reopened), hasCode("schedule_control_activation_reconcile_pending"));
  assert.deepEqual(reopened.getControl(identityValue), unchangedControl, "pending intent blocks activation with zero control mutation");
  assert.equal(reopened.getActivationSnapshot(`schedule_activation_snapshot_${pendingActivation.snapshotDigest}`, {
    tenantScope: identityValue.tenantScope,
  }), null, "a blocked activation never persists its snapshot");
  reopened.close();

  const isolate = new DatabaseSync(databasePathValue);
  isolate.prepare(`
    UPDATE schedule_run_intents
    SET intent_state = 'terminal_observed', observed_task_status = 'canceled', terminal_at = updated_at
    WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
  `).run(identityValue.tenantScope, identityValue.employeeId, identityValue.scheduleId);
  isolate.close();
  let isolated = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.throws(() => isolated.initializeRegisteredControl({
    tenantScope: replacement.tenantScope,
    employeeId: replacement.employeeId,
    scheduleId: replacement.scheduleId,
    expectedControlVersion: stopped.control.controlVersion,
    registrationVersion: replacement.registrationVersion,
    scheduleVersion: replacement.scheduleVersion,
    schedulePolicyDigest: replacement.schedulePolicyDigest,
    executionContractDigest: replacement.executionContractDigest,
    maxConcurrentRuns: replacement.maxConcurrentRuns,
    overlapWindowMinutes: replacement.overlapWindowMinutes,
    initializedAt: replacement.createdAt,
  }), hasCode("schedule_control_registration_reconcile_pending"), "active/cancel/reconcile execution blocks re-registration");
  assert.throws(() => activatePending(isolated), hasCode("schedule_control_activation_reconcile_pending"),
    "a reconcile-blocked execution blocks activation");
  assert.deepEqual(isolated.getControl(identityValue), unchangedControl);
  isolated.close();

  const isolateOutbox = new DatabaseSync(databasePathValue);
  isolateOutbox.prepare(`
    UPDATE schedule_run_executions
    SET execution_state = 'released', lease_id = NULL, owner_digest = NULL, lease_expires_at = NULL,
        released_at = updated_at
    WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
  `).run(identityValue.tenantScope, identityValue.employeeId, identityValue.scheduleId);
  isolateOutbox.close();
  isolated = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.throws(() => isolated.initializeRegisteredControl({
    tenantScope: replacement.tenantScope,
    employeeId: replacement.employeeId,
    scheduleId: replacement.scheduleId,
    expectedControlVersion: stopped.control.controlVersion,
    registrationVersion: replacement.registrationVersion,
    scheduleVersion: replacement.scheduleVersion,
    schedulePolicyDigest: replacement.schedulePolicyDigest,
    executionContractDigest: replacement.executionContractDigest,
    maxConcurrentRuns: replacement.maxConcurrentRuns,
    overlapWindowMinutes: replacement.overlapWindowMinutes,
    initializedAt: replacement.createdAt,
  }), hasCode("schedule_control_registration_reconcile_pending"), "unsettled cancel outbox blocks re-registration");
  assert.throws(() => activatePending(isolated), hasCode("schedule_control_activation_reconcile_pending"),
    "an unsettled cancel outbox blocks activation");
  assert.deepEqual(isolated.getControl(identityValue), unchangedControl, "all blocker branches preserve the control exactly");
  isolated.close();
}

function testV11ActivationSnapshotMigration(databasePathValue) {
  const identityValue = {
    tenantScope: "tenant-v11-snapshot",
    employeeId: "employee-v11-snapshot",
    scheduleId: "schedule-v11-snapshot",
  };
  let control = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const active = activatePolicy(control, identityValue, {
    activatedAt: "2026-08-09T10:00:00.000Z",
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  const scanner = control.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("v11-snapshot-scanner"),
    leaseDurationMs: 3_600_000,
    now: active.activatedAt,
  });
  const submitted = submitIntent(control, prepareIntent(control, identityValue, scanner, {
    expectedCursorAfter: active.cursorAfter,
    scheduledFor: "2026-08-09T10:15:00.000Z",
  }));
  const execution = claimExecution(control, submitted, {
    owner: "v11-snapshot-worker",
    now: "2026-08-09T10:15:00.001Z",
    taskLeaseExpiresAt: "2026-08-09T11:00:00.000Z",
  });
  control.close();

  const rawDatabase = new DatabaseSync(databasePathValue);
  downgradeActivationSnapshotsToV11(rawDatabase);
  rawDatabase.exec(`
    DELETE FROM schedule_activation_snapshots;
    DROP TABLE IF EXISTS schedule_run_configurations;
    UPDATE schedule_control_schema SET version = 11 WHERE singleton = 1;
  `);
  rawDatabase.close();

  control = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const migratedControl = control.getControl(identityValue);
  assert.equal(migratedControl.activationState, "paused", "all v11 active controls fail closed even with an orphan snapshot");
  assert.equal(migratedControl.controlVersion, active.controlVersion + 1, "migration fences stale control CAS");
  assert.equal(migratedControl.scanner.fencingToken, scanner.fencingToken + 1);
  assert.equal(migratedControl.scanner.leaseId, null);
  const migratedIntent = control.getIntent(submitted.runId, { tenantScope: identityValue.tenantScope });
  assert.equal(migratedIntent.intentState, "reconcile_required");
  assert.equal(migratedIntent.lastErrorCode, "schedule_control_activation_snapshot_v2_required");
  const migratedExecution = control.getRunExecution(execution.runId, { tenantScope: identityValue.tenantScope });
  assert.equal(migratedExecution.executionState, "reconcile_blocked");
  assert.equal(migratedExecution.fencingToken, execution.fencingToken + 1);
  assert.equal(migratedExecution.leaseId, null);
  control.close();
}

function ownerAcceptanceCandidate(identityValue, { scheduleVersion = "schedule-v1" } = {}) {
  const legacy = ownerAcceptanceCandidateV1(identityValue, { scheduleVersion });
  const { candidateDigest: _candidateDigest, contractVersion: _contractVersion, ...body } = legacy;
  const processing = createScheduleResultProcessingBinding({
    resultContractDigest: body.resultContractDigest,
    alertContractDigest: body.alertContractDigest,
    retentionDefinitionDigest: digest(`owner-retention-${scheduleVersion}`),
  });
  return createScheduleBusinessOwnerAcceptanceCandidateV2({
    ...body,
    contractVersion: "schedule-business-owner-acceptance-candidate.v2",
    retentionDefinitionDigest: processing.retentionDefinitionDigest,
    processingAuthorityDigest: processing.processingAuthorityDigest,
  });
}

function ownerAcceptanceCandidateV1(identityValue, { scheduleVersion = "schedule-v1" } = {}) {
  const registrationVersion = scheduleVersion === "schedule-v1" ? 1 : 2;
  const schedulePolicyDigest = digest(`owner-policy-${scheduleVersion}`);
  const executionContractDigest = digest(`owner-execution-${scheduleVersion}`);
  const taskBindingDigest = digest(`owner-binding-${scheduleVersion}`);
  const legacy = createScheduleBusinessOwnerAcceptanceCandidate({
    contractVersion: "schedule-business-owner-acceptance-candidate.v1",
    ...identityValue,
    employeeVersion: `employee-${scheduleVersion}`,
    scheduleVersion,
    registrationVersion,
    registrarSubjectDigest: digest("owner-registrar"),
    taskDefinitionId: "task-owner-review",
    schedulePolicyDigest,
    executionContractDigest,
    taskBindingDigest,
    providerTrial: {
      dryRunId: `dry-run-${scheduleVersion}`,
      attemptSequence: registrationVersion,
      dryRunVersion: registrationVersion,
      registrationVersion,
      scheduleVersion,
      employeeVersion: `employee-${scheduleVersion}`,
      schedulePolicyDigest,
      executionContractDigest,
      taskBindingDigest,
      outcome: "passed",
      evidenceDigest: digest(`owner-trial-${scheduleVersion}`),
      canonicalTaskId: `task-owner-trial-${scheduleVersion}`,
      canonicalTaskRevision: registrationVersion,
      canonicalTaskStatus: "completed",
      passedAt: "2026-08-09T08:00:00.000Z",
    },
    providerTimeoutPolicy: {
      contractVersion: "provider-timeout-policy.v1",
      policyVersion: "timeout-v1",
      connectMs: 15_000,
      firstSemanticOutputMs: 60_000,
      streamIdleMs: 60_000,
      requestTotalMs: 300_000,
      taskExecutionTotalMs: 600_000,
    },
    resultContractDigest: digest(`owner-result-${scheduleVersion}`),
    alertContractDigest: digest(`owner-alert-${scheduleVersion}`),
    writebackContractDigest: digest(`owner-writeback-${scheduleVersion}`),
    ownerAssignment: {
      contractVersion: "digital-employee-business-owner-assignment.v1",
      role: "businessOwner",
      assigneeType: "user",
      assignmentVersion: 1,
      assigneeSubjectDigest: digest("owner-subject"),
      assignmentDigest: digest("owner-assignment"),
    },
    ownerAuthorityValidUntil: "2026-08-10T08:30:00.000Z",
    ownerAuthorization: {
      issuer: "enterprise-sso",
      subjectDigest: digest("owner-subject"),
      authorizationDigest: digest("owner-authorization"),
      permissionDigest: digest("owner-permission"),
      ownerMembershipDigest: digest("owner-membership"),
    },
    personnelAuthority: {
      contractVersion: "personnel-owner-authority.v1",
      authorityVersion: "personnel-v1",
      authorityDigest: digest("owner-personnel-authority"),
      ownerMembershipDigest: digest("owner-membership"),
    },
    acceptancePolicy: {
      contractVersion: "schedule-business-owner-acceptance-policy.v1",
      policyVersion: "owner-policy-v1",
      maxValiditySeconds: 86_400,
      policyDigest: digest("owner-acceptance-policy"),
    },
    readiness: {
      contractVersion: "schedule-pre-owner-readiness.v1",
      readinessVersion: registrationVersion,
      readinessDigest: digest(`owner-readiness-${scheduleVersion}`),
    },
  });
  return legacy;
}

function ownerAcceptanceRevision(candidate, acceptanceVersion, decision) {
  const decidedAt = new Date(Date.parse("2026-08-09T08:01:00.000Z") + acceptanceVersion * 1_000).toISOString();
  return createScheduleBusinessOwnerAcceptanceRevisionV2({
    acceptanceVersion,
    actor: structuredClone(candidate.ownerAuthorization),
    candidate,
    decidedAt,
    decision,
    validUntil: new Date(Date.parse(decidedAt) + 86_400_000).toISOString(),
  });
}

function ownerAcceptanceRevisionV1(candidate, acceptanceVersion, decision) {
  const decidedAt = new Date(Date.parse("2026-08-09T08:01:00.000Z") + acceptanceVersion * 1_000).toISOString();
  return createScheduleBusinessOwnerAcceptanceRevision({
    acceptanceVersion,
    actor: structuredClone(candidate.ownerAuthorization),
    candidate,
    decidedAt,
    decision,
    validUntil: new Date(Date.parse(decidedAt) + 86_400_000).toISOString(),
  });
}

function testRunResultReceiptLedger(databasePathValue) {
  const identityValue = {
    tenantScope: "tenant-result-receipt",
    employeeId: "employee-result-receipt",
    scheduleId: "schedule-result-receipt",
  };
  let control = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const active = activatePolicy(control, identityValue, {
    activatedAt: "2026-08-09T15:00:00.000Z",
    maxConcurrentRuns: 10,
    overlapWindowMinutes: 0,
  });
  const scanner = control.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("result-receipt-scanner"),
    leaseDurationMs: 3_600_000,
    now: active.activatedAt,
  });
  let cursor = active.activatedAt;
  const context = (minute, owner) => {
    const scheduledFor = `2026-08-09T15:${String(minute).padStart(2, "0")}:00.000Z`;
    const submitted = submitIntent(control, prepareIntent(control, identityValue, scanner, {
      expectedCursorAfter: cursor,
      scheduledFor,
    }));
    cursor = scheduledFor;
    const claimed = claimExecution(control, submitted, {
      owner,
      now: `2026-08-09T15:${String(minute).padStart(2, "0")}:00.002Z`,
      taskLeaseExpiresAt: "2026-08-09T16:00:00.000Z",
    });
    const execution = control.prepareRunExecutionEffectDispatch({
      tenantScope: claimed.tenantScope,
      runId: claimed.runId,
      expectedExecutionVersion: claimed.executionVersion,
      ...dualRunLease(claimed),
      preparedAt: `2026-08-09T15:${String(minute).padStart(2, "0")}:00.003Z`,
    });
    return { submitted, execution, recordedAt: `2026-08-09T15:${String(minute).padStart(2, "0")}:00.004Z` };
  };
  const receiptInput = ({ submitted, execution, recordedAt }, overrides = {}) => ({
    tenantScope: submitted.tenantScope,
    runId: submitted.runId,
    executionTaskId: submitted.executionTaskId,
    expectedIntentVersion: submitted.intentVersion,
    expectedExecutionVersion: execution.executionVersion,
    ...dualRunLease(execution),
    activationSnapshotId: submitted.activationSnapshotId,
    activationSnapshotDigest: submitted.activationSnapshotDigest,
    operationReceiptEvidenceDigest: digest(`operations:${submitted.runId}`),
    receiptEffectState: "settled",
    outcome: "parsed_result",
    resultEvidenceDigest: digest(`result:${submitted.runId}`),
    recordedAt,
    ...overrides,
  });

  const firstContext = context(5, "result-receipt-worker-1");
  const firstInput = receiptInput(firstContext);
  assert.equal(firstContext.execution.resultReceiptRequirement, "required");
  assert.equal(control.getRunResultReceipt(firstContext.submitted.runId, {
    tenantScope: identityValue.tenantScope,
  }), null);
  assert.equal(control.getRunResultReceipt(firstContext.submitted.runId, { tenantScope: "tenant-other" }), null);
  assert.throws(() => control.recordRunResultReceipt({ ...firstInput, rawOutput: "forbidden" }),
    hasCode("schedule_control_run_result_receipt_invalid"));
  assert.throws(() => control.recordRunResultReceipt({ ...firstInput, employeeId: "employee-other" }),
    hasCode("schedule_control_run_result_receipt_invalid"));
  assert.throws(() => control.recordRunResultReceipt({ ...firstInput, scheduleId: "schedule-other" }),
    hasCode("schedule_control_run_result_receipt_invalid"));
  assert.throws(() => control.recordRunResultReceipt({ ...firstInput, tenantScope: "tenant-other" }),
    hasCode("schedule_control_intent_not_found"));
  assert.throws(() => control.recordRunResultReceipt({ ...firstInput, expectedExecutionVersion: 999 }),
    hasCode("schedule_control_run_result_receipt_fenced"));
  assert.throws(() => control.recordRunResultReceipt({
    ...firstInput,
    activationSnapshotDigest: digest("wrong-result-snapshot"),
  }), hasCode("schedule_control_run_result_receipt_fenced"));
  assert.throws(() => control.recordRunResultReceipt({ ...firstInput, fencingToken: firstInput.fencingToken + 1 }),
    hasCode("schedule_control_run_result_receipt_fenced"));
  for (const invalid of [
    { outcome: "parsed_result", resultEvidenceDigest: null },
    { outcome: "parse_failed", resultEvidenceDigest: digest("forbidden-parse-result") },
    { outcome: "no_result_safe", receiptEffectState: "reconcile_required", resultEvidenceDigest: null },
    { outcome: "unknown", receiptEffectState: "settled", resultEvidenceDigest: null },
    { outcome: "unknown", receiptEffectState: "reconcile_required", resultEvidenceDigest: digest("forbidden-unknown") },
  ]) assert.throws(() => control.recordRunResultReceipt({ ...firstInput, ...invalid }),
    hasCode("schedule_control_run_result_evidence_invalid"));

  const beforeIntent = control.getIntent(firstContext.submitted.runId, { tenantScope: identityValue.tenantScope });
  const beforeExecution = control.getRunExecution(firstContext.submitted.runId, { tenantScope: identityValue.tenantScope });
  const first = control.recordRunResultReceipt(firstInput);
  assert.equal(first.created, true);
  assert.equal(first.execution.executionVersion, beforeExecution.executionVersion + 1);
  assert.equal(first.execution.executionState, beforeExecution.executionState);
  assert.equal(first.execution.executionPhase, beforeExecution.executionPhase);
  assert.equal(first.execution.leaseId, beforeExecution.leaseId);
  assert.deepEqual(control.getIntent(firstContext.submitted.runId, { tenantScope: identityValue.tenantScope }), beforeIntent);
  assert.match(first.receipt.resultReceiptDigest, /^[a-f0-9]{64}$/);
  assert.match(first.receipt.leaseBindingDigest, /^[a-f0-9]{64}$/);
  assert.equal(first.receipt.employeeId, identityValue.employeeId);
  assert.equal(first.receipt.scheduleId, identityValue.scheduleId);
  assert.deepEqual(control.getRunResultReceipt(firstContext.submitted.runId, {
    tenantScope: identityValue.tenantScope,
  }), first.receipt);
  const firstTerminalEvidence = projectScheduleRunTerminalEvidence({
    receipt: first.receipt,
    canonicalTaskStatus: "completed",
  });
  assert.throws(() => projectScheduleRunTerminalEvidence({
    receipt: first.receipt,
    canonicalTaskStatus: "failed",
  }), hasCode("schedule_control_run_result_terminal_status_conflict"));

  const finalized = control.finalizeRunExecution({
    tenantScope: identityValue.tenantScope,
    runId: firstContext.submitted.runId,
    expectedIntentVersion: firstContext.submitted.intentVersion,
    expectedExecutionVersion: first.execution.executionVersion,
    ...dualRunLease(first.execution),
    canonicalTaskRevision: 3,
    canonicalTaskStatus: "completed",
    receiptEffectState: "settled",
    receiptEvidenceDigest: firstInput.operationReceiptEvidenceDigest,
    resultReceiptDigest: first.receipt.resultReceiptDigest,
    canonicalTerminalEvidenceDigest: firstTerminalEvidence.terminalEvidenceDigest,
    finalizedAt: "2026-08-09T15:05:00.005Z",
  });
  const replay = control.recordRunResultReceipt({ ...firstInput, recordedAt: "2026-08-09T15:05:10.000Z" });
  assert.equal(replay.created, false);
  assert.equal(replay.receipt.recordedAt, firstInput.recordedAt);
  assert.equal(replay.receipt.resultReceiptDigest, first.receipt.resultReceiptDigest);
  assert.equal(replay.execution.executionVersion, finalized.execution.executionVersion);
  assert.equal(replay.execution.executionState, "released");
  assert.equal(replay.execution.resultReceiptDigest, first.receipt.resultReceiptDigest);
  assert.equal(replay.execution.canonicalTerminalEvidenceDigest, firstTerminalEvidence.terminalEvidenceDigest);
  assert.throws(() => control.recordRunResultReceipt({
    ...firstInput,
    operationReceiptEvidenceDigest: digest("different-operation-evidence"),
    recordedAt: "2026-08-09T15:05:11.000Z",
  }), hasCode("schedule_control_run_result_receipt_conflict"));

  for (const [minute, owner, overrides] of [
    [10, "result-receipt-worker-2", { receiptEffectState: "reconcile_required" }],
    [15, "result-receipt-worker-3", { outcome: "parse_failed", resultEvidenceDigest: null }],
    [20, "result-receipt-worker-4", {
      outcome: "parse_failed", receiptEffectState: "reconcile_required", resultEvidenceDigest: null,
    }],
    [25, "result-receipt-worker-5", { outcome: "no_result_safe", resultEvidenceDigest: null }],
    [30, "result-receipt-worker-6", {
      outcome: "unknown", receiptEffectState: "reconcile_required", resultEvidenceDigest: null,
    }],
  ]) {
    const accepted = control.recordRunResultReceipt(receiptInput(context(minute, owner), overrides));
    assert.equal(accepted.created, true);
    assert.equal(accepted.receipt.outcome, overrides.outcome || "parsed_result");
    assert.equal(accepted.receipt.receiptEffectState, overrides.receiptEffectState || "settled");
  }

  const recoveryContext = context(35, "result-receipt-recovery-worker");
  const recoverySnapshot = control.getActivationSnapshot(recoveryContext.submitted.activationSnapshotId, {
    tenantScope: identityValue.tenantScope,
  });
  const recoveryEvidence = processingOutcomeEvidence(recoveryContext, recoverySnapshot);
  const recoveryExecutionBefore = control.getRunExecution(recoveryContext.submitted.runId, {
    tenantScope: identityValue.tenantScope,
  });
  control.close();
  control = createSqliteScheduleControlRepository({
    databasePath: databasePathValue,
    now: () => "2026-08-09T16:00:00.000Z",
    resolveResultProcessingOutcome: ({ tenantScope, runId }) =>
      tenantScope === identityValue.tenantScope && runId === recoveryContext.submitted.runId
        ? recoveryEvidence
        : null,
  });
  const adopted = control.adoptRunResultReceiptForReconciliation({
    tenantScope: identityValue.tenantScope,
    runId: recoveryContext.submitted.runId,
    expectedIntentVersion: recoveryContext.submitted.intentVersion,
    expectedExecutionVersion: recoveryContext.execution.executionVersion,
  });
  assert.equal(adopted.created, true);
  assert.equal(adopted.receipt.outcome, "parsed_result");
  assert.equal(adopted.receipt.receiptEffectState, "reconcile_required");
  assert.equal(adopted.receipt.resultEvidenceDigest, recoveryEvidence.outcome.resultEvidenceDigest);
  assert.equal(adopted.execution.executionState, "reconcile_blocked");
  assert.equal(adopted.execution.leaseId, null);
  assert.equal(adopted.execution.ownerDigest, null);
  assert.equal(adopted.execution.taskLeaseId, recoveryExecutionBefore.taskLeaseId);
  assert.equal(adopted.execution.taskOwnerDigest, recoveryExecutionBefore.taskOwnerDigest);
  assert.equal(adopted.execution.taskFencingToken, recoveryExecutionBefore.taskFencingToken);
  assert.equal(adopted.execution.releasedAt, null);
  const adoptedReplay = control.adoptRunResultReceiptForReconciliation({
    tenantScope: identityValue.tenantScope,
    runId: recoveryContext.submitted.runId,
    expectedIntentVersion: recoveryContext.submitted.intentVersion,
    expectedExecutionVersion: recoveryContext.execution.executionVersion,
  });
  assert.equal(adoptedReplay.created, false);
  assert.deepEqual(adoptedReplay.receipt, adopted.receipt);

  const liveContext = context(40, "result-receipt-live-worker");
  const liveSnapshot = control.getActivationSnapshot(liveContext.submitted.activationSnapshotId, {
    tenantScope: identityValue.tenantScope,
  });
  control.close();
  control = createSqliteScheduleControlRepository({
    databasePath: databasePathValue,
    now: () => "2026-08-09T15:40:30.000Z",
    resolveResultProcessingOutcome: () => processingOutcomeEvidence(liveContext, liveSnapshot),
  });
  assert.throws(() => control.adoptRunResultReceiptForReconciliation({
    tenantScope: identityValue.tenantScope,
    runId: liveContext.submitted.runId,
    expectedIntentVersion: liveContext.submitted.intentVersion,
    expectedExecutionVersion: liveContext.execution.executionVersion,
  }), hasCode("schedule_control_run_result_receipt_adoption_fenced"));
  assert.equal(control.getRunResultReceipt(liveContext.submitted.runId, {
    tenantScope: identityValue.tenantScope,
  }), null);
  assert.equal(control.getRunExecution(liveContext.submitted.runId, {
    tenantScope: identityValue.tenantScope,
  }).executionState, "active");

  const rejectedContext = context(45, "result-receipt-rejected-worker");
  const rejectedSnapshot = control.getActivationSnapshot(rejectedContext.submitted.activationSnapshotId, {
    tenantScope: identityValue.tenantScope,
  });
  const parseFailedEvidence = processingOutcomeEvidence(rejectedContext, rejectedSnapshot, {
    outcome: {
      contractVersion: "schedule-result-processing-outcome-evidence.v1",
      state: "parse_failed",
      processingEvidenceDigest: digest(`processing-evidence-${rejectedContext.submitted.runId}`),
      resultEvidenceDigest: null,
      safeFailureCode: "result_contract_rejected",
      processedAt: "2026-08-09T15:59:59.000Z",
    },
  });
  control.close();
  control = createSqliteScheduleControlRepository({
    databasePath: databasePathValue,
    now: () => "2026-08-09T16:00:00.000Z",
    resolveResultProcessingOutcome: () => ({
      ...parseFailedEvidence,
      binding: { ...parseFailedEvidence.binding, canonicalTaskId: "task-wrong" },
    }),
  });
  assert.throws(() => control.adoptRunResultReceiptForReconciliation({
    tenantScope: identityValue.tenantScope,
    runId: rejectedContext.submitted.runId,
    expectedIntentVersion: rejectedContext.submitted.intentVersion,
    expectedExecutionVersion: rejectedContext.execution.executionVersion,
  }), hasCode("schedule_control_run_result_processing_binding_mismatch"));
  assert.equal(control.getRunResultReceipt(rejectedContext.submitted.runId, {
    tenantScope: identityValue.tenantScope,
  }), null);
  assert.equal(control.getRunExecution(rejectedContext.submitted.runId, {
    tenantScope: identityValue.tenantScope,
  }).executionState, "active");
  control.close();
  control = createSqliteScheduleControlRepository({
    databasePath: databasePathValue,
    now: () => "2026-08-09T16:00:00.000Z",
    resolveResultProcessingOutcome: () => parseFailedEvidence,
  });
  const adoptedParseFailure = control.adoptRunResultReceiptForReconciliation({
    tenantScope: identityValue.tenantScope,
    runId: rejectedContext.submitted.runId,
    expectedIntentVersion: rejectedContext.submitted.intentVersion,
    expectedExecutionVersion: rejectedContext.execution.executionVersion,
  });
  assert.equal(adoptedParseFailure.receipt.outcome, "parse_failed");
  assert.equal(adoptedParseFailure.receipt.resultEvidenceDigest, null);
  assert.equal(adoptedParseFailure.execution.executionState, "reconcile_blocked");

  control.close();
  control = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.deepEqual(control.getRunResultReceipt(firstContext.submitted.runId, {
    tenantScope: identityValue.tenantScope,
  }), first.receipt);
  control.close();

  const raw = new DatabaseSync(databasePathValue);
  const serialized = JSON.stringify(raw.prepare("SELECT * FROM schedule_run_result_receipts").all());
  assert.equal(/payload|prompt|credential|raw_output|contact|email/i.test(serialized), false);
  raw.prepare("UPDATE schedule_run_result_receipts SET employee_id=? WHERE run_id=?")
    .run("employee-other", firstContext.submitted.runId);
  raw.close();
  let corrupt = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.throws(() => corrupt.getRunResultReceipt(firstContext.submitted.runId, {
    tenantScope: identityValue.tenantScope,
  }), hasCode("schedule_control_run_result_receipt_corrupt"));
  corrupt.close();
  const repairEmployee = new DatabaseSync(databasePathValue);
  repairEmployee.prepare("UPDATE schedule_run_result_receipts SET employee_id=? WHERE run_id=?")
    .run(identityValue.employeeId, firstContext.submitted.runId);
  repairEmployee.prepare("UPDATE schedule_run_result_receipts SET schedule_id=? WHERE run_id=?")
    .run("schedule-other", firstContext.submitted.runId);
  repairEmployee.close();
  corrupt = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.throws(() => corrupt.getRunResultReceipt(firstContext.submitted.runId, {
    tenantScope: identityValue.tenantScope,
  }), hasCode("schedule_control_run_result_receipt_corrupt"));
  corrupt.close();
  const repairSchedule = new DatabaseSync(databasePathValue);
  repairSchedule.prepare("UPDATE schedule_run_result_receipts SET schedule_id=? WHERE run_id=?")
    .run(identityValue.scheduleId, firstContext.submitted.runId);
  repairSchedule.prepare("UPDATE schedule_run_result_receipts SET lease_binding_digest=? WHERE run_id=?")
    .run(digest("tampered-lease-binding"), firstContext.submitted.runId);
  repairSchedule.close();
  corrupt = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.throws(() => corrupt.getRunResultReceipt(firstContext.submitted.runId, {
    tenantScope: identityValue.tenantScope,
  }), hasCode("schedule_control_run_result_receipt_corrupt"));
  corrupt.close();

  const migrationPath = `${databasePathValue}.v8`;
  let migration = createSqliteScheduleControlRepository({ databasePath: migrationPath });
  migration.close();
  const legacy = new DatabaseSync(migrationPath);
  downgradeActivationSnapshotsToV11(legacy);
  legacy.exec(`ALTER TABLE schedule_run_executions DROP COLUMN canonical_terminal_evidence_digest;
    ALTER TABLE schedule_run_executions DROP COLUMN result_receipt_digest;
    ALTER TABLE schedule_run_executions DROP COLUMN result_receipt_requirement;
    ALTER TABLE schedule_business_owner_acceptance_revisions DROP COLUMN acceptance_contract_version;
    DROP TABLE schedule_run_result_receipts;
    DROP TABLE IF EXISTS schedule_run_configurations;
    UPDATE schedule_control_schema SET version=8 WHERE singleton=1`);
  legacy.close();
  migration = createSqliteScheduleControlRepository({ databasePath: migrationPath });
  assert.equal(migration.getRunResultReceipt("run-none", { tenantScope: "tenant-none" }), null);
  migration.close();
  const migrated = new DatabaseSync(migrationPath, { readOnly: true });
  assert.equal(migrated.prepare("SELECT version FROM schedule_control_schema WHERE singleton=1").get().version, 15);
  assert.equal(migrated.prepare("SELECT count(*) AS count FROM schedule_run_result_receipts").get().count, 0);
  migrated.close();

  const unsafePath = `${databasePathValue}.v8-unsafe`;
  let unsafe = createSqliteScheduleControlRepository({ databasePath: unsafePath });
  unsafe.close();
  const unsafeRaw = new DatabaseSync(unsafePath);
  downgradeActivationSnapshotsToV11(unsafeRaw);
  unsafeRaw.exec(`DROP TABLE schedule_run_result_receipts;
    ALTER TABLE schedule_business_owner_acceptance_revisions DROP COLUMN acceptance_contract_version;
    CREATE TABLE schedule_run_result_receipts (run_id TEXT PRIMARY KEY);
    DROP TABLE IF EXISTS schedule_run_configurations;
    UPDATE schedule_control_schema SET version=8 WHERE singleton=1`);
  unsafeRaw.close();
  assert.throws(() => createSqliteScheduleControlRepository({ databasePath: unsafePath }),
    /unsafe preexisting schedule control SQLite v9 result receipt schema/);
  const unsafeInspect = new DatabaseSync(unsafePath, { readOnly: true });
  assert.equal(unsafeInspect.prepare("SELECT version FROM schedule_control_schema WHERE singleton=1").get().version, 8);
  unsafeInspect.close();

  const preexistingV10Path = `${databasePathValue}.v9-preexisting-v10`;
  let preexistingV10 = createSqliteScheduleControlRepository({ databasePath: preexistingV10Path });
  preexistingV10.close();
  const preexistingV10Raw = new DatabaseSync(preexistingV10Path);
  downgradeActivationSnapshotsToV11(preexistingV10Raw);
  preexistingV10Raw.exec(`
    ALTER TABLE schedule_business_owner_acceptance_revisions DROP COLUMN acceptance_contract_version;
    DROP TABLE IF EXISTS schedule_run_configurations;
    UPDATE schedule_control_schema SET version=9 WHERE singleton=1
  `);
  preexistingV10Raw.close();
  assert.throws(() => createSqliteScheduleControlRepository({ databasePath: preexistingV10Path }),
    /unsafe preexisting schedule control SQLite v10 result receipt requirement schema/);
  const preexistingV10Inspect = new DatabaseSync(preexistingV10Path, { readOnly: true });
  assert.equal(preexistingV10Inspect.prepare("SELECT version FROM schedule_control_schema WHERE singleton=1").get().version, 9);
  preexistingV10Inspect.close();
}

function runExecutionAdmissionTests(databasePathValue) {
  const admissionRepository = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  try {
    const maxIdentity = {
      tenantScope: "tenant-admission",
      employeeId: "employee-max",
      scheduleId: "schedule-max",
    };
    activatePolicy(admissionRepository, maxIdentity, {
      activatedAt: "2026-08-09T02:00:00.000Z",
      maxConcurrentRuns: 1,
      overlapWindowMinutes: 0,
    });
    const maxLease = admissionRepository.claimScannerLease({
      ...maxIdentity,
      ownerDigest: digest("max-scanner"),
      leaseDurationMs: 3_600_000,
      now: "2026-08-09T02:00:00.000Z",
    });
    const preparedOnly = prepareIntent(admissionRepository, maxIdentity, maxLease, {
      expectedCursorAfter: "2026-08-09T02:00:00.000Z",
      scheduledFor: "2026-08-09T02:15:00.000Z",
    });
    const second = prepareIntent(admissionRepository, maxIdentity, maxLease, {
      expectedCursorAfter: "2026-08-09T02:15:00.000Z",
      scheduledFor: "2026-08-09T02:30:00.000Z",
    });
    const submittedSecond = submitIntent(admissionRepository, second);
    const activeSecond = claimExecution(admissionRepository, submittedSecond, { owner: "max-run-b", now: "2026-08-09T02:30:01.000Z" });
    assert.equal(activeSecond.admissionOutcome, "admitted", "a prepared intent does not consume execution concurrency");
    const submittedFirst = submitIntent(admissionRepository, preparedOnly);
    const skippedFirst = claimExecution(admissionRepository, submittedFirst, { owner: "max-run-a", now: "2026-08-09T02:30:02.000Z" });
    assert.equal(skippedFirst.executionState, "skipped_admission");
    assert.equal(skippedFirst.admissionOutcome, "skipped_max_concurrency");
    assert.equal(skippedFirst.leaseId, null);
    assert.equal(skippedFirst.taskLeaseExpiresAt, "2026-08-10T00:00:00.000Z");
    assert.throws(() => admissionRepository.markSubmitted({
      tenantScope: skippedFirst.tenantScope,
      runId: skippedFirst.runId,
      expectedIntentVersion: submittedFirst.intentVersion,
      executionTaskId: skippedFirst.executionTaskId,
      submittedAt: "2026-08-09T02:30:03.000Z",
    }), hasCode("schedule_control_intent_transition_invalid"));
    const releasedSecond = admissionRepository.releaseRunExecution({
      tenantScope: activeSecond.tenantScope,
      runId: activeSecond.runId,
      leaseId: activeSecond.leaseId,
      ownerDigest: activeSecond.ownerDigest,
      fencingToken: activeSecond.fencingToken,
      taskFencingToken: activeSecond.taskFencingToken,
      taskStatus: "completed",
      releasedAt: "2026-08-09T02:31:00.000Z",
    });
    assert.equal(releasedSecond.executionState, "released");
    const third = submitIntent(admissionRepository, prepareIntent(admissionRepository, maxIdentity, maxLease, {
      expectedCursorAfter: "2026-08-09T02:30:00.000Z",
      scheduledFor: "2026-08-09T02:45:00.000Z",
    }));
    const activeMaxThird = claimExecution(admissionRepository, third, { owner: "max-run-c", now: "2026-08-09T02:45:01.000Z" });
    assert.equal(activeMaxThird.admissionOutcome, "admitted", "a released execution no longer consumes max concurrency");
    assert.equal(admissionRepository.renewRunExecution({
      tenantScope: activeMaxThird.tenantScope,
      runId: activeMaxThird.runId,
      leaseId: activeMaxThird.leaseId,
      ownerDigest: activeMaxThird.ownerDigest,
      fencingToken: activeMaxThird.fencingToken,
      taskLeaseId: activeMaxThird.taskLeaseId,
      taskOwnerDigest: activeMaxThird.taskOwnerDigest,
      taskFencingToken: activeMaxThird.taskFencingToken,
      taskLeaseExpiresAt: activeMaxThird.taskLeaseExpiresAt,
      leaseDurationMs: 60_000,
      now: activeMaxThird.leaseExpiresAt,
    }), null, "a run lease is stale at its exact expiry boundary");

    const maxNIdentity = {
      tenantScope: "tenant-admission",
      employeeId: "employee-max-n",
      scheduleId: "schedule-max-n",
    };
    activatePolicy(admissionRepository, maxNIdentity, {
      activatedAt: "2026-08-09T01:00:00.000Z",
      maxConcurrentRuns: 2,
      overlapWindowMinutes: 0,
    });
    const maxNLease = admissionRepository.claimScannerLease({
      ...maxNIdentity,
      ownerDigest: digest("max-n-scanner"),
      leaseDurationMs: 3_600_000,
      now: "2026-08-09T01:00:00.000Z",
    });
    let maxNCursor = "2026-08-09T01:00:00.000Z";
    const maxNClaims = [];
    for (const [index, slot] of [
      "2026-08-09T01:10:00.000Z",
      "2026-08-09T01:20:00.000Z",
      "2026-08-09T01:30:00.000Z",
    ].entries()) {
      const intent = submitIntent(admissionRepository, prepareIntent(admissionRepository, maxNIdentity, maxNLease, {
        expectedCursorAfter: maxNCursor,
        scheduledFor: slot,
      }));
      maxNCursor = slot;
      maxNClaims.push(claimExecution(admissionRepository, intent, {
        owner: `max-n-run-${index}`,
        now: new Date(Date.parse(slot) + 1).toISOString(),
      }));
    }
    assert.deepEqual(
      maxNClaims.map((item) => item.admissionOutcome),
      ["admitted", "admitted", "skipped_max_concurrency"],
      "maxConcurrentRuns=N admits exactly N active executions",
    );

    const overlapIdentity = {
      tenantScope: "tenant-admission",
      employeeId: "employee-overlap",
      scheduleId: "schedule-overlap",
    };
    activatePolicy(admissionRepository, overlapIdentity, {
      activatedAt: "2026-08-09T03:00:00.000Z",
      maxConcurrentRuns: 2,
      overlapWindowMinutes: 30,
    });
    const overlapLease = admissionRepository.claimScannerLease({
      ...overlapIdentity,
      ownerDigest: digest("overlap-scanner"),
      leaseDurationMs: 7_200_000,
      now: "2026-08-09T03:00:00.000Z",
    });
    const overlapFirst = submitIntent(admissionRepository, prepareIntent(admissionRepository, overlapIdentity, overlapLease, {
      expectedCursorAfter: "2026-08-09T03:00:00.000Z",
      scheduledFor: "2026-08-09T03:15:00.000Z",
    }));
    const activeOverlap = claimExecution(admissionRepository, overlapFirst, { owner: "overlap-run-a", now: "2026-08-09T03:15:01.000Z" });
    const overlapSecond = submitIntent(admissionRepository, prepareIntent(admissionRepository, overlapIdentity, overlapLease, {
      expectedCursorAfter: "2026-08-09T03:15:00.000Z",
      scheduledFor: "2026-08-09T03:30:00.000Z",
    }));
    assert.equal(
      claimExecution(admissionRepository, overlapSecond, { owner: "overlap-run-b", now: "2026-08-09T03:30:01.000Z" }).admissionOutcome,
      "skipped_overlap_window",
    );
    admissionRepository.releaseRunExecution({
      tenantScope: activeOverlap.tenantScope,
      runId: activeOverlap.runId,
      leaseId: activeOverlap.leaseId,
      ownerDigest: activeOverlap.ownerDigest,
      fencingToken: activeOverlap.fencingToken,
      taskFencingToken: activeOverlap.taskFencingToken,
      taskStatus: "completed",
      releasedAt: "2026-08-09T03:31:00.000Z",
    });
    const overlapThird = submitIntent(admissionRepository, prepareIntent(admissionRepository, overlapIdentity, overlapLease, {
      expectedCursorAfter: "2026-08-09T03:30:00.000Z",
      scheduledFor: "2026-08-09T03:45:00.000Z",
    }));
    const activeThird = claimExecution(admissionRepository, overlapThird, { owner: "overlap-run-c", now: "2026-08-09T03:45:01.000Z" });
    assert.equal(activeThird.admissionOutcome, "admitted", "overlap is not a cooldown after the prior execution is terminal");
    const blockedThird = admissionRepository.markRunExecutionReconcileBlocked({
      tenantScope: activeThird.tenantScope,
      runId: activeThird.runId,
      leaseId: activeThird.leaseId,
      ownerDigest: activeThird.ownerDigest,
      fencingToken: activeThird.fencingToken,
      taskFencingToken: activeThird.taskFencingToken,
      errorCode: "effect_outcome_unknown",
      blockedAt: "2026-08-09T03:45:02.000Z",
    });
    assert.equal(blockedThird.executionState, "reconcile_blocked");
    const overlapFourth = submitIntent(admissionRepository, prepareIntent(admissionRepository, overlapIdentity, overlapLease, {
      expectedCursorAfter: "2026-08-09T03:45:00.000Z",
      scheduledFor: "2026-08-09T04:00:00.000Z",
    }));
    assert.equal(
      claimExecution(admissionRepository, overlapFourth, { owner: "overlap-run-d", now: "2026-08-09T04:00:01.000Z" }).admissionOutcome,
      "skipped_overlap_window",
      "an unknown effect blocks an intersecting source window without consuming max concurrency",
    );

    const futureIdentity = {
      tenantScope: "tenant-admission",
      employeeId: "employee-future",
      scheduleId: "schedule-future",
    };
    activatePolicy(admissionRepository, futureIdentity, {
      activatedAt: "2026-08-09T06:00:00.000Z",
      maxConcurrentRuns: 1,
      overlapWindowMinutes: 0,
    });
    const futureLease = admissionRepository.claimScannerLease({
      ...futureIdentity,
      ownerDigest: digest("future-scanner"),
      leaseDurationMs: 3_600_000,
      now: "2026-08-09T06:00:00.000Z",
    });
    assert.throws(() => admissionRepository.commitCursorAndPrepareIntent({
      ...futureIdentity,
      ...leaseIdentity(futureLease),
      expectedCursorAfter: "2026-08-09T06:00:00.000Z",
      throughInclusive: "2026-08-09T06:15:00.000Z",
      scheduledFor: "2026-08-09T06:15:00.000Z",
      committedAt: "2026-08-09T06:14:59.999Z",
    }), hasCode("schedule_control_cursor_in_future"));
    assert.equal(admissionRepository.getControl(futureIdentity).cursorAfter, "2026-08-09T06:00:00.000Z");

    const stopIdentity = {
      tenantScope: "tenant-admission",
      employeeId: "employee-stop",
      scheduleId: "schedule-stop",
    };
    const stopActive = activatePolicy(admissionRepository, stopIdentity, {
      activatedAt: "2026-08-09T05:00:00.000Z",
      maxConcurrentRuns: 1,
      overlapWindowMinutes: 30,
    });
    const stopLease = admissionRepository.claimScannerLease({
      ...stopIdentity,
      ownerDigest: digest("stop-scanner"),
      leaseDurationMs: 3_600_000,
      now: "2026-08-09T05:00:00.000Z",
    });
    const stopIntent = submitIntent(admissionRepository, prepareIntent(admissionRepository, stopIdentity, stopLease, {
      expectedCursorAfter: "2026-08-09T05:00:00.000Z",
      scheduledFor: "2026-08-09T05:15:00.000Z",
    }));
    const stopExecution = claimExecution(admissionRepository, stopIntent, { owner: "stop-run", now: "2026-08-09T05:15:01.000Z" });
    admissionRepository.emergencyStop({
      ...stopIdentity,
      expectedControlVersion: stopActive.controlVersion,
      ...stopAudit("operator_emergency_stop", "管理员发现运行风险，锁定任务。"),
      stoppedAt: "2026-08-09T05:15:02.000Z",
    });
    assert.equal(
      admissionRepository.getRunExecution(stopExecution.runId, { tenantScope: stopExecution.tenantScope }).executionState,
      "cancel_requested",
    );
    let canceledIntent = admissionRepository.getIntent(stopIntent.runId, { tenantScope: stopIntent.tenantScope });
    canceledIntent = admissionRepository.observeExecutionTask({
      tenantScope: canceledIntent.tenantScope,
      runId: canceledIntent.runId,
      expectedIntentVersion: canceledIntent.intentVersion,
      taskStatus: "running",
      observedAt: "2026-08-09T05:15:03.000Z",
    });
    assert.equal(canceledIntent.intentState, "cancel_requested", "a nonterminal observation cannot reactivate a stopped run");
    assert.throws(() => admissionRepository.markReconcileRequired({
      tenantScope: canceledIntent.tenantScope,
      runId: canceledIntent.runId,
      expectedIntentVersion: canceledIntent.intentVersion,
      errorCode: "dispatch_retry_forbidden_after_stop",
      reconciledAt: "2026-08-09T05:15:04.000Z",
    }), hasCode("schedule_control_intent_transition_invalid"));
    const terminalCanceled = admissionRepository.observeExecutionTask({
      tenantScope: canceledIntent.tenantScope,
      runId: canceledIntent.runId,
      expectedIntentVersion: canceledIntent.intentVersion,
      taskStatus: "canceled",
      observedAt: "2026-08-09T05:15:05.000Z",
    });
    assert.equal(terminalCanceled.intentState, "terminal_observed");
    assert.equal(
      admissionRepository.getRunExecution(stopExecution.runId, { tenantScope: stopExecution.tenantScope }).executionState,
      "released",
    );

    admissionRepository.close();
    const restored = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
    assert.equal(
      restored.getRunExecution(blockedThird.runId, { tenantScope: blockedThird.tenantScope }).executionState,
      "reconcile_blocked",
      "run execution and unknown-effect blocking survive restart",
    );
    restored.close();
  } finally {
    try { admissionRepository.close(); } catch {}
  }
}

function testRunExecutionLifecycleV5(databasePathValue) {
  let trustedNow = "2026-08-09T09:00:00.000Z";
  let control = createSqliteScheduleControlRepository({
    databasePath: databasePathValue,
    now: () => trustedNow,
  });
  const identityValue = {
    tenantScope: "tenant-run-lifecycle",
    employeeId: "employee-run-lifecycle",
    scheduleId: "schedule-run-lifecycle",
  };
  activatePolicy(control, identityValue, {
    activatedAt: "2026-08-09T09:00:00.000Z",
    maxConcurrentRuns: 2,
    overlapWindowMinutes: 0,
  });
  const scanner = control.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("run-lifecycle-scanner"),
    leaseDurationMs: 3_600_000,
    now: "2026-08-09T09:00:00.000Z",
  });
  const firstIntent = submitIntent(control, prepareIntent(control, identityValue, scanner, {
    expectedCursorAfter: "2026-08-09T09:00:00.000Z",
    scheduledFor: "2026-08-09T09:05:00.000Z",
  }));
  assert.throws(() => claimExecution(control, firstIntent, {
    owner: "run-lifecycle-worker-expired",
    now: "2026-08-09T09:05:00.000Z",
    taskLeaseExpiresAt: "2026-08-09T09:05:00.000Z",
  }), hasCode("schedule_control_task_lease_expired"), "a canonical task lease is stale at its exact expiry boundary");
  const firstClaim = claimExecution(control, firstIntent, {
    owner: "run-lifecycle-worker-1",
    now: "2026-08-09T09:05:00.000Z",
    leaseDurationMs: 1_000,
    taskLeaseExpiresAt: "2026-08-09T09:05:00.750Z",
  });
  assert.equal(firstClaim.executionPhase, "pre_effect");
  assert.equal(firstClaim.leaseExpiresAt, firstClaim.taskLeaseExpiresAt, "run lease is capped by canonical task expiry");
  assert.equal(firstClaim.canonicalTaskRevision, null);
  assert.throws(() => control.rebindPreEffectRunExecution({
    ...identityValue,
    runId: firstClaim.runId,
    executionTaskId: firstClaim.executionTaskId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: firstClaim.executionVersion,
    activationVersion: firstClaim.activationVersion,
    taskLeaseId: "task-lease-recovered-expired",
    taskOwnerDigest: digest("task-owner-recovered-expired"),
    taskFencingToken: 2,
    taskLeaseExpiresAt: "2026-08-09T09:05:02.000Z",
    runOwnerDigest: digest("run-owner-recovered-expired"),
    now: "2026-08-09T09:05:02.000Z",
  }), hasCode("schedule_control_task_lease_expired"));
  assert.throws(() => control.rebindPreEffectRunExecution({
    ...identityValue,
    tenantScope: "tenant-other",
    runId: firstClaim.runId,
    executionTaskId: firstClaim.executionTaskId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: firstClaim.executionVersion,
    activationVersion: firstClaim.activationVersion,
    taskLeaseId: "task-lease-recovered-cross-tenant",
    taskOwnerDigest: digest("task-owner-recovered-cross-tenant"),
    taskFencingToken: 2,
    taskLeaseExpiresAt: "2026-08-09T09:05:03.000Z",
    runOwnerDigest: digest("run-owner-recovered-cross-tenant"),
    now: "2026-08-09T09:05:02.000Z",
  }), hasCode("schedule_control_not_found"));
  assert.throws(() => control.rebindPreEffectRunExecution({
    ...identityValue,
    runId: firstClaim.runId,
    executionTaskId: firstClaim.executionTaskId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: firstClaim.executionVersion,
    activationVersion: firstClaim.activationVersion,
    taskLeaseId: "task-lease-recovered-stale-fence",
    taskOwnerDigest: digest("task-owner-recovered-stale-fence"),
    taskFencingToken: firstClaim.taskFencingToken,
    taskLeaseExpiresAt: "2026-08-09T09:05:03.000Z",
    runOwnerDigest: digest("run-owner-recovered-stale-fence"),
    now: "2026-08-09T09:05:02.000Z",
  }), hasCode("schedule_control_run_execution_takeover_conflict"));
  const rebound = control.rebindPreEffectRunExecution({
    ...identityValue,
    runId: firstClaim.runId,
    executionTaskId: firstClaim.executionTaskId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: firstClaim.executionVersion,
    activationVersion: firstClaim.activationVersion,
    taskLeaseId: "task-lease-recovered-2",
    taskOwnerDigest: digest("task-owner-recovered-2"),
    taskFencingToken: 2,
    taskLeaseExpiresAt: "2026-08-09T09:05:02.600Z",
    runOwnerDigest: digest("run-owner-recovered-2"),
    leaseDurationMs: 1_000,
    now: "2026-08-09T09:05:02.000Z",
  });
  assert.equal(rebound.executionVersion, firstClaim.executionVersion + 1);
  assert.equal(rebound.executionPhase, "pre_effect");
  assert.equal(rebound.fencingToken, firstClaim.fencingToken + 1);
  assert.equal(rebound.taskFencingToken, 2);
  assert.equal(rebound.leaseExpiresAt, rebound.taskLeaseExpiresAt, "takeover run lease remains capped by the new canonical task lease");
  assert.notEqual(rebound.leaseId, firstClaim.leaseId);
  assert.throws(() => control.prepareRunExecutionEffectDispatch({
    tenantScope: rebound.tenantScope,
    runId: rebound.runId,
    expectedExecutionVersion: firstClaim.executionVersion,
    ...dualRunLease(firstClaim),
    preparedAt: "2026-08-09T09:05:02.500Z",
  }), hasCode("schedule_control_run_execution_phase_conflict"));
  let effectPrepared = control.prepareRunExecutionEffectDispatch({
    tenantScope: rebound.tenantScope,
    runId: rebound.runId,
    expectedExecutionVersion: rebound.executionVersion,
    ...dualRunLease(rebound),
    preparedAt: "2026-08-09T09:05:02.500Z",
  });
  assert.equal(effectPrepared.executionPhase, "effect_dispatch_prepared");
  assert.throws(() => control.guardRunExecutionEffectDispatch({
    tenantScope: effectPrepared.tenantScope,
    runId: effectPrepared.runId,
    executionTaskId: effectPrepared.executionTaskId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: effectPrepared.executionVersion - 1,
    activationVersion: effectPrepared.activationVersion,
    ...dualRunLease(effectPrepared),
    leaseExpiresAt: effectPrepared.leaseExpiresAt,
    taskLeaseExpiresAt: effectPrepared.taskLeaseExpiresAt,
  }), hasCode("schedule_control_run_execution_effect_guard_fenced"));
  assert.throws(() => control.guardRunExecutionEffectDispatch({
    tenantScope: effectPrepared.tenantScope,
    runId: effectPrepared.runId,
    executionTaskId: effectPrepared.executionTaskId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: effectPrepared.executionVersion,
    activationVersion: effectPrepared.activationVersion,
    ...dualRunLease(effectPrepared),
    leaseExpiresAt: effectPrepared.leaseExpiresAt,
    taskLeaseExpiresAt: "2026-08-09T09:05:02.601Z",
  }), hasCode("schedule_control_run_execution_effect_guard_fenced"));
  trustedNow = effectPrepared.taskLeaseExpiresAt;
  assert.throws(() => control.guardRunExecutionEffectDispatch({
    tenantScope: effectPrepared.tenantScope,
    runId: effectPrepared.runId,
    executionTaskId: effectPrepared.executionTaskId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: effectPrepared.executionVersion,
    activationVersion: effectPrepared.activationVersion,
    ...dualRunLease(effectPrepared),
    leaseExpiresAt: effectPrepared.leaseExpiresAt,
    taskLeaseExpiresAt: effectPrepared.taskLeaseExpiresAt,
  }), hasCode("schedule_control_run_execution_effect_guard_fenced"), "the trusted clock fences the exact task expiry boundary");
  trustedNow = "2026-08-09T09:05:02.550Z";
  const beforeGuardVersion = effectPrepared.executionVersion;
  effectPrepared = control.guardRunExecutionEffectDispatch({
    tenantScope: effectPrepared.tenantScope,
    runId: effectPrepared.runId,
    executionTaskId: effectPrepared.executionTaskId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: effectPrepared.executionVersion,
    activationVersion: effectPrepared.activationVersion,
    ...dualRunLease(effectPrepared),
    leaseExpiresAt: effectPrepared.leaseExpiresAt,
    taskLeaseExpiresAt: effectPrepared.taskLeaseExpiresAt,
  });
  assert.equal(effectPrepared.executionVersion, beforeGuardVersion + 1);
  assert.throws(() => control.guardRunExecutionEffectDispatch({
    tenantScope: effectPrepared.tenantScope,
    runId: effectPrepared.runId,
    executionTaskId: effectPrepared.executionTaskId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: beforeGuardVersion,
    activationVersion: effectPrepared.activationVersion,
    ...dualRunLease(effectPrepared),
    leaseExpiresAt: effectPrepared.leaseExpiresAt,
    taskLeaseExpiresAt: effectPrepared.taskLeaseExpiresAt,
  }), hasCode("schedule_control_run_execution_effect_guard_fenced"), "a successful effect guard is a one-way CAS generation");
  assert.throws(() => control.releaseRunExecution({
    tenantScope: effectPrepared.tenantScope,
    runId: effectPrepared.runId,
    leaseId: effectPrepared.leaseId,
    ownerDigest: effectPrepared.ownerDigest,
    fencingToken: effectPrepared.fencingToken,
    taskFencingToken: effectPrepared.taskFencingToken,
    taskStatus: "completed",
    releasedAt: "2026-08-09T09:05:02.600Z",
  }), hasCode("schedule_control_run_execution_fenced"), "legacy release cannot bypass receipt evidence after effect dispatch is prepared");
  assert.throws(() => control.rebindPreEffectRunExecution({
    ...identityValue,
    runId: effectPrepared.runId,
    executionTaskId: effectPrepared.executionTaskId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: effectPrepared.executionVersion,
    activationVersion: effectPrepared.activationVersion,
    taskLeaseId: "task-lease-recovered-3",
    taskOwnerDigest: digest("task-owner-recovered-3"),
    taskFencingToken: 3,
    taskLeaseExpiresAt: "2026-08-09T09:05:05.000Z",
    runOwnerDigest: digest("run-owner-recovered-3"),
    now: "2026-08-09T09:05:04.000Z",
  }), hasCode("schedule_control_run_execution_takeover_conflict"));
  assert.throws(() => control.finalizeRunExecution({
    tenantScope: effectPrepared.tenantScope,
    runId: effectPrepared.runId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: effectPrepared.executionVersion,
    ...dualRunLease(effectPrepared),
    canonicalTaskRevision: 5,
    canonicalTaskStatus: "running",
    receiptEffectState: "settled",
    receiptEvidenceDigest: digest("run-lifecycle-safe-evidence"),
    finalizedAt: "2026-08-09T09:05:04.000Z",
  }), hasCode("schedule_control_task_status_invalid"));
  const safeEvidence = digest("run-lifecycle-safe-evidence");
  const safeResultReceipt = control.recordRunResultReceipt({
    tenantScope: effectPrepared.tenantScope,
    runId: effectPrepared.runId,
    executionTaskId: effectPrepared.executionTaskId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: effectPrepared.executionVersion,
    ...dualRunLease(effectPrepared),
    activationSnapshotId: firstIntent.activationSnapshotId,
    activationSnapshotDigest: firstIntent.activationSnapshotDigest,
    operationReceiptEvidenceDigest: safeEvidence,
    receiptEffectState: "settled",
    outcome: "no_result_safe",
    resultEvidenceDigest: null,
    recordedAt: "2026-08-09T09:05:02.550Z",
  });
  const safeTerminalEvidence = projectScheduleRunTerminalEvidence({
    receipt: safeResultReceipt.receipt,
    canonicalTaskStatus: "blocked",
  });
  const released = control.finalizeRunExecution({
    tenantScope: effectPrepared.tenantScope,
    runId: effectPrepared.runId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: safeResultReceipt.execution.executionVersion,
    ...dualRunLease(effectPrepared),
    canonicalTaskRevision: 5,
    canonicalTaskStatus: "blocked",
    receiptEffectState: "settled",
    receiptEvidenceDigest: safeEvidence,
    resultReceiptDigest: safeResultReceipt.receipt.resultReceiptDigest,
    canonicalTerminalEvidenceDigest: safeTerminalEvidence.terminalEvidenceDigest,
    finalizedAt: "2026-08-09T09:05:04.000Z",
  });
  assert.equal(released.intent.intentState, "terminal_observed");
  assert.equal(released.execution.executionState, "released");
  assert.equal(released.execution.canonicalTaskRevision, 5);
  assert.equal(released.execution.canonicalTaskStatus, "blocked");
  assert.equal(released.execution.effectState, "settled");
  assert.equal(released.execution.effectEvidenceDigest, safeEvidence);
  assert.equal(released.execution.finalizedAt, "2026-08-09T09:05:04.000Z");
  assert.equal(released.execution.leaseId, null, "finalization releases the run even after its old lease expired");
  assert.throws(() => control.finalizeRunExecution({
    tenantScope: effectPrepared.tenantScope,
    runId: effectPrepared.runId,
    expectedIntentVersion: firstIntent.intentVersion,
    expectedExecutionVersion: effectPrepared.executionVersion,
    ...dualRunLease(effectPrepared),
    canonicalTaskRevision: 5,
    canonicalTaskStatus: "completed",
    receiptEffectState: "settled",
    receiptEvidenceDigest: safeEvidence,
    finalizedAt: "2026-08-09T09:05:05.000Z",
  }), hasCode("schedule_control_run_execution_finalize_conflict"));

  const secondIntent = submitIntent(control, prepareIntent(control, identityValue, scanner, {
    expectedCursorAfter: "2026-08-09T09:05:00.000Z",
    scheduledFor: "2026-08-09T09:10:00.000Z",
  }));
  const secondClaim = claimExecution(control, secondIntent, {
    owner: "run-lifecycle-worker-unknown",
    now: "2026-08-09T09:10:00.000Z",
    leaseDurationMs: 1_000,
    taskLeaseExpiresAt: "2026-08-09T09:10:00.750Z",
  });
  assert.throws(() => control.finalizeRunExecution({
    tenantScope: secondClaim.tenantScope,
    runId: secondClaim.runId,
    expectedIntentVersion: secondIntent.intentVersion,
    expectedExecutionVersion: secondClaim.executionVersion,
    ...dualRunLease(secondClaim),
    canonicalTaskRevision: 2,
    canonicalTaskStatus: "completed",
    receiptEffectState: "settled",
    receiptEvidenceDigest: digest("run-lifecycle-unprepared-evidence"),
    finalizedAt: "2026-08-09T09:10:01.000Z",
  }), hasCode("schedule_control_run_execution_effect_not_prepared"), "completed execution cannot bypass the durable effect barrier");
  assert.equal(control.renewRunExecution({
    tenantScope: secondClaim.tenantScope,
    runId: secondClaim.runId,
    leaseId: secondClaim.leaseId,
    ownerDigest: secondClaim.ownerDigest,
    fencingToken: secondClaim.fencingToken,
    taskLeaseId: "stale-task-lease",
    taskOwnerDigest: secondClaim.taskOwnerDigest,
    taskFencingToken: secondClaim.taskFencingToken,
    taskLeaseExpiresAt: secondClaim.taskLeaseExpiresAt,
    leaseDurationMs: 1_000,
    now: "2026-08-09T09:10:00.500Z",
  }), null, "run heartbeat must bind the full canonical task lease identity");
  const renewed = control.renewRunExecution({
    tenantScope: secondClaim.tenantScope,
    runId: secondClaim.runId,
    ...dualRunLease(secondClaim),
    taskLeaseExpiresAt: "2026-08-09T09:10:00.900Z",
    leaseDurationMs: 1_000,
    now: "2026-08-09T09:10:00.500Z",
  });
  assert.equal(renewed.leaseExpiresAt, "2026-08-09T09:10:00.900Z");
  assert.equal(renewed.taskLeaseExpiresAt, "2026-08-09T09:10:00.900Z");
  assert.equal(control.renewRunExecution({
    tenantScope: secondClaim.tenantScope,
    runId: secondClaim.runId,
    ...dualRunLease(secondClaim),
    taskLeaseExpiresAt: secondClaim.taskLeaseExpiresAt,
    leaseDurationMs: 1_000,
    now: "2026-08-09T09:10:00.600Z",
  }), null, "a stale canonical expiry cannot roll back the persisted task lease");
  assert.equal(control.renewRunExecution({
    tenantScope: secondClaim.tenantScope,
    runId: secondClaim.runId,
    ...dualRunLease(secondClaim),
    taskLeaseExpiresAt: renewed.taskLeaseExpiresAt,
    leaseDurationMs: 1_000,
    now: renewed.taskLeaseExpiresAt,
  }), null, "canonical task lease is stale at its exact expiry boundary");
  const unknownEvidence = digest("run-lifecycle-unknown-evidence");
  const blocked = control.finalizeRunExecution({
    tenantScope: secondClaim.tenantScope,
    runId: secondClaim.runId,
    expectedIntentVersion: secondIntent.intentVersion,
    expectedExecutionVersion: secondClaim.executionVersion,
    ...dualRunLease(secondClaim),
    canonicalTaskRevision: 3,
    canonicalTaskStatus: "timed_out",
    receiptEffectState: "reconcile_required",
    receiptEvidenceDigest: unknownEvidence,
    canonicalTerminalEvidenceDigest: unknownEvidence,
    finalizedAt: "2026-08-09T09:10:02.000Z",
  });
  assert.equal(blocked.intent.intentState, "terminal_observed");
  assert.equal(blocked.intent.lastErrorCode, "schedule_run_pre_effect_evidence_required");
  assert.equal(blocked.execution.executionState, "reconcile_blocked");
  assert.equal(blocked.execution.executionPhase, "pre_effect");
  assert.equal(blocked.execution.effectState, "reconcile_required");
  assert.equal(blocked.execution.effectEvidenceDigest, unknownEvidence);
  assert.equal(blocked.execution.leaseId, null);

  control.close();
  control = createSqliteScheduleControlRepository({ databasePath: databasePathValue, now: () => trustedNow });
  const restoredReleased = control.getRunExecution(released.execution.runId, {
    tenantScope: identityValue.tenantScope,
  });
  const restoredBlocked = control.getRunExecution(blocked.execution.runId, {
    tenantScope: identityValue.tenantScope,
  });
  assert.equal(restoredReleased.effectEvidenceDigest, safeEvidence);
  assert.equal(restoredReleased.taskLeaseExpiresAt, rebound.taskLeaseExpiresAt, "canonical task expiry survives restart");
  assert.equal(restoredBlocked.executionState, "reconcile_blocked");
  control.close();
}

function dualRunLease(execution) {
  return {
    leaseId: execution.leaseId,
    ownerDigest: execution.ownerDigest,
    fencingToken: execution.fencingToken,
    taskLeaseId: execution.taskLeaseId,
    taskOwnerDigest: execution.taskOwnerDigest,
    taskFencingToken: execution.taskFencingToken,
  };
}

function processingOutcomeEvidence({ submitted, execution }, snapshot, overrides = {}) {
  const leaseBindingDigest = canonicalDigest({
    contractVersion: "schedule-run-dual-lease-binding.v1",
    leaseId: execution.leaseId,
    ownerDigest: execution.ownerDigest,
    fencingToken: execution.fencingToken,
    taskLeaseId: execution.taskLeaseId,
    taskOwnerDigest: execution.taskOwnerDigest,
    taskFencingToken: execution.taskFencingToken,
  });
  return {
    contractVersion: "schedule-result-processing-outcome-internal-evidence.v1",
    evidenceBoundary: "internal_only",
    binding: {
      contractVersion: "schedule-result-processing-outcome-binding.v1",
      tenantScope: submitted.tenantScope,
      employeeId: submitted.employeeId,
      scheduleId: submitted.scheduleId,
      runId: submitted.runId,
      canonicalTaskId: submitted.executionTaskId,
      triggerId: submitted.expectedTriggerId,
      scheduledFor: submitted.scheduledFor,
      activationVersion: submitted.activationVersion,
      activationSnapshotId: submitted.activationSnapshotId,
      activationSnapshotDigest: submitted.activationSnapshotDigest,
      processingAuthorityDigest: snapshot.processingAuthorityDigest,
      resultContractDigest: snapshot.resultContractDigest,
      alertContractDigest: snapshot.alertContractDigest,
      retentionDefinitionDigest: snapshot.retentionDefinitionDigest,
      ingestRef: `ingest-${submitted.runId}`,
      ingestEvidenceDigest: digest(`ingest-evidence-${submitted.runId}`),
      providerAttemptEvidenceDigest: digest(`provider-attempt-${submitted.runId}`),
      runLeaseBindingDigest: leaseBindingDigest,
    },
    outcome: {
      contractVersion: "schedule-result-processing-outcome-evidence.v1",
      state: "parsed_result",
      processingEvidenceDigest: digest(`processing-evidence-${submitted.runId}`),
      resultEvidenceDigest: digest(`result-evidence-${submitted.runId}`),
      safeFailureCode: null,
      processedAt: new Date(Date.parse(submitted.scheduledFor) + 5_000).toISOString(),
    },
    ...overrides,
  };
}

function canonicalDigest(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function testCancelOutboxV4(databasePathValue) {
  let control = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const identityValue = {
    tenantScope: "tenant-cancel-v4",
    employeeId: "employee-cancel-v4",
    scheduleId: "schedule-cancel-v4",
  };
  const firstActive = activatePolicy(control, identityValue, {
    activatedAt: "2026-08-09T07:00:00.000Z",
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 30,
  });
  let scanner = control.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("cancel-v4-scanner-1"),
    leaseDurationMs: 3_600_000,
    now: "2026-08-09T07:00:00.000Z",
  });
  const firstIntent = prepareIntent(control, identityValue, scanner, {
    expectedCursorAfter: "2026-08-09T07:00:00.000Z",
    scheduledFor: "2026-08-09T07:15:00.000Z",
  });
  const firstStop = control.emergencyStop({
    ...identityValue,
    expectedControlVersion: firstActive.controlVersion,
    ...stopAudit("first_generation_stop", "第一代急停用于验证取消 outbox generation。"),
    stoppedAt: "2026-08-09T07:15:01.000Z",
  });
  assert.equal(firstStop.cancelOutbox.length, 1);
  const firstOutbox = firstStop.cancelOutbox[0];
  assert.equal(firstOutbox.emergencyStopVersion, 1);
  assert.equal(firstOutbox.activationVersion, firstIntent.activationVersion);
  assert.equal(firstOutbox.expectedTriggerId, firstIntent.expectedTriggerId);
  const firstEvidence = digest("cancel-v4-first-pre-cancel-fence");
  const firstDispatch = control.recordCancelDispatch({
    tenantScope: identityValue.tenantScope,
    cancelId: firstOutbox.cancelId,
    runId: firstOutbox.runId,
    emergencyStopVersion: 1,
    expectedOutboxVersion: 1,
    canonicalTaskRevision: 0,
    canonicalTaskStatus: "pre_canceled",
    effectState: "safe_terminal",
    effectEvidenceDigest: firstEvidence,
    dispatchedAt: "2026-08-09T07:15:02.000Z",
  });
  assert.throws(() => control.recordCancelDispatch({
    tenantScope: identityValue.tenantScope,
    cancelId: firstOutbox.cancelId,
    runId: firstOutbox.runId,
    emergencyStopVersion: 1,
    expectedOutboxVersion: 1,
    canonicalTaskRevision: 0,
    canonicalTaskStatus: "pre_canceled",
    effectState: "safe_terminal",
    effectEvidenceDigest: firstEvidence,
    dispatchedAt: "2026-08-09T07:15:03.000Z",
  }), hasCode("schedule_control_cancel_outbox_conflict"));
  const firstCurrentIntent = control.getIntent(firstOutbox.runId, { tenantScope: identityValue.tenantScope });
  assert.throws(() => control.observeCancellationOutcome({
    tenantScope: "tenant-other",
    cancelId: firstOutbox.cancelId,
    runId: firstOutbox.runId,
    emergencyStopVersion: 1,
    expectedOutboxVersion: firstDispatch.outboxVersion,
    expectedIntentVersion: firstCurrentIntent.intentVersion,
    canonicalTaskRevision: 0,
    canonicalTaskStatus: "pre_canceled",
    effectState: "safe_terminal",
    effectEvidenceDigest: firstEvidence,
    reconciledAt: "2026-08-09T07:15:04.000Z",
  }), hasCode("schedule_control_cancel_outbox_not_found"));
  assert.throws(() => control.observeCancellationOutcome({
    tenantScope: identityValue.tenantScope,
    cancelId: firstOutbox.cancelId,
    runId: firstOutbox.runId,
    emergencyStopVersion: 1,
    expectedOutboxVersion: firstDispatch.outboxVersion + 1,
    expectedIntentVersion: firstCurrentIntent.intentVersion,
    canonicalTaskRevision: 0,
    canonicalTaskStatus: "pre_canceled",
    effectState: "safe_terminal",
    effectEvidenceDigest: firstEvidence,
    reconciledAt: "2026-08-09T07:15:04.000Z",
  }), hasCode("schedule_control_cancel_outbox_conflict"));
  const firstSettled = control.observeCancellationOutcome({
    tenantScope: identityValue.tenantScope,
    cancelId: firstOutbox.cancelId,
    runId: firstOutbox.runId,
    emergencyStopVersion: 1,
    expectedOutboxVersion: firstDispatch.outboxVersion,
    expectedIntentVersion: firstCurrentIntent.intentVersion,
    canonicalTaskRevision: 0,
    canonicalTaskStatus: "pre_canceled",
    effectState: "safe_terminal",
    effectEvidenceDigest: firstEvidence,
    reconciledAt: "2026-08-09T07:15:04.000Z",
  });
  assert.equal(firstSettled.outbox.reconcileState, "settled");
  assert.equal(firstSettled.intent.observedTaskStatus, "pre_canceled");
  const cleared = control.clearEmergencyStop({
    ...identityValue,
    expectedControlVersion: firstStop.control.controlVersion,
    ...stopAudit("first_generation_clear", "第一代取消证据已安全收敛。"),
    clearedAt: "2026-08-09T07:15:05.000Z",
  });
  assert.equal(cleared.emergencyStop.version, 2);
  const secondActive = control.activate({
    activationSnapshot: activationSnapshot(identityValue, {
      activatedAt: "2026-08-09T07:30:00.000Z",
      activationVersion: 3,
      maxConcurrentRuns: 1,
      overlapWindowMinutes: 30,
    }),
    expectedControlVersion: cleared.controlVersion,
  });
  scanner = control.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("cancel-v4-scanner-2"),
    leaseDurationMs: 3_600_000,
    now: "2026-08-09T07:30:00.000Z",
  });
  prepareIntent(control, identityValue, scanner, {
    expectedCursorAfter: "2026-08-09T07:30:00.000Z",
    scheduledFor: "2026-08-09T07:45:00.000Z",
  });
  const secondStop = control.emergencyStop({
    ...identityValue,
    expectedControlVersion: secondActive.controlVersion,
    ...stopAudit("second_generation_stop", "第二代急停必须生成独立取消记录。"),
    stoppedAt: "2026-08-09T07:45:01.000Z",
  });
  assert.equal(secondStop.cancelOutbox.length, 1);
  assert.equal(secondStop.cancelOutbox[0].emergencyStopVersion, 3);
  assert.notEqual(secondStop.cancelOutbox[0].cancelId, firstOutbox.cancelId);
  assert.equal(control.emergencyStop({
    ...identityValue,
    expectedControlVersion: secondStop.control.controlVersion,
    ...stopAudit("second_generation_stop", "同一代重复急停不得生成重复记录。"),
    stoppedAt: "2026-08-09T07:45:02.000Z",
  }).cancelOutbox[0].cancelId, secondStop.cancelOutbox[0].cancelId);

  control.close();
  control = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const reopenedSecond = control.listCancelOutbox({
    ...identityValue,
    emergencyStopVersion: 3,
    state: "pending",
  });
  assert.equal(reopenedSecond.length, 1, "generation-bound pending cancellation survives restart");
  assert.throws(() => control.recordCancelDispatch({
    tenantScope: "tenant-other",
    cancelId: reopenedSecond[0].cancelId,
    runId: reopenedSecond[0].runId,
    emergencyStopVersion: 3,
    expectedOutboxVersion: 1,
    canonicalTaskRevision: 0,
    canonicalTaskStatus: "pre_canceled",
    effectState: "safe_terminal",
    effectEvidenceDigest: digest("cancel-v4-second-pre-cancel-fence"),
    dispatchedAt: "2026-08-09T07:45:03.000Z",
  }), hasCode("schedule_control_cancel_outbox_conflict"));
  control.close();

  const safePath = `${databasePathValue}.safe`;
  const safe = createSqliteScheduleControlRepository({ databasePath: safePath });
  const safeIdentity = {
    tenantScope: "tenant-cancel-safe",
    employeeId: "employee-cancel-safe",
    scheduleId: "schedule-cancel-safe",
  };
  const safeActive = activatePolicy(safe, safeIdentity, {
    activatedAt: "2026-08-09T07:50:00.000Z",
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 30,
  });
  const safeScanner = safe.claimScannerLease({
    ...safeIdentity,
    ownerDigest: digest("cancel-safe-scanner"),
    leaseDurationMs: 3_600_000,
    now: "2026-08-09T07:50:00.000Z",
  });
  const safeIntent = submitIntent(safe, prepareIntent(safe, safeIdentity, safeScanner, {
    expectedCursorAfter: "2026-08-09T07:50:00.000Z",
    scheduledFor: "2026-08-09T07:55:00.000Z",
  }));
  claimExecution(safe, safeIntent, { owner: "cancel-safe-run", now: "2026-08-09T07:55:01.000Z" });
  const safeStop = safe.emergencyStop({
    ...safeIdentity,
    expectedControlVersion: safeActive.controlVersion,
    ...stopAudit("safe_effect_stop", "已确认取消终态必须释放 execution。"),
    stoppedAt: "2026-08-09T07:55:02.000Z",
  });
  const safeOutbox = safeStop.cancelOutbox[0];
  const safeEvidence = digest("cancel-safe-terminal-evidence");
  const safeDispatch = safe.recordCancelDispatch({
    tenantScope: safeIdentity.tenantScope,
    cancelId: safeOutbox.cancelId,
    runId: safeOutbox.runId,
    emergencyStopVersion: 1,
    expectedOutboxVersion: 1,
    canonicalTaskRevision: 2,
    canonicalTaskStatus: "canceled",
    effectState: "safe_terminal",
    effectEvidenceDigest: safeEvidence,
    dispatchedAt: "2026-08-09T07:55:03.000Z",
  });
  const safeCurrentIntent = safe.getIntent(safeOutbox.runId, { tenantScope: safeIdentity.tenantScope });
  const safeCurrentExecution = safe.getRunExecution(safeOutbox.runId, { tenantScope: safeIdentity.tenantScope });
  const safeObserved = safe.observeCancellationOutcome({
    tenantScope: safeIdentity.tenantScope,
    cancelId: safeOutbox.cancelId,
    runId: safeOutbox.runId,
    emergencyStopVersion: 1,
    expectedOutboxVersion: safeDispatch.outboxVersion,
    expectedIntentVersion: safeCurrentIntent.intentVersion,
    expectedExecutionVersion: safeCurrentExecution.executionVersion,
    canonicalTaskRevision: 2,
    canonicalTaskStatus: "canceled",
    effectState: "safe_terminal",
    effectEvidenceDigest: safeEvidence,
    reconciledAt: "2026-08-09T07:55:04.000Z",
  });
  assert.equal(safeObserved.intent.intentState, "terminal_observed");
  assert.equal(safeObserved.execution.executionState, "released");
  assert.equal(safeObserved.outbox.reconcileState, "settled");
  safe.clearEmergencyStop({
    ...safeIdentity,
    expectedControlVersion: safeStop.control.controlVersion,
    ...stopAudit("safe_effect_clear", "取消终态与 execution 释放已收敛。"),
    clearedAt: "2026-08-09T07:55:05.000Z",
  });
  safe.close();

  const unknownPath = `${databasePathValue}.unknown`;
  const unknown = createSqliteScheduleControlRepository({ databasePath: unknownPath });
  const unknownIdentity = {
    tenantScope: "tenant-cancel-unknown",
    employeeId: "employee-cancel-unknown",
    scheduleId: "schedule-cancel-unknown",
  };
  const unknownActive = activatePolicy(unknown, unknownIdentity, {
    activatedAt: "2026-08-09T08:00:00.000Z",
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 30,
  });
  const unknownScanner = unknown.claimScannerLease({
    ...unknownIdentity,
    ownerDigest: digest("cancel-unknown-scanner"),
    leaseDurationMs: 3_600_000,
    now: "2026-08-09T08:00:00.000Z",
  });
  const unknownIntent = submitIntent(unknown, prepareIntent(unknown, unknownIdentity, unknownScanner, {
    expectedCursorAfter: "2026-08-09T08:00:00.000Z",
    scheduledFor: "2026-08-09T08:15:00.000Z",
  }));
  claimExecution(unknown, unknownIntent, { owner: "cancel-unknown-run", now: "2026-08-09T08:15:01.000Z" });
  const unknownStop = unknown.emergencyStop({
    ...unknownIdentity,
    expectedControlVersion: unknownActive.controlVersion,
    ...stopAudit("unknown_effect_stop", "未知外部效果必须阻断取消对账。"),
    stoppedAt: "2026-08-09T08:15:02.000Z",
  });
  const unknownOutbox = unknownStop.cancelOutbox[0];
  const unknownEvidence = digest("cancel-unknown-effect-evidence");
  const unknownDispatch = unknown.recordCancelDispatch({
    tenantScope: unknownIdentity.tenantScope,
    cancelId: unknownOutbox.cancelId,
    runId: unknownOutbox.runId,
    emergencyStopVersion: 1,
    expectedOutboxVersion: 1,
    canonicalTaskRevision: 4,
    canonicalTaskStatus: "canceled",
    effectState: "reconcile_required",
    effectEvidenceDigest: unknownEvidence,
    dispatchedAt: "2026-08-09T08:15:03.000Z",
  });
  const cancelIntent = unknown.getIntent(unknownOutbox.runId, { tenantScope: unknownIdentity.tenantScope });
  const cancelExecution = unknown.getRunExecution(unknownOutbox.runId, { tenantScope: unknownIdentity.tenantScope });
  const unknownObserved = unknown.observeCancellationOutcome({
    tenantScope: unknownIdentity.tenantScope,
    cancelId: unknownOutbox.cancelId,
    runId: unknownOutbox.runId,
    emergencyStopVersion: 1,
    expectedOutboxVersion: unknownDispatch.outboxVersion,
    expectedIntentVersion: cancelIntent.intentVersion,
    expectedExecutionVersion: cancelExecution.executionVersion,
    canonicalTaskRevision: 4,
    canonicalTaskStatus: "canceled",
    effectState: "reconcile_required",
    effectEvidenceDigest: unknownEvidence,
    reconciledAt: "2026-08-09T08:15:04.000Z",
  });
  assert.equal(unknownObserved.intent.intentState, "cancel_requested");
  assert.equal(unknownObserved.execution.executionState, "reconcile_blocked");
  assert.equal(unknownObserved.outbox.reconcileState, "reconcile_required");
  assert.throws(() => unknown.clearEmergencyStop({
    ...unknownIdentity,
    expectedControlVersion: unknownStop.control.controlVersion,
    ...stopAudit("unknown_effect_clear", "未知外部效果未收敛时不得清锁。"),
    clearedAt: "2026-08-09T08:15:05.000Z",
  }), hasCode("schedule_control_cancellation_reconcile_pending"));
  unknown.close();
}

function testV3OutboxMigration(databasePathValue) {
  const initialized = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  initialized.close();
  const legacy = new DatabaseSync(databasePathValue);
  restorePreManualScheduleTables(legacy);
  downgradeActivationSnapshotsToV11(legacy);
  legacy.exec(`
    DROP TABLE schedule_cancel_outbox;
    CREATE TABLE schedule_cancel_outbox (
      cancel_id TEXT PRIMARY KEY,
      outbox_version INTEGER NOT NULL,
      tenant_scope TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      execution_task_id TEXT NOT NULL,
      reason_code TEXT NOT NULL,
      outbox_state TEXT NOT NULL,
      created_at TEXT NOT NULL,
      dispatched_at TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE (tenant_scope, execution_task_id)
    );
    CREATE INDEX schedule_cancel_outbox_pending_idx
      ON schedule_cancel_outbox (tenant_scope, outbox_state, created_at);
    INSERT INTO schedule_cancel_outbox VALUES (
      'legacy-cancel-v3', 2, 'tenant-legacy-v3', 'employee-legacy-v3', 'schedule-legacy-v3',
      'run-legacy-v3', 'task-legacy-v3', 'legacy_stop', 'dispatched',
      '2026-08-09T00:00:00.000Z', '2026-08-09T00:00:01.000Z', '2026-08-09T00:00:01.000Z'
    );
    DROP TABLE schedule_business_owner_acceptance_heads;
    DROP TABLE schedule_business_owner_acceptance_revisions;
    DROP TABLE schedule_run_result_receipts;
    ALTER TABLE schedule_run_executions DROP COLUMN canonical_terminal_evidence_digest;
    ALTER TABLE schedule_run_executions DROP COLUMN result_receipt_digest;
    ALTER TABLE schedule_run_executions DROP COLUMN result_receipt_requirement;
    DROP TABLE IF EXISTS schedule_run_configurations;
    UPDATE schedule_control_schema SET version = 3 WHERE singleton = 1;
  `);
  legacy.close();
  const migrated = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const rows = migrated.listCancelOutbox({
    tenantScope: "tenant-legacy-v3",
    state: "dispatched",
    reconcileState: "reconcile_required",
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].emergencyStopVersion, 0, "legacy outbox uses an explicit unknown generation sentinel");
  assert.equal(rows[0].reconcileState, "reconcile_required");
  assert.equal(rows[0].effectState, "reconcile_required");
  assert.equal(rows[0].canonicalTaskRevision, null, "migration must not fabricate canonical cancellation evidence");
  migrated.close();
}

function testV4RunExecutionMigration(databasePathValue) {
  const legacy = new DatabaseSync(databasePathValue);
  restorePreManualScheduleTables(legacy);
  legacy.exec(`
    CREATE TABLE schedule_control_schema (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      version INTEGER NOT NULL
    );
    INSERT INTO schedule_control_schema (singleton, version) VALUES (1, 4);
    CREATE TABLE schedule_run_executions (
      run_id TEXT PRIMARY KEY,
      execution_version INTEGER NOT NULL CHECK (execution_version > 0),
      tenant_scope TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      execution_task_id TEXT NOT NULL UNIQUE,
      activation_version INTEGER NOT NULL CHECK (activation_version > 0),
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      execution_state TEXT NOT NULL CHECK (execution_state IN (
        'active', 'cancel_requested', 'reconcile_blocked', 'released', 'skipped_admission'
      )),
      admission_outcome TEXT NOT NULL CHECK (admission_outcome IN (
        'admitted', 'skipped_max_concurrency', 'skipped_overlap_window'
      )),
      lease_id TEXT,
      owner_digest TEXT,
      fencing_token INTEGER NOT NULL CHECK (fencing_token >= 0),
      lease_expires_at TEXT,
      task_lease_id TEXT NOT NULL,
      task_owner_digest TEXT NOT NULL,
      task_fencing_token INTEGER NOT NULL CHECK (task_fencing_token > 0),
      observed_task_status TEXT,
      last_error_code TEXT,
      claimed_at TEXT NOT NULL,
      reconcile_blocked_at TEXT,
      released_at TEXT,
      updated_at TEXT NOT NULL
    );
    INSERT INTO schedule_run_executions VALUES (
      'run-v4-active', 3, 'tenant-v4', 'employee-v4', 'schedule-v4', 'task-v4', 1,
      '2026-08-09T10:00:00.000Z', '2026-08-09T10:30:00.000Z', 'active', 'admitted',
      'lease-v4', '${digest("run-owner-v4")}', 2, '2026-08-09T10:01:00.000Z',
      'task-lease-v4', '${digest("task-owner-v4")}', 4, NULL, NULL,
      '2026-08-09T10:00:00.000Z', NULL, NULL, '2026-08-09T10:00:00.000Z'
    );
    INSERT INTO schedule_run_executions VALUES (
      'run-v4-released', 4, 'tenant-v4', 'employee-v4', 'schedule-v4', 'task-v4-released', 1,
      '2026-08-09T09:00:00.000Z', '2026-08-09T09:30:00.000Z', 'released', 'admitted',
      NULL, NULL, 2, NULL,
      'task-lease-v4-released', '${digest("task-owner-v4-released")}', 3, 'completed', NULL,
      '2026-08-09T09:00:00.000Z', NULL, '2026-08-09T09:10:00.000Z', '2026-08-09T09:10:00.000Z'
    );
  `);
  legacy.close();
  const migrated = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const execution = migrated.getRunExecution("run-v4-active", { tenantScope: "tenant-v4" });
  assert.equal(execution.executionPhase, "effect_dispatch_prepared", "legacy active runs cannot be treated as safe pre-effect takeover candidates");
  assert.equal(execution.canonicalTaskRevision, null);
  assert.equal(execution.effectEvidenceDigest, null, "migration must not fabricate canonical receipt evidence");
  assert.equal(migrated.getRunExecution("run-v4-released", { tenantScope: "tenant-v4" }).executionPhase, "legacy_unknown", "legacy terminal history must not fabricate a pre-effect or prepared-effect claim");
  migrated.close();
  const inspected = new DatabaseSync(databasePathValue, { readOnly: true });
  assert.equal(inspected.prepare("SELECT version FROM schedule_control_schema WHERE singleton = 1").get().version, 15);
  inspected.close();
}

function testV5TaskLeaseExpiryMigration(databasePathValue) {
  const identityValue = {
    tenantScope: "tenant-v5-expiry",
    employeeId: "employee-v5-expiry",
    scheduleId: "schedule-v5-expiry",
  };
  let repositoryValue = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  activatePolicy(repositoryValue, identityValue, {
    activatedAt: "2026-08-09T11:00:00.000Z",
    maxConcurrentRuns: 5,
    overlapWindowMinutes: 0,
  });
  const scanner = repositoryValue.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("v5-expiry-scanner"),
    leaseDurationMs: 3_600_000,
    now: "2026-08-09T11:00:00.000Z",
  });
  const intent = submitIntent(repositoryValue, prepareIntent(repositoryValue, identityValue, scanner, {
    expectedCursorAfter: "2026-08-09T11:00:00.000Z",
    scheduledFor: "2026-08-09T11:05:00.000Z",
  }));
  const claimed = claimExecution(repositoryValue, intent, {
    owner: "v5-expiry-worker",
    leaseDurationMs: 1_000,
    now: "2026-08-09T11:05:00.000Z",
    taskLeaseExpiresAt: "2026-08-09T11:05:00.800Z",
  });
  repositoryValue.close();

  const legacy = new DatabaseSync(databasePathValue);
  restorePreManualScheduleTables(legacy);
  downgradeActivationSnapshotsToV11(legacy);
  const source = legacy.prepare("SELECT * FROM schedule_run_executions WHERE run_id = ?").get(claimed.runId);
  legacy.exec(`
    ALTER TABLE schedule_run_executions RENAME TO schedule_run_executions_v6;
    CREATE TABLE schedule_run_executions (
      run_id TEXT PRIMARY KEY,
      execution_version INTEGER NOT NULL CHECK (execution_version > 0),
      tenant_scope TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      execution_task_id TEXT NOT NULL UNIQUE,
      activation_version INTEGER NOT NULL CHECK (activation_version > 0),
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      execution_state TEXT NOT NULL CHECK (execution_state IN (
        'active', 'cancel_requested', 'reconcile_blocked', 'released', 'skipped_admission'
      )),
      execution_phase TEXT NOT NULL CHECK (execution_phase IN ('pre_effect', 'effect_dispatch_prepared', 'legacy_unknown')),
      admission_outcome TEXT NOT NULL CHECK (admission_outcome IN (
        'admitted', 'skipped_max_concurrency', 'skipped_overlap_window'
      )),
      lease_id TEXT,
      owner_digest TEXT,
      fencing_token INTEGER NOT NULL CHECK (fencing_token >= 0),
      lease_expires_at TEXT,
      task_lease_id TEXT NOT NULL,
      task_owner_digest TEXT NOT NULL,
      task_fencing_token INTEGER NOT NULL CHECK (task_fencing_token > 0),
      observed_task_status TEXT,
      last_error_code TEXT,
      canonical_task_revision INTEGER CHECK (canonical_task_revision IS NULL OR canonical_task_revision > 0),
      canonical_task_status TEXT,
      effect_state TEXT,
      effect_evidence_digest TEXT,
      claimed_at TEXT NOT NULL,
      reconcile_blocked_at TEXT,
      released_at TEXT,
      finalized_at TEXT,
      updated_at TEXT NOT NULL
    );
    DROP TABLE schedule_run_executions_v6;
    DROP TABLE schedule_business_owner_acceptance_heads;
    DROP TABLE schedule_business_owner_acceptance_revisions;
    DROP TABLE schedule_run_result_receipts;
    DROP TABLE IF EXISTS schedule_run_configurations;
    UPDATE schedule_control_schema SET version = 5 WHERE singleton = 1;
  `);
  const v5Columns = [
    "run_id", "execution_version", "tenant_scope", "employee_id", "schedule_id",
    "execution_task_id", "activation_version", "window_start", "window_end",
    "execution_state", "execution_phase", "admission_outcome",
    "lease_id", "owner_digest", "fencing_token", "lease_expires_at",
    "task_lease_id", "task_owner_digest", "task_fencing_token",
    "observed_task_status", "last_error_code", "canonical_task_revision", "canonical_task_status",
    "effect_state", "effect_evidence_digest", "claimed_at", "reconcile_blocked_at",
    "released_at", "finalized_at", "updated_at",
  ];
  const insertV5 = legacy.prepare(`
    INSERT INTO schedule_run_executions (${v5Columns.join(", ")})
    VALUES (${v5Columns.map(() => "?").join(", ")})
  `);
  const insertRow = (overrides) => {
    const row = { ...source, ...overrides };
    insertV5.run(...v5Columns.map((column) => row[column]));
  };
  insertRow({});
  insertRow({
    run_id: "run-v5-cancel-requested",
    execution_task_id: "task-v5-cancel-requested",
    execution_state: "cancel_requested",
  });
  insertRow({
    run_id: "run-v5-reconcile-blocked",
    execution_task_id: "task-v5-reconcile-blocked",
    execution_state: "reconcile_blocked",
    execution_phase: "effect_dispatch_prepared",
    reconcile_blocked_at: "2026-08-09T11:05:00.500Z",
  });
  const terminalEvidence = digest("v5-terminal-evidence");
  insertRow({
    run_id: "run-v5-released",
    execution_task_id: "task-v5-released",
    execution_state: "released",
    execution_phase: "effect_dispatch_prepared",
    lease_id: null,
    owner_digest: null,
    lease_expires_at: null,
    observed_task_status: "completed",
    canonical_task_revision: 7,
    canonical_task_status: "completed",
    effect_state: "settled",
    effect_evidence_digest: terminalEvidence,
    released_at: "2026-08-09T11:05:00.600Z",
    finalized_at: "2026-08-09T11:05:00.600Z",
  });
  legacy.close();

  repositoryValue = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const active = repositoryValue.getRunExecution(claimed.runId, { tenantScope: identityValue.tenantScope });
  const migratedControl = repositoryValue.getControl(identityValue);
  const migratedIntent = repositoryValue.getIntent(intent.runId, { tenantScope: identityValue.tenantScope });
  assert.equal(migratedControl.activationState, "paused");
  assert.equal(migratedControl.activationVersion, intent.activationVersion);
  assert.equal(migratedIntent.intentState, "reconcile_required");
  assert.equal(migratedIntent.intentVersion, intent.intentVersion + 1);
  assert.equal(migratedIntent.lastErrorCode, "schedule_control_activation_snapshot_missing");
  assert.equal(active.executionState, "reconcile_blocked", "snapshot-less active execution is fenced during v7 migration");
  assert.equal(active.lastErrorCode, "schedule_control_activation_snapshot_missing");
  assert.equal(active.executionVersion, claimed.executionVersion + 1);
  assert.equal(active.fencingToken, claimed.fencingToken + 1);
  assert.equal(active.leaseId, null);
  assert.equal(active.ownerDigest, null);
  assert.equal(active.leaseExpiresAt, null);
  assert.equal(active.taskLeaseExpiresAt, null, "v5 migration must not fabricate a live canonical task expiry");
  for (const [runId, expectedState] of [
    ["run-v5-cancel-requested", "reconcile_blocked"],
    ["run-v5-reconcile-blocked", "reconcile_blocked"],
  ]) {
    const migrated = repositoryValue.getRunExecution(runId, { tenantScope: identityValue.tenantScope });
    assert.equal(migrated.executionState, expectedState);
    assert.equal(migrated.taskLeaseExpiresAt, null);
  }
  const released = repositoryValue.getRunExecution("run-v5-released", { tenantScope: identityValue.tenantScope });
  assert.equal(released.executionState, "released");
  assert.equal(released.executionPhase, "effect_dispatch_prepared");
  assert.equal(released.effectEvidenceDigest, terminalEvidence, "terminal evidence is preserved without inventing lease liveness");
  assert.equal(released.taskLeaseExpiresAt, null);
  repositoryValue.close();
  const inspected = new DatabaseSync(databasePathValue, { readOnly: true });
  assert.equal(inspected.prepare("SELECT version FROM schedule_control_schema WHERE singleton = 1").get().version, 15);
  inspected.close();
}

function testV6ActivationSnapshotMigration(databasePathValue) {
  const identityValue = {
    tenantScope: "tenant-v6-snapshot",
    employeeId: "employee-v6-snapshot",
    scheduleId: "schedule-v6-snapshot",
  };
  let repositoryValue = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const active = activatePolicy(repositoryValue, identityValue, {
    activatedAt: "2026-08-09T12:00:00.000Z",
    maxConcurrentRuns: 2,
    overlapWindowMinutes: 30,
  });
  const scanner = repositoryValue.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("v6-snapshot-scanner"),
    leaseDurationMs: 3_600_000,
    now: "2026-08-09T12:00:00.000Z",
  });
  const prepared = prepareIntent(repositoryValue, identityValue, scanner, {
    expectedCursorAfter: "2026-08-09T12:00:00.000Z",
    scheduledFor: "2026-08-09T12:15:00.000Z",
  });
  repositoryValue.close();

  const legacy = new DatabaseSync(databasePathValue);
  restorePreManualScheduleTables(legacy);
  legacy.exec(`
    BEGIN IMMEDIATE;
    DROP TABLE schedule_activation_snapshots;
    ALTER TABLE schedule_controls DROP COLUMN activation_snapshot_id;
    ALTER TABLE schedule_controls DROP COLUMN activation_snapshot_digest;
    ALTER TABLE schedule_run_intents DROP COLUMN activation_snapshot_id;
    ALTER TABLE schedule_run_intents DROP COLUMN activation_snapshot_digest;
    DROP TABLE schedule_business_owner_acceptance_heads;
    DROP TABLE schedule_business_owner_acceptance_revisions;
    DROP TABLE schedule_run_result_receipts;
    ALTER TABLE schedule_run_executions DROP COLUMN canonical_terminal_evidence_digest;
    ALTER TABLE schedule_run_executions DROP COLUMN result_receipt_digest;
    ALTER TABLE schedule_run_executions DROP COLUMN result_receipt_requirement;
    DROP TABLE IF EXISTS schedule_run_configurations;
    UPDATE schedule_control_schema SET version = 6 WHERE singleton = 1;
    COMMIT;
  `);
  legacy.close();

  repositoryValue = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const migratedControl = repositoryValue.getControl(identityValue);
  assert.equal(migratedControl.activationState, "paused", "legacy active controls without snapshots fail closed");
  assert.equal(migratedControl.effectiveActive, false);
  assert.equal(migratedControl.activationSnapshotId, null);
  assert.equal(migratedControl.activationSnapshotDigest, null);
  assert.equal(migratedControl.scanner.leaseId, null);
  assert.equal(migratedControl.scanner.ownerDigest, null);
  assert.equal(migratedControl.scanner.leaseExpiresAt, null);
  assert.equal(migratedControl.scanner.fencingToken, active.scanner.fencingToken + 2);
  const migratedIntent = repositoryValue.getIntent(prepared.runId, { tenantScope: identityValue.tenantScope });
  assert.equal(migratedIntent.intentVersion, prepared.intentVersion + 1);
  assert.equal(migratedIntent.intentState, "reconcile_required");
  assert.equal(migratedIntent.lastErrorCode, "schedule_control_activation_snapshot_missing");
  assert.equal(migratedIntent.activationSnapshotId, null);
  assert.equal(migratedIntent.activationSnapshotDigest, null);
  assert.equal(repositoryValue.getIntent(prepared.runId, { tenantScope: "tenant-other" }), null);
  assert.throws(() => repositoryValue.resolveActiveActivationSnapshot({
    ...identityValue,
    activationVersion: active.activationVersion,
    activationSnapshotId: active.activationSnapshotId,
    activationSnapshotDigest: active.activationSnapshotDigest,
  }), hasCode("schedule_control_activation_snapshot_not_active"));
  repositoryValue.close();

  const inspected = new DatabaseSync(databasePathValue, { readOnly: true });
  assert.equal(inspected.prepare("SELECT version FROM schedule_control_schema WHERE singleton = 1").get().version, 15);
  assert.ok(inspected.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schedule_activation_snapshots'").get());
  assert.equal(inspected.prepare("SELECT COUNT(*) AS count FROM schedule_activation_snapshots").get().count, 0);
  inspected.close();
}

function testMissingSnapshotBlocksCursorCommit(databasePathValue) {
  const identityValue = {
    tenantScope: "tenant-missing-snapshot",
    employeeId: "employee-missing-snapshot",
    scheduleId: "schedule-missing-snapshot",
  };
  const activatedAtValue = "2026-08-09T13:00:00.000Z";
  let repositoryValue = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const active = activatePolicy(repositoryValue, identityValue, {
    activatedAt: activatedAtValue,
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 0,
  });
  const scanner = repositoryValue.claimScannerLease({
    ...identityValue,
    ownerDigest: digest("missing-snapshot-scanner"),
    leaseDurationMs: 3_600_000,
    now: activatedAtValue,
  });
  repositoryValue.close();

  const database = new DatabaseSync(databasePathValue);
  database.prepare("DELETE FROM schedule_activation_snapshots WHERE snapshot_id = ?")
    .run(active.activationSnapshotId);
  database.close();

  repositoryValue = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  assert.throws(() => repositoryValue.commitCursorAndPrepareIntent({
    ...identityValue,
    ...leaseIdentity(scanner),
    expectedCursorAfter: activatedAtValue,
    throughInclusive: "2026-08-09T13:15:00.000Z",
    scheduledFor: "2026-08-09T13:15:00.000Z",
    committedAt: "2026-08-09T13:15:00.000Z",
  }), hasCode("schedule_control_activation_snapshot_binding_mismatch"));
  assert.equal(repositoryValue.getControl(identityValue).cursorAfter, activatedAtValue);
  assert.equal(repositoryValue.listIncompleteIntents({ tenantScope: identityValue.tenantScope }).length, 0);
  repositoryValue.close();
}

function testV1ControlMigration(databasePathValue) {
  const legacy = new DatabaseSync(databasePathValue);
  restorePreManualScheduleTables(legacy);
  legacy.exec(`
    CREATE TABLE schedule_control_schema (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      version INTEGER NOT NULL
    );
    INSERT INTO schedule_control_schema (singleton, version) VALUES (1, 1);
    CREATE TABLE schedule_controls (
      tenant_scope TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      control_version INTEGER NOT NULL,
      activation_version INTEGER NOT NULL,
      activation_state TEXT NOT NULL,
      registration_version INTEGER NOT NULL,
      schedule_version TEXT NOT NULL,
      schedule_policy_digest TEXT NOT NULL,
      execution_contract_digest TEXT NOT NULL,
      activated_at TEXT NOT NULL,
      cursor_after TEXT NOT NULL,
      next_scan_at TEXT,
      emergency_stop_active INTEGER NOT NULL,
      emergency_stop_version INTEGER NOT NULL,
      emergency_stop_reason_code TEXT,
      emergency_stopped_at TEXT,
      scanner_fencing_token INTEGER NOT NULL,
      scanner_lease_id TEXT,
      scanner_owner_digest TEXT,
      scanner_lease_expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (tenant_scope, employee_id, schedule_id)
    );
    CREATE TABLE schedule_run_intents (
      run_id TEXT PRIMARY KEY,
      intent_version INTEGER NOT NULL CHECK (intent_version > 0),
      tenant_scope TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      activation_version INTEGER NOT NULL CHECK (activation_version > 0),
      schedule_version TEXT NOT NULL,
      schedule_policy_digest TEXT NOT NULL,
      execution_contract_digest TEXT NOT NULL,
      scheduled_for TEXT NOT NULL,
      expected_trigger_id TEXT NOT NULL,
      expected_execution_task_id TEXT NOT NULL,
      execution_task_id TEXT,
      intent_state TEXT NOT NULL,
      overlap_outcome TEXT NOT NULL,
      scanner_fencing_token INTEGER NOT NULL CHECK (scanner_fencing_token > 0),
      observed_task_status TEXT,
      last_error_code TEXT,
      prepared_at TEXT NOT NULL,
      submitted_at TEXT,
      reconciled_at TEXT,
      terminal_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (tenant_scope, employee_id, schedule_id, scheduled_for)
    );
    INSERT INTO schedule_controls (
      tenant_scope, employee_id, schedule_id,
      control_version, activation_version, activation_state,
      registration_version, schedule_version, schedule_policy_digest, execution_contract_digest,
      activated_at, cursor_after, next_scan_at,
      emergency_stop_active, emergency_stop_version,
      scanner_fencing_token, created_at, updated_at
    ) VALUES (
      'tenant-legacy', 'employee-legacy', 'schedule-legacy',
      1, 1, 'paused', 1, 'schedule-v1', '${digest("legacy-policy")}', '${digest("legacy-execution")}',
      '2026-08-09T00:00:00.000Z', '2026-08-09T00:15:00.000Z', NULL,
      0, 0, 1, '2026-08-09T00:00:00.000Z', '2026-08-09T00:15:00.000Z'
    );
  `);
  legacy.close();
  const migrated = createSqliteScheduleControlRepository({ databasePath: databasePathValue });
  const identityValue = {
    tenantScope: "tenant-legacy",
    employeeId: "employee-legacy",
    scheduleId: "schedule-legacy",
  };
  const preserved = migrated.getControl(identityValue);
  assert.equal(preserved.maxConcurrentRuns, null, "v1 policy is not fabricated during migration");
  assert.equal(preserved.overlapWindowMinutes, null);
  const migratedSnapshot = activationSnapshot(identityValue, {
    activatedAt: "2026-08-09T01:00:00.000Z",
    activationVersion: 2,
    registrationVersion: 2,
    scheduleVersion: "schedule-v2",
    maxConcurrentRuns: 1,
    overlapWindowMinutes: 30,
  });
  const reregistered = migrated.initializeRegisteredControl({
    tenantScope: migratedSnapshot.tenantScope,
    employeeId: migratedSnapshot.employeeId,
    scheduleId: migratedSnapshot.scheduleId,
    expectedControlVersion: preserved.controlVersion,
    registrationVersion: migratedSnapshot.registrationVersion,
    scheduleVersion: migratedSnapshot.scheduleVersion,
    schedulePolicyDigest: migratedSnapshot.schedulePolicyDigest,
    executionContractDigest: migratedSnapshot.executionContractDigest,
    maxConcurrentRuns: migratedSnapshot.maxConcurrentRuns,
    overlapWindowMinutes: migratedSnapshot.overlapWindowMinutes,
    initializedAt: migratedSnapshot.createdAt,
  });
  assert.equal(reregistered.activationState, "registered");
  assert.equal(reregistered.activatedAt, null);
  assert.equal(reregistered.cursorAfter, null);
  assert.equal(reregistered.activationSnapshotId, null);
  assert.equal(reregistered.activationSnapshotDigest, null);
  const reactivated = migrated.activate({
    activationSnapshot: migratedSnapshot,
    expectedControlVersion: reregistered.controlVersion,
  });
  assert.equal(reactivated.maxConcurrentRuns, 1);
  assert.equal(reactivated.overlapWindowMinutes, 30);
  assert.equal(reactivated.cursorAfter, "2026-08-09T01:00:00.000Z");
  migrated.close();
  const inspected = new DatabaseSync(databasePathValue, { readOnly: true });
  assert.equal(inspected.prepare("SELECT version FROM schedule_control_schema WHERE singleton = 1").get().version, 15);
  assert.ok(inspected.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schedule_run_executions'").get());
  inspected.close();
}

function activatePolicy(repositoryValue, identityValue, { activatedAt, maxConcurrentRuns, overlapWindowMinutes }) {
  return repositoryValue.activate({
    activationSnapshot: activationSnapshot(identityValue, {
      activatedAt,
      activationVersion: 1,
      maxConcurrentRuns,
      overlapWindowMinutes,
    }),
    expectedControlVersion: 0,
  });
}

function activationSnapshot(identityValue, {
  activatedAt,
  activationVersion,
  registrationVersion = 1,
  scheduleVersion = "schedule-v1",
  maxConcurrentRuns,
  overlapWindowMinutes,
}) {
  const taskDefinitionId = `task-${identityValue.scheduleId}`;
  const employeeVersion = `employee-v${registrationVersion}`;
  const executionContractDigest = digest(`${identityValue.scheduleId}-execution-${scheduleVersion}`);
  const taskBindingDigest = digest(`${identityValue.scheduleId}-binding-${scheduleVersion}`);
  const writebackContractDigest = digest(`${identityValue.scheduleId}-writeback-${scheduleVersion}`);
  const schedulePolicy = {
    maxConcurrentRuns,
    missedSlotPolicy: "latest_only",
    overlapWindowMinutes,
    scheduleScope: "department",
    ownerPrincipalType: "department",
    ownerPrincipalId: "department-schedule-test",
    schedule: "*/15 * * * *",
    timeoutSeconds: 600,
    timezone: "Asia/Shanghai",
  };
  const schedulePolicyDigest = crypto.createHash("sha256").update(JSON.stringify(schedulePolicy)).digest("hex");
  const createdAtMs = Date.parse(activatedAt);
  const approvedAt = new Date(createdAtMs - 2_000).toISOString();
  const passedAt = new Date(createdAtMs - 3_000).toISOString();
  const providerTimeoutPolicy = {
    contractVersion: "provider-timeout-policy.v1",
    policyVersion: "schedule-provider-timeout-v1",
    connectMs: 15_000,
    firstSemanticOutputMs: 60_000,
    streamIdleMs: 60_000,
    requestTotalMs: 300_000,
    taskExecutionTotalMs: 600_000,
  };
  const taskModelBinding = {
    contractVersion: "digital-employee-task-model-binding.v1",
    taskId: taskDefinitionId,
    assignmentId: `assignment-${identityValue.scheduleId}`,
    assignmentAppliedVersion: registrationVersion,
    assignmentSetDigest: digest(`${identityValue.scheduleId}-assignment-set-${scheduleVersion}`),
    bindingVersion: `binding-v${registrationVersion}`,
    status: "applied",
    modelId: "company-model-schedule-test",
    provider: "company-provider",
    providerName: "Company Provider",
    model: "company-model-runtime",
    modelLevelId: "level-standard",
    providerRouteId: "route-company-primary",
    requiredCapabilityProfileVersion: "capability-v1",
    bindingDigest: taskBindingDigest,
  };
  const providerTrial = {
    dryRunId: `dry-run-${identityValue.scheduleId}-v${activationVersion}`,
    attemptSequence: 1,
    dryRunVersion: activationVersion,
    registrationVersion,
    scheduleVersion,
    employeeVersion,
    schedulePolicyDigest,
    executionContractDigest,
    taskBindingDigest,
    outcome: "passed",
    evidenceDigest: digest(`${identityValue.scheduleId}-trial-evidence-${activationVersion}`),
    canonicalTaskId: `trial-task-${identityValue.scheduleId}-v${activationVersion}`,
    canonicalTaskRevision: 1,
    canonicalTaskStatus: "completed",
    passedAt,
  };
  const resultContract = createScheduleResultContract({
    contractVersion: "schedule-result-contract.v1",
    resultContractId: `result-${identityValue.scheduleId}`,
    resultContractVersion: registrationVersion,
    envelopeVersion: "schedule-structured-result.v1",
    resultType: "generic_schedule_report",
    schemaVersion: `schema-v${registrationVersion}`,
    payloadSchema: {
      type: "object",
      properties: { count: { type: "integer", minimum: 0, maximum: 1000 } },
      required: ["count"],
      additionalProperties: false,
    },
    outcomeRules: [{ outcomeCode: "ok", severityCode: "info", summaryCode: "completed_normally" }],
  });
  const alertContract = createScheduleResultAlertContract({
    contractVersion: "schedule-result-alert-contract.v1",
    alertContractId: `alert-${identityValue.scheduleId}`,
    alertContractVersion: registrationVersion,
    policyVersion: `alert-policy-v${registrationVersion}`,
    mode: "required",
    rules: [{
      ruleId: "owner-review",
      outcomeCodes: ["ok"],
      recipientRole: "business_owner",
      maxRecipients: 1,
    }],
  });
  const retentionDefinition = createScheduleResultRetentionDefinition({
    contractVersion: "schedule-result-retention-definition.v1",
    retentionDefinitionId: `retention-${identityValue.scheduleId}`,
    retentionDefinitionVersion: registrationVersion,
    payloadRetentionSeconds: 86_400,
  });
  const authority = createScheduleResultProcessingAuthority({ resultContract, alertContract, retentionDefinition });
  processingAuthorityFixtures.set(
    `${identityValue.tenantScope}:${authority.processingAuthorityDigest}`,
    Object.freeze({
      contractVersion: "schedule-result-processing-resolution.v1",
      authority,
      resultContract,
      alertContract,
      retentionDefinition,
    }),
  );
  const taskExecutionDefinition = normalizeScheduleTaskExecutionDefinition({
    contractVersion: "schedule-task-execution-definition.v2",
    taskDefinitionId,
    taskDefinitionVersion: registrationVersion,
    executionMode: "single_provider_structured_result",
    systemInstruction: "Process the governed Schedule input and return the required structured result.",
    taskInstruction: "Evaluate the bounded input snapshot using the published generic task definition.",
    inputContract: {
      contractVersion: "schedule-task-input-contract.v2",
      inputContractId: `input-${identityValue.scheduleId}`,
      inputContractVersion: registrationVersion,
      sourceAdapterId: "governed-source-adapter-test",
      sourceBindingDigest: digest(`${identityValue.scheduleId}-source-binding-${scheduleVersion}`),
      retrievalMode: "snapshot_at_execution",
      maxItems: 100,
      maxPayloadBytes: 262_144,
      retentionDefinition: {
        contractVersion: "schedule-task-input-retention-definition.v1",
        retentionDefinitionId: `input-retention-${identityValue.scheduleId}`,
        retentionDefinitionVersion: registrationVersion,
        snapshotRetentionSeconds: 86_400,
        purgeGate: "canonical_terminal_and_control_converged",
        purgeMode: "delete_encrypted_snapshot",
      },
    },
    resultContractDigest: authority.resultContractDigest,
    providerRequestPolicy: {
      contractVersion: "schedule-task-provider-request-policy.v1",
      maxInputBytes: 262_144,
      maxOutputTokens: 2_048,
      responseMode: "structured_result",
      store: false,
      toolAccess: "none",
      writeback: "none",
    },
  });
  taskExecutionDefinitionFixtures.set(
    `${identityValue.tenantScope}:${executionContractDigest}`,
    Object.freeze({
      contractVersion: "schedule-task-execution-definition-resolution.v1",
      executionContractDigest,
      definition: taskExecutionDefinition,
      payloadBoundary: "internal_only",
      publishedAt: approvedAt,
    }),
  );
  const acceptanceKey = `${identityValue.tenantScope}:${identityValue.employeeId}:${identityValue.scheduleId}`;
  const acceptanceVersion = (acceptanceVersions.get(acceptanceKey) || 0) + 1;
  acceptanceVersions.set(acceptanceKey, acceptanceVersion);
  const ownerSubjectDigest = digest(`${identityValue.scheduleId}-business-owner`);
  const ownerAuthorization = {
    issuer: "enterprise-sso",
    subjectDigest: ownerSubjectDigest,
    authorizationDigest: digest(`${identityValue.scheduleId}-owner-authorization`),
    permissionDigest: digest(`${identityValue.scheduleId}-owner-permission`),
    ownerMembershipDigest: digest(`${identityValue.scheduleId}-owner-membership`),
  };
  const candidate = createScheduleBusinessOwnerAcceptanceCandidateV2({
    contractVersion: "schedule-business-owner-acceptance-candidate.v2",
    ...identityValue,
    employeeVersion,
    scheduleVersion,
    registrationVersion,
    registrarSubjectDigest: digest(`${identityValue.scheduleId}-registrar`),
    taskDefinitionId,
    schedulePolicyDigest,
    executionContractDigest,
    taskBindingDigest,
    providerTrial,
    providerTimeoutPolicy,
    resultContractDigest: authority.resultContractDigest,
    alertContractDigest: authority.alertContractDigest,
    retentionDefinitionDigest: authority.retentionDefinitionDigest,
    processingAuthorityDigest: authority.processingAuthorityDigest,
    writebackContractDigest,
    ownerAssignment: {
      contractVersion: "digital-employee-business-owner-assignment.v1",
      role: "businessOwner",
      assigneeType: "user",
      assignmentVersion: 1,
      assigneeSubjectDigest: ownerSubjectDigest,
      assignmentDigest: digest(`${identityValue.scheduleId}-owner-assignment`),
    },
    ownerAuthorityValidUntil: new Date(createdAtMs + 172_800_000).toISOString(),
    ownerAuthorization,
    personnelAuthority: {
      contractVersion: "personnel-owner-authority.v1",
      authorityVersion: "personnel-v1",
      authorityDigest: digest(`${identityValue.scheduleId}-personnel-authority`),
      ownerMembershipDigest: ownerAuthorization.ownerMembershipDigest,
    },
    acceptancePolicy: {
      contractVersion: "schedule-business-owner-acceptance-policy.v1",
      policyVersion: "owner-policy-v1",
      maxValiditySeconds: 86_400,
      policyDigest: digest(`${identityValue.scheduleId}-acceptance-policy`),
    },
    readiness: {
      contractVersion: "schedule-pre-owner-readiness.v1",
      readinessVersion: registrationVersion,
      readinessDigest: digest(`${identityValue.scheduleId}-readiness-${activationVersion}`),
    },
  });
  const acceptance = createScheduleBusinessOwnerAcceptanceRevisionV2({
    acceptanceVersion,
    actor: ownerAuthorization,
    candidate,
    decidedAt: approvedAt,
    decision: "accepted",
    validUntil: new Date(createdAtMs + 86_398_000).toISOString(),
  });
  const approval = projectScheduleBusinessOwnerAcceptanceProofV2({
    acceptance,
    currentCandidate: candidate,
    evaluatedAt: activatedAt,
  });
  const snapshot = createScheduleActivationSnapshotV2({
    contractVersion: "schedule-activation-snapshot.v2",
    snapshotVersion: activationVersion,
    activationVersion,
    registrationVersion,
    tenantScope: identityValue.tenantScope,
    employeeId: identityValue.employeeId,
    employeeVersion,
    scheduleId: identityValue.scheduleId,
    scheduleVersion,
    taskDefinitionId,
    cron: schedulePolicy.schedule,
    timezone: schedulePolicy.timezone,
    missedSlotPolicy: schedulePolicy.missedSlotPolicy,
    timeoutSeconds: schedulePolicy.timeoutSeconds,
    maxConcurrentRuns,
    overlapWindowMinutes,
    scheduleScope: schedulePolicy.scheduleScope,
    owner: {
      principalType: schedulePolicy.ownerPrincipalType,
      principalId: schedulePolicy.ownerPrincipalId,
    },
    actor: {
      issuer: "fortress-sso-v3",
      subjectDigest: digest(`${identityValue.employeeId}-activation-actor`),
      authorizationDigest: digest(`${identityValue.employeeId}-activation-authorization`),
      permissionDigest: digest(`${identityValue.employeeId}-activation-permission`),
    },
    schedulePolicyDigest,
    executionContractDigest,
    providerTimeoutPolicy,
    taskModelBinding,
    approval,
    providerTrial,
    resultContractDigest: authority.resultContractDigest,
    alertContractDigest: authority.alertContractDigest,
    retentionDefinitionDigest: authority.retentionDefinitionDigest,
    processingAuthorityDigest: authority.processingAuthorityDigest,
    writebackContractDigest,
    createdAt: activatedAt,
  });
  activationAcceptanceFixtures.set(snapshot.snapshotDigest, acceptance);
  return snapshot;
}

function initializeSnapshotControl(control, snapshot) {
  return control.initializeRegisteredControl({
    tenantScope: snapshot.tenantScope,
    employeeId: snapshot.employeeId,
    scheduleId: snapshot.scheduleId,
    expectedControlVersion: 0,
    registrationVersion: snapshot.registrationVersion,
    scheduleVersion: snapshot.scheduleVersion,
    schedulePolicyDigest: snapshot.schedulePolicyDigest,
    executionContractDigest: snapshot.executionContractDigest,
    maxConcurrentRuns: snapshot.maxConcurrentRuns,
    overlapWindowMinutes: snapshot.overlapWindowMinutes,
    initializedAt: snapshot.createdAt,
  });
}

function legacySnapshotFromV2(snapshot) {
  const {
    snapshotDigest: _snapshotDigest,
    retentionDefinitionDigest: _retentionDefinitionDigest,
    processingAuthorityDigest: _processingAuthorityDigest,
    ...body
  } = snapshot;
  const {
    contractVersion: _approvalContractVersion,
    acceptanceCandidateDigest: _acceptanceCandidateDigest,
    acceptanceRevisionDigest: _acceptanceRevisionDigest,
    proofDigest: _proofDigest,
    retentionDefinitionDigest: _approvalRetentionDefinitionDigest,
    processingAuthorityDigest: _approvalProcessingAuthorityDigest,
    ...approval
  } = snapshot.approval;
  return createScheduleActivationSnapshot({
    ...body,
    contractVersion: "schedule-activation-snapshot.v1",
    approval,
  });
}

function downgradeActivationSnapshotsToV11(database) {
  restorePreManualScheduleTables(database);
  database.exec(`
    DROP INDEX schedule_activation_snapshots_lookup_idx;
    ALTER TABLE schedule_activation_snapshots RENAME TO schedule_activation_snapshots_v12_fixture;
    CREATE TABLE schedule_activation_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      snapshot_version INTEGER NOT NULL CHECK (snapshot_version > 0),
      snapshot_digest TEXT NOT NULL,
      tenant_scope TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      activation_version INTEGER NOT NULL CHECK (activation_version > 0),
      registration_version INTEGER NOT NULL CHECK (registration_version > 0),
      schedule_version TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (tenant_scope, employee_id, schedule_id, activation_version)
    );
    INSERT INTO schedule_activation_snapshots (
      snapshot_id, snapshot_version, snapshot_digest,
      tenant_scope, employee_id, schedule_id, activation_version,
      registration_version, schedule_version, snapshot_json, created_at
    )
    SELECT
      snapshot_id, snapshot_version, snapshot_digest,
      tenant_scope, employee_id, schedule_id, activation_version,
      registration_version, schedule_version, snapshot_json, created_at
    FROM schedule_activation_snapshots_v12_fixture;
    DROP TABLE schedule_activation_snapshots_v12_fixture;
    CREATE INDEX schedule_activation_snapshots_lookup_idx
      ON schedule_activation_snapshots (tenant_scope, employee_id, schedule_id, activation_version);
  `);
}

function prepareIntent(repositoryValue, identityValue, scannerLease, { expectedCursorAfter, scheduledFor }) {
  return repositoryValue.commitCursorAndPrepareIntent({
    ...identityValue,
    ...leaseIdentity(scannerLease),
    expectedCursorAfter,
    throughInclusive: scheduledFor,
    scheduledFor,
    committedAt: scheduledFor,
  }).intent;
}

function submitIntent(repositoryValue, intent) {
  return repositoryValue.markSubmitted({
    tenantScope: intent.tenantScope,
    runId: intent.runId,
    expectedIntentVersion: intent.intentVersion,
    executionTaskId: intent.expectedExecutionTaskId,
    submittedAt: new Date(Date.parse(intent.scheduledFor) + 1).toISOString(),
  });
}

function claimExecution(repositoryValue, intent, {
  owner,
  now,
  leaseDurationMs = 3_600_000,
  taskFencingToken = 1,
  taskLeaseId = `task-lease-${intent.runId.slice(-12)}`,
  taskLeaseExpiresAt = "2026-08-10T00:00:00.000Z",
}) {
  return repositoryValue.claimRunExecution({
    tenantScope: intent.tenantScope,
    employeeId: intent.employeeId,
    scheduleId: intent.scheduleId,
    runId: intent.runId,
    executionTaskId: intent.executionTaskId,
    expectedIntentVersion: intent.intentVersion,
    activationVersion: intent.activationVersion,
    taskLeaseId,
    taskOwnerDigest: digest(`task-owner-${owner}`),
    taskFencingToken,
    taskLeaseExpiresAt,
    runOwnerDigest: digest(owner),
    admissionOutcome: "admitted",
    leaseDurationMs,
    now,
  });
}

function digest(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function hasCode(code) {
  return (error) => error?.code === code;
}

function stopAudit(reasonCode, safeReason) {
  return {
    reasonCode,
    safeReason,
    actor: {
      principalId: "principal-admin-a",
      displayName: "测试管理员",
      nameStatus: "verified",
      identitySource: "fortress-sso-v3",
      resolvedAt: "2026-08-09T00:00:00.000Z",
    },
  };
}
