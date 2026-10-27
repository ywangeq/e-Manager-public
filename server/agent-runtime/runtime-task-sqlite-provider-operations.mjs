import { normalizeProviderAttemptMutation, PROVIDER_ATTEMPT_BEGIN_FIELDS, requireProviderAttemptTaskBinding, assertSameProviderAttemptDescriptor, rowToProviderAttemptReceipt, PROVIDER_ATTEMPT_COMMIT_FIELDS, requireExactProviderAttemptObject, PROVIDER_ATTEMPT_READ_FIELDS } from "./runtime-task-sqlite-provider-support.mjs";
import { providerAttemptOwnershipDigest, ownsLiveLease } from "./runtime-task-sqlite-common-support.mjs";
import { createProviderAttemptReceiptEvidence } from "./provider-attempt-receipt-contract-v1.mjs";
import { rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";
import { executionTaskError, requiredExecutionTaskToken } from "./runtime-task-contract-v1.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteProvider({ database, readByTaskId }) {

  function beginProviderAttemptWithLease(value = {}) {
    const { descriptor, identity, nowIso } = normalizeProviderAttemptMutation(
      value,
      PROVIDER_ATTEMPT_BEGIN_FIELDS,
    );
    const ownershipDigest = providerAttemptOwnershipDigest(identity);
    const evidence = createProviderAttemptReceiptEvidence({
      descriptor,
      status: "dispatch_prepared",
    });
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!task) {
        database.exec("COMMIT");
        return null;
      }
      requireProviderAttemptTaskBinding(task, descriptor);
      const existing = readProviderAttemptReceiptRow(identity.tenantScope, identity.taskId);
      if (existing) {
        assertSameProviderAttemptDescriptor(existing, descriptor);
        const receipt = rowToProviderAttemptReceipt(existing);
        database.exec("COMMIT");
        return Object.freeze({ created: false, receipt });
      }
      if (!ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      database.prepare(`
        INSERT INTO execution_provider_attempt_receipts (
          tenant_scope, task_id, execution_scope_id, purpose, provider_request_id,
          request_digest, provider_binding_digest, input_digest, recovery_mode,
          contract_version, attempt_number, status, fencing_token, ownership_digest,
          safe_result_code, ingest_ref, ingest_evidence_digest, attempt_evidence_digest,
          receipt_evidence_digest, created_at, updated_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'provider-attempt-receipt.v1', 1,
          'dispatch_prepared', ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, NULL)
      `).run(
        descriptor.tenantScope,
        descriptor.taskId,
        descriptor.executionScopeId,
        descriptor.purpose,
        descriptor.providerRequestId,
        descriptor.requestDigest,
        descriptor.providerBindingDigest,
        descriptor.inputDigest,
        descriptor.recoveryMode,
        identity.fencingToken,
        ownershipDigest,
        evidence.attemptEvidenceDigest,
        evidence.receiptEvidenceDigest,
        nowIso,
        nowIso,
      );
      const receipt = rowToProviderAttemptReceipt(
        readProviderAttemptReceiptRow(identity.tenantScope, identity.taskId),
      );
      database.exec("COMMIT");
      return Object.freeze({ created: true, receipt });
    } catch (error) {
      rollbackIfActive(database);
      if (String(error?.message || "").includes("execution_provider_attempt_receipts.tenant_scope")) {
        throw executionTaskError(
          "provider_attempt_request_conflict",
          "provider request identity is already bound to another canonical task",
        );
      }
      throw error;
    }
  }

  function commitProviderAttemptWithLease(value = {}) {
    const { descriptor, identity, nowIso } = normalizeProviderAttemptMutation(
      value,
      PROVIDER_ATTEMPT_COMMIT_FIELDS,
    );
    if (!new Set(["response_recorded", "definitive_failed", "unknown"]).has(value.status)) {
      throw executionTaskError("provider_attempt_status_invalid", "provider attempt terminal status is invalid");
    }
    const evidence = createProviderAttemptReceiptEvidence({
      descriptor,
      status: value.status,
      safeResultCode: value.safeResultCode,
      ingestRef: value.ingestRef,
      ingestEvidenceDigest: value.ingestEvidenceDigest,
    });
    const ownershipDigest = providerAttemptOwnershipDigest(identity);
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!task) {
        database.exec("COMMIT");
        return null;
      }
      requireProviderAttemptTaskBinding(task, descriptor);
      const existing = readProviderAttemptReceiptRow(identity.tenantScope, identity.taskId);
      if (!existing) {
        database.exec("COMMIT");
        return null;
      }
      assertSameProviderAttemptDescriptor(existing, descriptor);
      if (existing.status !== "dispatch_prepared") {
        const receipt = rowToProviderAttemptReceipt(existing);
        if (receipt.status !== evidence.status || receipt.safeResultCode !== evidence.safeResultCode ||
          receipt.ingestRef !== evidence.ingestRef ||
          receipt.ingestEvidenceDigest !== evidence.ingestEvidenceDigest ||
          receipt.attemptEvidenceDigest !== evidence.attemptEvidenceDigest ||
          receipt.receiptEvidenceDigest !== evidence.receiptEvidenceDigest) {
          throw executionTaskError(
            "provider_attempt_idempotency_conflict",
            "terminal provider attempt receipt conflicts with the committed evidence",
          );
        }
        database.exec("COMMIT");
        return receipt;
      }
      if (existing.ownership_digest !== ownershipDigest && !ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      const changed = database.prepare(`
        UPDATE execution_provider_attempt_receipts
        SET status = ?, fencing_token = ?, ownership_digest = ?, safe_result_code = ?,
            ingest_ref = ?, ingest_evidence_digest = ?, attempt_evidence_digest = ?,
            receipt_evidence_digest = ?, updated_at = ?, finished_at = ?
        WHERE tenant_scope = ? AND task_id = ? AND status = 'dispatch_prepared'
      `).run(
        evidence.status,
        identity.fencingToken,
        ownershipDigest,
        evidence.safeResultCode,
        evidence.ingestRef,
        evidence.ingestEvidenceDigest,
        evidence.attemptEvidenceDigest,
        evidence.receiptEvidenceDigest,
        nowIso,
        nowIso,
        identity.tenantScope,
        identity.taskId,
      );
      if (changed.changes !== 1) {
        throw executionTaskError(
          "provider_attempt_transition_conflict",
          "provider attempt terminal transition lost its atomic update",
        );
      }
      const receipt = rowToProviderAttemptReceipt(
        readProviderAttemptReceiptRow(identity.tenantScope, identity.taskId),
      );
      database.exec("COMMIT");
      return receipt;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function readProviderAttemptReceiptExact(value = {}) {
    requireExactProviderAttemptObject(
      value,
      PROVIDER_ATTEMPT_READ_FIELDS,
      "provider_attempt_read_request_invalid",
    );
    const tenantScope = requiredExecutionTaskToken(value.tenantScope, "tenantScope", 160);
    const taskId = requiredExecutionTaskToken(value.taskId, "taskId", 128);
    const executionScopeId = requiredExecutionTaskToken(value.executionScopeId, "executionScopeId", 180);
    const purpose = requiredExecutionTaskToken(value.purpose, "purpose", 180);
    const row = readProviderAttemptReceiptRow(tenantScope, taskId);
    if (!row) return null;
    if (row.execution_scope_id !== executionScopeId || row.purpose !== purpose) {
      throw executionTaskError(
        "provider_attempt_receipt_conflict",
        "provider attempt receipt is bound to a different execution scope or purpose",
      );
    }
    const receipt = rowToProviderAttemptReceipt(row);
    const task = readByTaskId(taskId, tenantScope);
    if (!task) throw executionTaskError(
      "provider_attempt_receipt_integrity_invalid",
      "provider attempt receipt lost its canonical task",
    );
    requireProviderAttemptTaskBinding(task, receipt);
    return receipt;
  }

  function readProviderAttemptReceiptRow(tenantScope, taskId) {
    return database.prepare(`
      SELECT * FROM execution_provider_attempt_receipts
      WHERE tenant_scope = ? AND task_id = ?
    `).get(tenantScope, taskId) || null;
  }

  return { beginProviderAttemptWithLease, commitProviderAttemptWithLease, readProviderAttemptReceiptExact, readProviderAttemptReceiptRow };
}
