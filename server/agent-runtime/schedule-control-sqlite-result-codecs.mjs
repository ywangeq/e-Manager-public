import { enumValue, digest, controlError, token, positiveInteger, digestCanonical, deepFreeze, canonicalTimestamp, requireExactObject } from "./schedule-control-sqlite-helpers.mjs";
import { RUN_RESULT_OUTCOMES, RUN_RECEIPT_EFFECT_STATES, INTERNAL_PROCESSING_OUTCOME_FIELDS, INTERNAL_PROCESSING_BINDING_FIELDS, INTERNAL_PROCESSING_EVIDENCE_FIELDS } from "./schedule-control-sqlite-operation-support.mjs";
import { normalizeDualRunLeaseIdentity } from "./schedule-control-sqlite-execution-support.mjs";
import { isDeepStrictEqual } from "node:util";

export function normalizeRunResultReceiptCandidate(value, { employeeId, scheduleId }) {
  const outcome = enumValue(value.outcome, RUN_RESULT_OUTCOMES, "schedule_control_run_result_outcome_invalid");
  const receiptEffectState = enumValue(
    value.receiptEffectState,
    RUN_RECEIPT_EFFECT_STATES,
    "schedule_control_run_result_effect_state_invalid",
  );
  const resultEvidenceDigest = value.resultEvidenceDigest === null
    ? null
    : digest(value.resultEvidenceDigest, "resultEvidenceDigest");
  const validOutcome = outcome === "parsed_result"
    ? resultEvidenceDigest !== null
    : outcome === "unknown"
      ? receiptEffectState === "reconcile_required" && resultEvidenceDigest === null
      : outcome === "no_result_safe"
        ? receiptEffectState === "settled" && resultEvidenceDigest === null
        : resultEvidenceDigest === null;
  if (!validOutcome) throw controlError("schedule_control_run_result_evidence_invalid");
  const lease = normalizeDualRunLeaseIdentity(value);
  const body = {
    contractVersion: "schedule-run-result-receipt.v1",
    receiptVersion: 1,
    tenantScope: token(value.tenantScope, "tenantScope"),
    runId: token(value.runId, "runId"),
    employeeId: token(employeeId, "employeeId"),
    scheduleId: token(scheduleId, "scheduleId"),
    baseIntentVersion: positiveInteger(value.expectedIntentVersion, "expectedIntentVersion"),
    baseExecutionVersion: positiveInteger(value.expectedExecutionVersion, "expectedExecutionVersion"),
    executionTaskId: token(value.executionTaskId, "executionTaskId"),
    activationSnapshotId: token(value.activationSnapshotId, "activationSnapshotId"),
    activationSnapshotDigest: digest(value.activationSnapshotDigest, "activationSnapshotDigest"),
    leaseId: lease.leaseId,
    ownerDigest: lease.ownerDigest,
    fencingToken: lease.fencingToken,
    taskLeaseId: lease.taskLeaseId,
    taskOwnerDigest: lease.taskOwnerDigest,
    taskFencingToken: lease.taskFencingToken,
    leaseBindingDigest: digestCanonical({
      contractVersion: "schedule-run-dual-lease-binding.v1",
      leaseId: lease.leaseId,
      ownerDigest: lease.ownerDigest,
      fencingToken: lease.fencingToken,
      taskLeaseId: lease.taskLeaseId,
      taskOwnerDigest: lease.taskOwnerDigest,
      taskFencingToken: lease.taskFencingToken,
    }),
    operationReceiptEvidenceDigest: digest(
      value.operationReceiptEvidenceDigest,
      "operationReceiptEvidenceDigest",
    ),
    receiptEffectState,
    outcome,
    resultEvidenceDigest,
  };
  return deepFreeze({
    ...body,
    resultReceiptDigest: digestCanonical(body),
    recordedAt: canonicalTimestamp(value.recordedAt, "recordedAt"),
  });
}

export function requireResultProcessingOutcomeResolution(value) {
  requireExactObject(
    value,
    INTERNAL_PROCESSING_OUTCOME_FIELDS,
    "schedule_control_run_result_processing_outcome_invalid",
  );
  if (value.contractVersion !== "schedule-result-processing-outcome-internal-evidence.v1" ||
    value.evidenceBoundary !== "internal_only") {
    throw controlError("schedule_control_run_result_processing_outcome_invalid");
  }
  requireExactObject(
    value.binding,
    INTERNAL_PROCESSING_BINDING_FIELDS,
    "schedule_control_run_result_processing_outcome_invalid",
  );
  requireExactObject(
    value.outcome,
    INTERNAL_PROCESSING_EVIDENCE_FIELDS,
    "schedule_control_run_result_processing_outcome_invalid",
  );
  if (value.binding.contractVersion !== "schedule-result-processing-outcome-binding.v1" ||
    value.outcome.contractVersion !== "schedule-result-processing-outcome-evidence.v1") {
    throw controlError("schedule_control_run_result_processing_outcome_invalid");
  }
  const state = enumValue(
    value.outcome.state,
    new Set(["parsed_result", "parse_failed", "unknown"]),
    "schedule_control_run_result_processing_outcome_invalid",
  );
  const resultEvidenceDigest = value.outcome.resultEvidenceDigest === null
    ? null
    : digest(value.outcome.resultEvidenceDigest, "resultEvidenceDigest");
  const safeFailureCode = value.outcome.safeFailureCode === null
    ? null
    : token(value.outcome.safeFailureCode, "safeFailureCode");
  const outcomeShapeValid = state === "parsed_result"
    ? resultEvidenceDigest !== null && safeFailureCode === null
    : resultEvidenceDigest === null && safeFailureCode !== null;
  if (!outcomeShapeValid) {
    throw controlError("schedule_control_run_result_processing_outcome_invalid");
  }
  return deepFreeze({
    contractVersion: value.contractVersion,
    evidenceBoundary: value.evidenceBoundary,
    binding: {
      contractVersion: value.binding.contractVersion,
      tenantScope: token(value.binding.tenantScope, "binding.tenantScope"),
      employeeId: token(value.binding.employeeId, "binding.employeeId"),
      scheduleId: token(value.binding.scheduleId, "binding.scheduleId"),
      runId: token(value.binding.runId, "binding.runId"),
      canonicalTaskId: token(value.binding.canonicalTaskId, "binding.canonicalTaskId"),
      triggerId: token(value.binding.triggerId, "binding.triggerId"),
      scheduledFor: canonicalTimestamp(value.binding.scheduledFor, "binding.scheduledFor"),
      activationVersion: positiveInteger(value.binding.activationVersion, "binding.activationVersion"),
      activationSnapshotId: token(value.binding.activationSnapshotId, "binding.activationSnapshotId"),
      activationSnapshotDigest: digest(value.binding.activationSnapshotDigest, "binding.activationSnapshotDigest"),
      processingAuthorityDigest: digest(value.binding.processingAuthorityDigest, "binding.processingAuthorityDigest"),
      resultContractDigest: digest(value.binding.resultContractDigest, "binding.resultContractDigest"),
      alertContractDigest: digest(value.binding.alertContractDigest, "binding.alertContractDigest"),
      retentionDefinitionDigest: digest(
        value.binding.retentionDefinitionDigest,
        "binding.retentionDefinitionDigest",
      ),
      ingestRef: token(value.binding.ingestRef, "binding.ingestRef"),
      ingestEvidenceDigest: digest(value.binding.ingestEvidenceDigest, "binding.ingestEvidenceDigest"),
      providerAttemptEvidenceDigest: digest(
        value.binding.providerAttemptEvidenceDigest,
        "binding.providerAttemptEvidenceDigest",
      ),
      runLeaseBindingDigest: digest(value.binding.runLeaseBindingDigest, "binding.runLeaseBindingDigest"),
    },
    outcome: {
      contractVersion: value.outcome.contractVersion,
      state,
      processingEvidenceDigest: digest(
        value.outcome.processingEvidenceDigest,
        "outcome.processingEvidenceDigest",
      ),
      resultEvidenceDigest,
      safeFailureCode,
      processedAt: canonicalTimestamp(value.outcome.processedAt, "outcome.processedAt"),
    },
  });
}

export function sameRunResultReceiptCandidate(stored, candidate) {
  const { recordedAt: storedRecordedAt, ...storedCanonical } = stored;
  const { recordedAt: candidateRecordedAt, ...candidateCanonical } = candidate;
  return Boolean(storedRecordedAt && candidateRecordedAt && isDeepStrictEqual(storedCanonical, candidateCanonical));
}

export function rowToRunResultReceipt(row, intent) {
  let receipt;
  try {
    receipt = normalizeRunResultReceiptCandidate({
      tenantScope: row.tenant_scope,
      runId: row.run_id,
      expectedIntentVersion: row.base_intent_version,
      expectedExecutionVersion: row.base_execution_version,
      executionTaskId: row.execution_task_id,
      activationSnapshotId: row.activation_snapshot_id,
      activationSnapshotDigest: row.activation_snapshot_digest,
      leaseId: row.lease_id,
      ownerDigest: row.owner_digest,
      fencingToken: row.fencing_token,
      taskLeaseId: row.task_lease_id,
      taskOwnerDigest: row.task_owner_digest,
      taskFencingToken: row.task_fencing_token,
      operationReceiptEvidenceDigest: row.operation_receipt_evidence_digest,
      receiptEffectState: row.receipt_effect_state,
      outcome: row.outcome,
      resultEvidenceDigest: row.result_evidence_digest,
      recordedAt: row.recorded_at,
    }, {
      employeeId: row.employee_id,
      scheduleId: row.schedule_id,
    });
  } catch {
    throw controlError("schedule_control_run_result_receipt_corrupt");
  }
  if (!intent || row.employee_id !== intent.employee_id || row.schedule_id !== intent.schedule_id ||
    row.execution_task_id !== intent.execution_task_id ||
    row.activation_snapshot_id !== intent.activation_snapshot_id ||
    row.activation_snapshot_digest !== intent.activation_snapshot_digest ||
    row.receipt_version !== 1 || row.lease_binding_digest !== receipt.leaseBindingDigest ||
    row.result_receipt_digest !== receipt.resultReceiptDigest) {
    throw controlError("schedule_control_run_result_receipt_corrupt");
  }
  return receipt;
}
