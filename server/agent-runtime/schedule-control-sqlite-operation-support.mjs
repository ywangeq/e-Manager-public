import { deepFreeze, controlError, enumValue, token, digest, digestCanonical, positiveInteger } from "./schedule-control-sqlite-helpers.mjs";

export const SCHEDULE_CONTROL_REPOSITORY_CONTRACT_VERSION = "schedule-control-repository.v1";

export const SCHEDULE_RUN_TERMINAL_EVIDENCE_CONTRACT_VERSION = "schedule-run-terminal-evidence.v1";

export const ACTIVATION_STATES = new Set(["active", "paused", "registered", "retired"]);

export const TERMINAL_TASK_STATUSES = new Set(["blocked", "canceled", "completed", "failed", "lost", "rejected", "timed_out"]);

export const OBSERVABLE_TASK_STATUSES = new Set([...TERMINAL_TASK_STATUSES, "queued", "running", "waiting"]);

export const INCOMPLETE_INTENT_STATES = new Set(["prepared", "reconcile_required", "submitted"]);

export const RUN_EXECUTION_STATES = new Set([
  "active",
  "cancel_requested",
  "reconcile_blocked",
  "released",
  "skipped_admission",
]);

export const CANCEL_RECONCILE_STATES = new Set(["pending", "reconcile_required", "settled"]);

export const CANCEL_EFFECT_STATES = new Set(["safe_terminal", "reconcile_required"]);

export const CANCEL_CANONICAL_TASK_STATUSES = new Set([...OBSERVABLE_TASK_STATUSES, "pre_canceled"]);

export const RUN_EXECUTION_PHASES = new Set(["pre_effect", "effect_dispatch_prepared"]);

export const RUN_RESULT_RECEIPT_REQUIREMENTS = new Set(["required", "legacy_unknown", "legacy_not_required"]);

export const RUN_RECEIPT_EFFECT_STATES = new Set(["settled", "reconcile_required"]);

export const RUN_RESULT_OUTCOMES = new Set(["parsed_result", "parse_failed", "no_result_safe", "unknown"]);

export const RUN_RESULT_RECEIPT_FIELDS = new Set([
  "activationSnapshotDigest", "activationSnapshotId", "executionTaskId", "expectedExecutionVersion",
  "expectedIntentVersion", "fencingToken", "leaseId", "operationReceiptEvidenceDigest", "outcome",
  "ownerDigest", "receiptEffectState", "recordedAt", "resultEvidenceDigest", "runId", "taskFencingToken",
  "taskLeaseId", "taskOwnerDigest", "tenantScope",
]);

export const RUN_RESULT_RECEIPT_ADOPTION_FIELDS = new Set([
  "expectedExecutionVersion", "expectedIntentVersion", "runId", "tenantScope",
]);

export const INTERNAL_PROCESSING_OUTCOME_FIELDS = new Set([
  "binding", "contractVersion", "evidenceBoundary", "outcome",
]);

export const INTERNAL_PROCESSING_BINDING_FIELDS = new Set([
  "activationSnapshotDigest", "activationSnapshotId", "activationVersion", "alertContractDigest",
  "canonicalTaskId", "contractVersion", "employeeId", "ingestEvidenceDigest", "ingestRef",
  "processingAuthorityDigest", "providerAttemptEvidenceDigest", "resultContractDigest",
  "retentionDefinitionDigest", "runId", "runLeaseBindingDigest", "scheduleId", "scheduledFor",
  "tenantScope", "triggerId",
]);

export const INTERNAL_PROCESSING_EVIDENCE_FIELDS = new Set([
  "contractVersion", "processedAt", "processingEvidenceDigest", "resultEvidenceDigest",
  "safeFailureCode", "state",
]);

export function rowToScannerLease(row) {
  return deepFreeze({
    tenantScope: row.tenant_scope,
    employeeId: row.employee_id,
    scheduleId: row.schedule_id,
    leaseId: row.scanner_lease_id,
    ownerDigest: row.scanner_owner_digest,
    fencingToken: row.scanner_fencing_token,
    leaseExpiresAt: row.scanner_lease_expires_at,
    cursorAfter: row.cursor_after,
    activationVersion: row.activation_version,
  });
}

export function projectScheduleRunTerminalEvidence({ receipt, canonicalTaskStatus } = {}) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
    throw controlError("schedule_control_run_terminal_evidence_invalid");
  }
  const outcome = enumValue(receipt.outcome, RUN_RESULT_OUTCOMES, "schedule_control_run_terminal_evidence_invalid");
  const effectState = enumValue(
    receipt.receiptEffectState,
    RUN_RECEIPT_EFFECT_STATES,
    "schedule_control_run_terminal_evidence_invalid",
  );
  const taskStatus = enumValue(
    canonicalTaskStatus,
    TERMINAL_TASK_STATUSES,
    "schedule_control_task_status_invalid",
  );
  const allowedStatus = (outcome === "parsed_result" && effectState === "settled" && taskStatus === "completed") ||
    (outcome === "parsed_result" && effectState === "reconcile_required" && taskStatus === "blocked") ||
    (outcome === "parse_failed" && effectState === "settled" && taskStatus === "failed") ||
    (outcome === "parse_failed" && effectState === "reconcile_required" && taskStatus === "blocked") ||
    (outcome === "no_result_safe" && effectState === "settled" && taskStatus === "blocked") ||
    (outcome === "unknown" && effectState === "reconcile_required" &&
      (taskStatus === "blocked" || taskStatus === "timed_out"));
  if (!allowedStatus) throw controlError("schedule_control_run_result_terminal_status_conflict");
  const body = {
    contractVersion: SCHEDULE_RUN_TERMINAL_EVIDENCE_CONTRACT_VERSION,
    tenantScope: token(receipt.tenantScope, "receipt.tenantScope"),
    runId: token(receipt.runId, "receipt.runId"),
    executionTaskId: token(receipt.executionTaskId, "receipt.executionTaskId"),
    activationSnapshotId: token(receipt.activationSnapshotId, "receipt.activationSnapshotId"),
    activationSnapshotDigest: digest(receipt.activationSnapshotDigest, "receipt.activationSnapshotDigest"),
    resultReceiptDigest: digest(receipt.resultReceiptDigest, "receipt.resultReceiptDigest"),
    outcome,
    receiptEffectState: effectState,
    resultEvidenceDigest: receipt.resultEvidenceDigest === null
      ? null
      : digest(receipt.resultEvidenceDigest, "receipt.resultEvidenceDigest"),
    operationReceiptEvidenceDigest: digest(
      receipt.operationReceiptEvidenceDigest,
      "receipt.operationReceiptEvidenceDigest",
    ),
    canonicalTaskStatus: taskStatus,
  };
  return deepFreeze({ ...body, terminalEvidenceDigest: digestCanonical(body) });
}

export function requireCurrentScannerLease(control, lease, now) {
  if (control.activation_state !== "active" || control.emergency_stop_active === 1 ||
    control.scanner_lease_id !== lease.leaseId || control.scanner_owner_digest !== lease.ownerDigest ||
    control.scanner_fencing_token !== lease.fencingToken || !control.scanner_lease_expires_at ||
    control.scanner_lease_expires_at <= now) {
    throw controlError("schedule_control_scanner_fenced");
  }
}

export function normalizeIdentity({ tenantScope, employeeId, scheduleId }) {
  return {
    tenantScope: token(tenantScope, "tenantScope"),
    employeeId: token(employeeId, "employeeId"),
    scheduleId: token(scheduleId, "scheduleId"),
  };
}

export function normalizeLeaseIdentity({ leaseId, ownerDigest, fencingToken }) {
  return {
    leaseId: token(leaseId, "leaseId"),
    ownerDigest: digest(ownerDigest, "ownerDigest"),
    fencingToken: positiveInteger(fencingToken, "fencingToken"),
  };
}

export function controlBindingMatches(control, binding) {
  return control.registration_version === binding.registrationVersion &&
    control.schedule_version === binding.scheduleVersion &&
    control.schedule_policy_digest === binding.schedulePolicyDigest &&
    control.execution_contract_digest === binding.executionContractDigest &&
    control.max_concurrent_runs === binding.maxConcurrentRuns &&
    control.overlap_window_minutes === binding.overlapWindowMinutes;
}
