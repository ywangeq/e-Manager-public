import { deepFreeze, controlError } from "./schedule-control-sqlite-helpers.mjs";
import { TERMINAL_TASK_STATUSES } from "./schedule-control-sqlite-operation-support.mjs";

export function rowToCancelOutbox(row) {
  return deepFreeze({
    cancelId: row.cancel_id,
    outboxVersion: row.outbox_version,
    tenantScope: row.tenant_scope,
    employeeId: row.employee_id,
    scheduleId: row.schedule_id,
    runId: row.run_id,
    executionTaskId: row.execution_task_id,
    emergencyStopVersion: row.emergency_stop_version,
    activationVersion: row.activation_version,
    expectedTriggerId: row.expected_trigger_id,
    reasonCode: row.reason_code,
    state: row.outbox_state,
    dispatchState: row.outbox_state,
    reconcileState: row.reconcile_state,
    canonicalTaskRevision: row.canonical_task_revision,
    canonicalTaskStatus: row.canonical_task_status,
    effectState: row.effect_state,
    effectEvidenceDigest: row.effect_evidence_digest,
    createdAt: row.created_at,
    dispatchedAt: row.dispatched_at,
    reconciledAt: row.reconciled_at,
    updatedAt: row.updated_at,
  });
}

export function requireCancelCanonicalEvidence({ effectState, taskRevision, taskStatus }) {
  if (taskStatus === "pre_canceled") {
    if (taskRevision !== 0 || effectState !== "safe_terminal") {
      throw controlError("schedule_control_cancel_terminal_evidence_invalid");
    }
    return;
  }
  if (taskRevision < 1) throw controlError("schedule_control_cancel_terminal_evidence_invalid");
}

export function isCancellationTerminalStatus(value) {
  return value === "pre_canceled" || TERMINAL_TASK_STATUSES.has(value);
}
