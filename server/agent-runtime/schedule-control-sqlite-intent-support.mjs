import { deepFreeze } from "./schedule-control-sqlite-helpers.mjs";
import { scheduleTriggerSlotDigest } from "./schedule-trigger-service.mjs";

export function rowToIntent(row) {
  return deepFreeze({
    ...(row.manual_request_digest != null ? { manualRequestDigest: row.manual_request_digest } : {}),
    runId: row.run_id,
    intentVersion: row.intent_version,
    tenantScope: row.tenant_scope,
    employeeId: row.employee_id,
    scheduleId: row.schedule_id,
    activationVersion: row.activation_version,
    activationSnapshotId: row.activation_snapshot_id,
    activationSnapshotDigest: row.activation_snapshot_digest,
    scheduleVersion: row.schedule_version,
    schedulePolicyDigest: row.schedule_policy_digest,
    executionContractDigest: row.execution_contract_digest,
    scheduledFor: row.scheduled_for,
    expectedTriggerId: row.expected_trigger_id,
    expectedExecutionTaskId: row.expected_execution_task_id,
    executionTaskId: row.execution_task_id,
    intentState: row.intent_state,
    overlapOutcome: row.overlap_outcome,
    scannerFencingToken: row.scanner_fencing_token,
    observedTaskStatus: row.observed_task_status,
    lastErrorCode: row.last_error_code,
    preparedAt: row.prepared_at,
    submittedAt: row.submitted_at,
    reconciledAt: row.reconciled_at,
    terminalAt: row.terminal_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export function deterministicIntentIds(identity, scheduledFor, manualRequestDigest) {
  const slotDigest = scheduleTriggerSlotDigest({ ...identity, scheduledFor, manualRequestDigest });
  return {
    runId: `schedule_run_${slotDigest}`,
    triggerId: `schedule_trigger_${slotDigest}`,
    executionTaskId: `task_${slotDigest}`,
  };
}
