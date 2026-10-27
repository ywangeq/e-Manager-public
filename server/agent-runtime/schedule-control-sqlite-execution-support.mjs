import { RUN_EXECUTION_STATES, RUN_RESULT_RECEIPT_REQUIREMENTS } from "./schedule-control-sqlite-operation-support.mjs";
import { controlError, enumValue, digest, deepFreeze, token, positiveInteger } from "./schedule-control-sqlite-helpers.mjs";

export function rowToRunExecution(row) {
  if (!row || !RUN_EXECUTION_STATES.has(row.execution_state)) {
    throw controlError("schedule_control_run_execution_invalid");
  }
  const resultReceiptRequirement = enumValue(
    row.result_receipt_requirement,
    RUN_RESULT_RECEIPT_REQUIREMENTS,
    "schedule_control_run_result_receipt_requirement_invalid",
  );
  let resultReceiptDigest = null;
  let canonicalTerminalEvidenceDigest = null;
  try {
    resultReceiptDigest = row.result_receipt_digest === null
      ? null
      : digest(row.result_receipt_digest, "resultReceiptDigest");
    canonicalTerminalEvidenceDigest = row.canonical_terminal_evidence_digest === null
      ? null
      : digest(row.canonical_terminal_evidence_digest, "canonicalTerminalEvidenceDigest");
  } catch {
    throw controlError("schedule_control_run_execution_invalid");
  }
  if (resultReceiptDigest !== null && canonicalTerminalEvidenceDigest === null) {
    throw controlError("schedule_control_run_execution_invalid");
  }
  return deepFreeze({
    runId: row.run_id,
    executionVersion: row.execution_version,
    tenantScope: row.tenant_scope,
    employeeId: row.employee_id,
    scheduleId: row.schedule_id,
    executionTaskId: row.execution_task_id,
    activationVersion: row.activation_version,
    windowStart: row.window_start,
    windowEnd: row.window_end,
    executionState: row.execution_state,
    executionPhase: row.execution_phase,
    admissionOutcome: row.admission_outcome,
    leaseId: row.lease_id,
    ownerDigest: row.owner_digest,
    fencingToken: row.fencing_token,
    leaseExpiresAt: row.lease_expires_at,
    taskLeaseId: row.task_lease_id,
    taskOwnerDigest: row.task_owner_digest,
    taskFencingToken: row.task_fencing_token,
    taskLeaseExpiresAt: row.task_lease_expires_at,
    observedTaskStatus: row.observed_task_status,
    lastErrorCode: row.last_error_code,
    canonicalTaskRevision: row.canonical_task_revision,
    canonicalTaskStatus: row.canonical_task_status,
    effectState: row.effect_state,
    effectEvidenceDigest: row.effect_evidence_digest,
    resultReceiptRequirement,
    resultReceiptDigest,
    canonicalTerminalEvidenceDigest,
    claimedAt: row.claimed_at,
    reconcileBlockedAt: row.reconcile_blocked_at,
    releasedAt: row.released_at,
    finalizedAt: row.finalized_at,
    updatedAt: row.updated_at,
  });
}

export function normalizeRunLeaseIdentity({ leaseId, ownerDigest, fencingToken, taskFencingToken }) {
  return {
    leaseId: token(leaseId, "leaseId"),
    ownerDigest: digest(ownerDigest, "ownerDigest"),
    fencingToken: positiveInteger(fencingToken, "fencingToken"),
    taskFencingToken: positiveInteger(taskFencingToken, "taskFencingToken"),
  };
}

export function normalizeDualRunLeaseIdentity({
  leaseId,
  ownerDigest,
  fencingToken,
  taskLeaseId,
  taskOwnerDigest,
  taskFencingToken,
}) {
  return {
    ...normalizeRunLeaseIdentity({ leaseId, ownerDigest, fencingToken, taskFencingToken }),
    taskLeaseId: token(taskLeaseId, "taskLeaseId"),
    taskOwnerDigest: digest(taskOwnerDigest, "taskOwnerDigest"),
  };
}
