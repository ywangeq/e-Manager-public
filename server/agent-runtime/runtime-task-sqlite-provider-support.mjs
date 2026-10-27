import { executionTaskError, normalizedExecutionTaskNow } from "./runtime-task-contract-v1.mjs";
import { normalizeProviderAttemptReceipt, normalizeProviderAttemptDescriptor } from "./provider-attempt-receipt-contract-v1.mjs";
import { normalizeLeaseIdentity } from "./runtime-task-sqlite-common-support.mjs";
import { isDeepStrictEqual } from "node:util";

export const PROVIDER_ATTEMPT_BEGIN_FIELDS = new Set([
  "contractVersion", "executionScopeId", "fencingToken", "inputDigest", "leaseId", "now",
  "providerBindingDigest", "providerRequestId", "purpose", "recoveryMode", "requestDigest",
  "taskId", "tenantScope", "workerIdDigest",
]);

export const PROVIDER_ATTEMPT_COMMIT_FIELDS = new Set([
  ...PROVIDER_ATTEMPT_BEGIN_FIELDS, "ingestEvidenceDigest", "ingestRef", "safeResultCode", "status",
]);

export const PROVIDER_ATTEMPT_READ_FIELDS = new Set([
  "executionScopeId", "purpose", "taskId", "tenantScope",
]);

export function rowToProviderAttemptReceipt(row) {
  if (!row) throw executionTaskError("provider_attempt_receipt_invalid", "provider attempt receipt is missing");
  try {
    return normalizeProviderAttemptReceipt({
      contractVersion: row.contract_version,
      tenantScope: row.tenant_scope,
      taskId: row.task_id,
      executionScopeId: row.execution_scope_id,
      purpose: row.purpose,
      providerRequestId: row.provider_request_id,
      requestDigest: row.request_digest,
      providerBindingDigest: row.provider_binding_digest,
      inputDigest: row.input_digest,
      recoveryMode: row.recovery_mode,
      attemptNumber: row.attempt_number,
      status: row.status,
      fencingToken: row.fencing_token,
      ownershipDigest: row.ownership_digest,
      safeResultCode: row.safe_result_code,
      ingestRef: row.ingest_ref,
      ingestEvidenceDigest: row.ingest_evidence_digest,
      attemptEvidenceDigest: row.attempt_evidence_digest,
      receiptEvidenceDigest: row.receipt_evidence_digest,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      finishedAt: row.finished_at,
    });
  } catch {
    throw executionTaskError(
      "provider_attempt_receipt_integrity_invalid",
      "provider attempt receipt failed its canonical integrity contract",
    );
  }
}

export function normalizeProviderAttemptMutation(value, fields) {
  requireExactProviderAttemptObject(value, fields, "provider_attempt_request_invalid");
  const descriptor = normalizeProviderAttemptDescriptor({
    contractVersion: value.contractVersion,
    tenantScope: value.tenantScope,
    taskId: value.taskId,
    executionScopeId: value.executionScopeId,
    purpose: value.purpose,
    providerRequestId: value.providerRequestId,
    requestDigest: value.requestDigest,
    providerBindingDigest: value.providerBindingDigest,
    inputDigest: value.inputDigest,
    recoveryMode: value.recoveryMode,
  });
  return Object.freeze({
    descriptor,
    identity: normalizeLeaseIdentity(value),
    nowIso: normalizedExecutionTaskNow(value.now),
  });
}

export function requireExactProviderAttemptObject(value, fields, code) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw executionTaskError(code, "provider attempt request must be a plain exact object");
  }
  const keys = Object.keys(value);
  if (keys.length !== fields.size || keys.some((key) => !fields.has(key))) {
    throw executionTaskError(code, "provider attempt request contains unknown or missing fields");
  }
}

export function assertSameProviderAttemptDescriptor(row, descriptor) {
  const fields = {
    contractVersion: row.contract_version,
    tenantScope: row.tenant_scope,
    taskId: row.task_id,
    executionScopeId: row.execution_scope_id,
    purpose: row.purpose,
    providerRequestId: row.provider_request_id,
    requestDigest: row.request_digest,
    providerBindingDigest: row.provider_binding_digest,
    inputDigest: row.input_digest,
    recoveryMode: row.recovery_mode,
  };
  let stored;
  try {
    stored = normalizeProviderAttemptDescriptor(fields);
  } catch {
    throw executionTaskError(
      "provider_attempt_receipt_integrity_invalid",
      "stored provider attempt descriptor is invalid",
    );
  }
  if (!isDeepStrictEqual(stored, descriptor)) {
    throw executionTaskError(
      "provider_attempt_receipt_conflict",
      "canonical task already owns a different Provider attempt descriptor",
    );
  }
}

export function requireProviderAttemptTaskBinding(task, descriptor) {
  if (task.tenantScope !== descriptor.tenantScope || task.taskId !== descriptor.taskId ||
    task.inputDigest !== descriptor.inputDigest) {
    throw executionTaskError(
      "provider_attempt_task_binding_mismatch",
      "Provider attempt descriptor does not match the canonical task input authority",
    );
  }
}

export function descriptorFromReceiptRow(row) {
  return Object.freeze({
    toolCallId: row.tool_call_id,
    operationDigest: row.operation_digest,
    effectKind: row.effect_kind,
    adapterId: row.adapter_id,
    actionCode: row.action_code,
    targetScopeDigest: row.target_scope_digest,
    authorizationDigest: row.authorization_digest,
    recoveryMode: row.recovery_mode,
  });
}
