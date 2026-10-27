import { token, positiveInteger, canonicalTimestamp, controlError, transaction } from "./schedule-control-sqlite-helpers.mjs";
import { normalizeDualRunLeaseIdentity, rowToRunExecution } from "./schedule-control-sqlite-execution-support.mjs";
import { normalizeIdentity } from "./schedule-control-sqlite-operation-support.mjs";
import { scheduleTriggerSlotDigest } from "./schedule-trigger-service.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createScheduleControlSqliteDispatch({ database, readRunExecution, now, requireIntent, requireControl, requireRunExecutionClaim, readRunResultReceipt }) {

  function prepareRunExecutionEffectDispatch({
    tenantScope,
    runId,
    expectedExecutionVersion,
    leaseId,
    ownerDigest,
    fencingToken,
    taskLeaseId,
    taskOwnerDigest,
    taskFencingToken,
    preparedAt,
  } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeRunId = token(runId, "runId");
    const expectedExecution = positiveInteger(expectedExecutionVersion, "expectedExecutionVersion");
    const lease = normalizeDualRunLeaseIdentity({
      leaseId,
      ownerDigest,
      fencingToken,
      taskLeaseId,
      taskOwnerDigest,
      taskFencingToken,
    });
    const now = canonicalTimestamp(preparedAt, "preparedAt");
    const result = database.prepare(`
      UPDATE schedule_run_executions
      SET execution_version = execution_version + 1,
          execution_phase = 'effect_dispatch_prepared', updated_at = ?
      WHERE run_id = ? AND tenant_scope = ? AND execution_version = ?
        AND execution_state = 'active' AND execution_phase = 'pre_effect'
        AND lease_id = ? AND owner_digest = ? AND fencing_token = ?
        AND task_lease_id = ? AND task_owner_digest = ? AND task_fencing_token = ?
        AND lease_expires_at > ? AND task_lease_expires_at > ?
    `).run(
      now,
      safeRunId,
      safeTenant,
      expectedExecution,
      lease.leaseId,
      lease.ownerDigest,
      lease.fencingToken,
      lease.taskLeaseId,
      lease.taskOwnerDigest,
      lease.taskFencingToken,
      now,
      now,
    );
    if (result.changes !== 1) throw controlError("schedule_control_run_execution_phase_conflict");
    return rowToRunExecution(readRunExecution(safeRunId, safeTenant));
  }

  function guardRunExecutionEffectDispatch({
    tenantScope,
    runId,
    executionTaskId,
    expectedIntentVersion,
    expectedExecutionVersion,
    activationVersion,
    leaseId,
    ownerDigest,
    fencingToken,
    leaseExpiresAt,
    taskLeaseId,
    taskOwnerDigest,
    taskFencingToken,
    taskLeaseExpiresAt,
  } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeRunId = token(runId, "runId");
    const taskId = token(executionTaskId, "executionTaskId");
    const expectedIntent = positiveInteger(expectedIntentVersion, "expectedIntentVersion");
    const expectedExecution = positiveInteger(expectedExecutionVersion, "expectedExecutionVersion");
    const expectedActivation = positiveInteger(activationVersion, "activationVersion");
    const lease = normalizeDualRunLeaseIdentity({
      leaseId,
      ownerDigest,
      fencingToken,
      taskLeaseId,
      taskOwnerDigest,
      taskFencingToken,
    });
    const expectedLeaseExpiry = canonicalTimestamp(leaseExpiresAt, "leaseExpiresAt");
    const expectedTaskLeaseExpiry = canonicalTimestamp(taskLeaseExpiresAt, "taskLeaseExpiresAt");
    if (typeof now !== "function") throw controlError("schedule_control_activation_authority_unavailable");
    const safeNow = canonicalTimestamp(now(), "now");
    return transaction(database, () => {
      const intent = requireIntent(safeRunId, safeTenant);
      const identity = normalizeIdentity({
        tenantScope: intent.tenant_scope,
        employeeId: intent.employee_id,
        scheduleId: intent.schedule_id,
      });
      const control = requireControl(identity);
      requireRunExecutionClaim({
        activationVersion: expectedActivation,
        control,
        executionTaskId: taskId,
        expectedIntentVersion: expectedIntent,
        identity,
        intent,
      });
      const execution = readRunExecution(safeRunId, safeTenant);
      const slotDigest = scheduleTriggerSlotDigest({
        tenantScope: intent.tenant_scope,
        employeeId: intent.employee_id,
        scheduleId: intent.schedule_id,
        scheduledFor: intent.scheduled_for, manualRequestDigest: intent.manual_request_digest ?? undefined,
      });
      const matches = execution && execution.execution_version === expectedExecution &&
        intent.run_id === `schedule_run_${slotDigest}` &&
        intent.expected_trigger_id === `schedule_trigger_${slotDigest}` &&
        intent.expected_execution_task_id === `task_${slotDigest}` &&
        taskId === `task_${slotDigest}` &&
        execution.tenant_scope === safeTenant && execution.employee_id === identity.employeeId &&
        execution.schedule_id === identity.scheduleId && execution.execution_task_id === taskId &&
        execution.window_end === intent.scheduled_for && execution.result_receipt_requirement === "required" &&
        execution.activation_version === expectedActivation && execution.execution_state === "active" &&
        execution.execution_phase === "effect_dispatch_prepared" && execution.admission_outcome === "admitted" &&
        execution.lease_id === lease.leaseId && execution.owner_digest === lease.ownerDigest &&
        execution.fencing_token === lease.fencingToken && execution.lease_expires_at === expectedLeaseExpiry &&
        execution.task_lease_id === lease.taskLeaseId && execution.task_owner_digest === lease.taskOwnerDigest &&
        execution.task_fencing_token === lease.taskFencingToken &&
        execution.task_lease_expires_at === expectedTaskLeaseExpiry &&
        expectedLeaseExpiry > safeNow && expectedTaskLeaseExpiry > safeNow &&
        readRunResultReceipt(safeRunId, safeTenant) === null;
      if (!matches) throw controlError("schedule_control_run_execution_effect_guard_fenced");
      const changed = database.prepare(`
        UPDATE schedule_run_executions
        SET execution_version = execution_version + 1, updated_at = ?
        WHERE run_id = ? AND tenant_scope = ? AND execution_version = ?
          AND execution_state = 'active' AND execution_phase = 'effect_dispatch_prepared'
          AND admission_outcome = 'admitted' AND execution_task_id = ? AND activation_version = ?
          AND lease_id = ? AND owner_digest = ? AND fencing_token = ? AND lease_expires_at = ?
          AND task_lease_id = ? AND task_owner_digest = ? AND task_fencing_token = ?
          AND task_lease_expires_at = ? AND lease_expires_at > ? AND task_lease_expires_at > ?
      `).run(
        safeNow,
        safeRunId,
        safeTenant,
        expectedExecution,
        taskId,
        expectedActivation,
        lease.leaseId,
        lease.ownerDigest,
        lease.fencingToken,
        expectedLeaseExpiry,
        lease.taskLeaseId,
        lease.taskOwnerDigest,
        lease.taskFencingToken,
        expectedTaskLeaseExpiry,
        safeNow,
        safeNow,
      );
      if (changed.changes !== 1) throw controlError("schedule_control_run_execution_effect_guard_fenced");
      return rowToRunExecution(readRunExecution(safeRunId, safeTenant));
    });
  }

  return { prepareRunExecutionEffectDispatch, guardRunExecutionEffectDispatch };
}
