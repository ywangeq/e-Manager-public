import { normalizeIdentity } from "./schedule-control-sqlite-operation-support.mjs";
import { token, positiveInteger, digest, canonicalTimestamp, liveTaskLeaseExpiry, boundedInteger, cappedLeaseExpiry, transaction, controlError } from "./schedule-control-sqlite-helpers.mjs";
import { rowToRunExecution } from "./schedule-control-sqlite-execution-support.mjs";
import crypto from "node:crypto";

// One injected connection; original transaction and fencing bodies are retained.
export function createScheduleControlSqliteClaims({ database, requireControl, requireIntent, readRunExecution, requireActiveSnapshotRow }) {

  function claimRunExecution({
    tenantScope,
    employeeId,
    scheduleId,
    runId,
    executionTaskId,
    expectedIntentVersion,
    activationVersion,
    taskLeaseId,
    taskOwnerDigest,
    taskFencingToken,
    taskLeaseExpiresAt,
    runOwnerDigest,
    leaseDurationMs = 30_000,
    now = new Date(),
  } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const safeRunId = token(runId, "runId");
    const taskId = token(executionTaskId, "executionTaskId");
    const expectedVersion = positiveInteger(expectedIntentVersion, "expectedIntentVersion");
    const expectedActivation = positiveInteger(activationVersion, "activationVersion");
    const safeTaskLeaseId = token(taskLeaseId, "taskLeaseId");
    const safeTaskOwnerDigest = digest(taskOwnerDigest, "taskOwnerDigest");
    const safeTaskFencingToken = positiveInteger(taskFencingToken, "taskFencingToken");
    const safeRunOwnerDigest = digest(runOwnerDigest, "runOwnerDigest");
    const safeNow = canonicalTimestamp(now, "now");
    const safeTaskLeaseExpiresAt = liveTaskLeaseExpiry(taskLeaseExpiresAt, safeNow);
    const duration = boundedInteger(leaseDurationMs, 1, 86_400_000, "leaseDurationMs");
    const leaseExpiresAt = cappedLeaseExpiry(safeNow, duration, safeTaskLeaseExpiresAt);
    return transaction(database, () => {
      const control = requireControl(identity);
      const intent = requireIntent(safeRunId, identity.tenantScope);
      requireRunExecutionClaim({
        activationVersion: expectedActivation,
        control,
        executionTaskId: taskId,
        expectedIntentVersion: expectedVersion,
        identity,
        intent,
      });
      const existing = readRunExecution(safeRunId, identity.tenantScope);
      if (existing) {
        requireSameRunExecution(existing, {
          activationVersion: expectedActivation,
          executionTaskId: taskId,
          identity,
          taskFencingToken: safeTaskFencingToken,
          taskLeaseId: safeTaskLeaseId,
          taskLeaseExpiresAt: safeTaskLeaseExpiresAt,
          taskOwnerDigest: safeTaskOwnerDigest,
          runOwnerDigest: safeRunOwnerDigest,
        });
        return rowToRunExecution(existing);
      }
      const windowEnd = intent.scheduled_for;
      const windowStart = new Date(
        Date.parse(windowEnd) - control.overlap_window_minutes * 60_000,
      ).toISOString();
      const activeCount = Number(database.prepare(`
        SELECT COUNT(*) AS count
        FROM schedule_run_executions
        WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
          AND execution_state IN ('active', 'cancel_requested')
      `).get(identity.tenantScope, identity.employeeId, identity.scheduleId).count);
      let admissionOutcome = "admitted";
      if (activeCount >= control.max_concurrent_runs) {
        admissionOutcome = "skipped_max_concurrency";
      } else if (control.overlap_window_minutes > 0) {
        const overlapping = database.prepare(`
          SELECT run_id
          FROM schedule_run_executions
          WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
            AND execution_state IN ('active', 'cancel_requested', 'reconcile_blocked')
            AND window_start < ? AND ? < window_end
          LIMIT 1
        `).get(
          identity.tenantScope,
          identity.employeeId,
          identity.scheduleId,
          windowEnd,
          windowStart,
        );
        if (overlapping) admissionOutcome = "skipped_overlap_window";
      }
      const admitted = admissionOutcome === "admitted";
      const leaseId = admitted ? `schedule-run-lease-${crypto.randomUUID()}` : null;
      database.prepare(`
        INSERT INTO schedule_run_executions (
          run_id, execution_version, tenant_scope, employee_id, schedule_id,
          execution_task_id, activation_version, window_start, window_end,
          execution_state, execution_phase, admission_outcome,
          lease_id, owner_digest, fencing_token, lease_expires_at,
          task_lease_id, task_owner_digest, task_fencing_token, task_lease_expires_at,
          result_receipt_requirement,
          claimed_at, released_at, updated_at
        ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'required', ?, ?, ?)
      `).run(
        safeRunId,
        identity.tenantScope,
        identity.employeeId,
        identity.scheduleId,
        taskId,
        expectedActivation,
        windowStart,
        windowEnd,
        admitted ? "active" : "skipped_admission",
        "pre_effect",
        admissionOutcome,
        leaseId,
        admitted ? safeRunOwnerDigest : null,
        admitted ? 1 : 0,
        admitted ? leaseExpiresAt : null,
        safeTaskLeaseId,
        safeTaskOwnerDigest,
        safeTaskFencingToken,
        safeTaskLeaseExpiresAt,
        safeNow,
        admitted ? null : safeNow,
        safeNow,
      );
      return rowToRunExecution(readRunExecution(safeRunId, identity.tenantScope));
    });
  }

  function rebindPreEffectRunExecution({
    tenantScope,
    employeeId,
    scheduleId,
    runId,
    executionTaskId,
    expectedIntentVersion,
    expectedExecutionVersion,
    activationVersion,
    taskLeaseId,
    taskOwnerDigest,
    taskFencingToken,
    taskLeaseExpiresAt,
    runOwnerDigest,
    leaseDurationMs = 30_000,
    now = new Date(),
  } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const safeRunId = token(runId, "runId");
    const taskId = token(executionTaskId, "executionTaskId");
    const expectedIntent = positiveInteger(expectedIntentVersion, "expectedIntentVersion");
    const expectedExecution = positiveInteger(expectedExecutionVersion, "expectedExecutionVersion");
    const expectedActivation = positiveInteger(activationVersion, "activationVersion");
    const safeTaskLeaseId = token(taskLeaseId, "taskLeaseId");
    const safeTaskOwnerDigest = digest(taskOwnerDigest, "taskOwnerDigest");
    const safeTaskFencingToken = positiveInteger(taskFencingToken, "taskFencingToken");
    const safeRunOwnerDigest = digest(runOwnerDigest, "runOwnerDigest");
    const safeNow = canonicalTimestamp(now, "now");
    const safeTaskLeaseExpiresAt = liveTaskLeaseExpiry(taskLeaseExpiresAt, safeNow);
    const duration = boundedInteger(leaseDurationMs, 1, 86_400_000, "leaseDurationMs");
    const leaseExpiresAt = cappedLeaseExpiry(safeNow, duration, safeTaskLeaseExpiresAt);
    const leaseId = `schedule-run-lease-${crypto.randomUUID()}`;
    return transaction(database, () => {
      const control = requireControl(identity);
      const intent = requireIntent(safeRunId, identity.tenantScope);
      requireRunExecutionClaim({
        activationVersion: expectedActivation,
        control,
        executionTaskId: taskId,
        expectedIntentVersion: expectedIntent,
        identity,
        intent,
      });
      const existing = readRunExecution(safeRunId, identity.tenantScope);
      const matches = existing && existing.execution_version === expectedExecution &&
        existing.employee_id === identity.employeeId && existing.schedule_id === identity.scheduleId &&
        existing.execution_task_id === taskId && existing.activation_version === expectedActivation &&
        existing.execution_state === "active" && existing.execution_phase === "pre_effect" &&
        existing.admission_outcome === "admitted" && existing.lease_expires_at <= safeNow &&
        existing.task_lease_expires_at !== null &&
        safeTaskFencingToken > existing.task_fencing_token;
      if (!matches) throw controlError("schedule_control_run_execution_takeover_conflict");
      const result = database.prepare(`
        UPDATE schedule_run_executions
        SET execution_version = execution_version + 1,
            lease_id = ?, owner_digest = ?, fencing_token = fencing_token + 1,
            lease_expires_at = ?, task_lease_id = ?, task_owner_digest = ?, task_fencing_token = ?,
            task_lease_expires_at = ?, claimed_at = ?, updated_at = ?
        WHERE run_id = ? AND tenant_scope = ? AND execution_version = ?
          AND execution_state = 'active' AND execution_phase = 'pre_effect'
          AND execution_task_id = ? AND activation_version = ?
          AND lease_expires_at <= ? AND task_lease_expires_at IS NOT NULL AND task_fencing_token < ?
      `).run(
        leaseId,
        safeRunOwnerDigest,
        leaseExpiresAt,
        safeTaskLeaseId,
        safeTaskOwnerDigest,
        safeTaskFencingToken,
        safeTaskLeaseExpiresAt,
        safeNow,
        safeNow,
        safeRunId,
        identity.tenantScope,
        expectedExecution,
        taskId,
        expectedActivation,
        safeNow,
        safeTaskFencingToken,
      );
      if (result.changes !== 1) throw controlError("schedule_control_run_execution_takeover_conflict");
      return rowToRunExecution(readRunExecution(safeRunId, identity.tenantScope));
    });
  }

  function requireRunExecutionClaim({
    activationVersion,
    control,
    executionTaskId,
    expectedIntentVersion,
    identity,
    intent,
  }) {
    let storedSnapshot;
    try {
      storedSnapshot = requireActiveSnapshotRow(control);
    } catch {
      throw controlError("schedule_control_run_execution_governance_changed");
    }
    const snapshot = storedSnapshot.snapshot;
    const validControl = (control.activation_state === "active" || (intent.manual_request_digest && control.activation_state === "paused")) && control.emergency_stop_active === 0 &&
      control.activation_version === activationVersion &&
      Number.isInteger(control.max_concurrent_runs) && Number.isInteger(control.overlap_window_minutes);
    const validIntent = intent.intent_version === expectedIntentVersion && intent.intent_state === "submitted" &&
      intent.tenant_scope === identity.tenantScope && intent.employee_id === identity.employeeId &&
      intent.schedule_id === identity.scheduleId && intent.execution_task_id === executionTaskId &&
      intent.activation_version === activationVersion && intent.schedule_version === control.schedule_version &&
      intent.activation_snapshot_id === control.activation_snapshot_id &&
      intent.activation_snapshot_digest === control.activation_snapshot_digest &&
      intent.schedule_policy_digest === control.schedule_policy_digest &&
      intent.execution_contract_digest === control.execution_contract_digest;
    const validSnapshot = snapshot.tenantScope === identity.tenantScope &&
      snapshot.employeeId === identity.employeeId && snapshot.scheduleId === identity.scheduleId &&
      snapshot.activationVersion === activationVersion && storedSnapshot.snapshotId === control.activation_snapshot_id &&
      storedSnapshot.snapshotDigest === control.activation_snapshot_digest &&
      snapshot.scheduleVersion === control.schedule_version &&
      snapshot.schedulePolicyDigest === control.schedule_policy_digest &&
      snapshot.executionContractDigest === control.execution_contract_digest &&
      /^[a-f0-9]{64}$/.test(snapshot.resultContractDigest);
    if (!validControl || !validIntent || !validSnapshot) {
      throw controlError("schedule_control_run_execution_governance_changed");
    }
  }

  function requireSameRunExecution(existing, {
    activationVersion,
    executionTaskId,
    identity,
    taskFencingToken,
    taskLeaseId,
    taskLeaseExpiresAt,
    taskOwnerDigest,
    runOwnerDigest,
  }) {
    const matches = existing.tenant_scope === identity.tenantScope &&
      existing.employee_id === identity.employeeId && existing.schedule_id === identity.scheduleId &&
      existing.execution_task_id === executionTaskId && existing.activation_version === activationVersion &&
      existing.task_lease_id === taskLeaseId && existing.task_owner_digest === taskOwnerDigest &&
      existing.task_fencing_token === taskFencingToken && existing.task_lease_expires_at === taskLeaseExpiresAt &&
      (existing.execution_state !== "active" || existing.owner_digest === runOwnerDigest);
    if (!matches) throw controlError("schedule_control_run_execution_idempotency_conflict");
  }

  return { claimRunExecution, rebindPreEffectRunExecution, requireRunExecutionClaim, requireSameRunExecution };
}
