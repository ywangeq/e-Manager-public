import { normalizeLeaseIdentity, ownsLiveLease } from "./runtime-task-sqlite-common-support.mjs";
import { normalizeOperationReceiptDescriptor, operationReceiptOwnershipDigest, operationReceiptPayloadDigest, descriptorAad, assertSameOperationReceipt, rowToOperationReceipt, operationReceiptExternalReference } from "./runtime-task-sqlite-receipt-support.mjs";
import { normalizedExecutionTaskNow, requiredExecutionTaskToken, requiredExecutionTaskDigest, executionTaskError } from "./runtime-task-contract-v1.mjs";
import { rollbackIfActive, taskEventKeyDigest } from "./sqlite-runtime-task-transaction-helpers.mjs";
import { normalizeOperationEffectOutcome } from "./operation-receipt-contract-v1.mjs";
import { descriptorFromReceiptRow } from "./runtime-task-sqlite-provider-support.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteReceipts({ receiptCipher, database, readByTaskId }) {

  function prepareOperationReceiptWithLease(value = {}) {
    const identity = normalizeLeaseIdentity(value);
    const descriptor = normalizeOperationReceiptDescriptor(value);
    const nowIso = normalizedExecutionTaskNow(value.now || new Date());
    const ownerDigest = operationReceiptOwnershipDigest(identity);
    const preparedPayload = null;
    const payloadDigest = operationReceiptPayloadDigest(preparedPayload);
    const ciphertext = receiptCipher.encrypt(preparedPayload, descriptorAad(identity, descriptor, {
      status: "prepared",
      safeResultCode: null,
      payloadDigest,
      ownershipDigest: ownerDigest,
      createdAt: nowIso,
      updatedAt: nowIso,
      finishedAt: null,
    }));
    database.exec("BEGIN IMMEDIATE");
    try {
      const existing = readOperationReceiptRow(identity.tenantScope, identity.taskId, descriptor.toolCallId);
      if (existing) {
        assertSameOperationReceipt(existing, descriptor);
        database.exec("COMMIT");
        return Object.freeze({ created: false, receipt: rowToOperationReceipt(existing, receiptCipher) });
      }
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      database.prepare(`
        INSERT INTO execution_operation_receipts (
          tenant_scope, task_id, tool_call_id, operation_digest, contract_version,
          effect_kind, adapter_id, action_code, target_scope_digest, authorization_digest,
          recovery_mode, status, fencing_token, ownership_digest, safe_result_code,
          payload_digest, receipt_ciphertext, created_at, updated_at, finished_at
        ) VALUES (?, ?, ?, ?, 'operation-receipt.v1', ?, ?, ?, ?, ?, ?, 'prepared', ?, ?, NULL, ?, ?, ?, ?, NULL)
      `).run(
        identity.tenantScope,
        identity.taskId,
        descriptor.toolCallId,
        descriptor.operationDigest,
        descriptor.effectKind,
        descriptor.adapterId,
        descriptor.actionCode,
        descriptor.targetScopeDigest,
        descriptor.authorizationDigest,
        descriptor.recoveryMode,
        identity.fencingToken,
        ownerDigest,
        payloadDigest,
        ciphertext,
        nowIso,
        nowIso,
      );
      const receipt = rowToOperationReceipt(
        readOperationReceiptRow(identity.tenantScope, identity.taskId, descriptor.toolCallId),
        receiptCipher,
      );
      database.exec("COMMIT");
      return Object.freeze({ created: true, receipt });
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function readOperationReceiptExact({ tenantScope, taskId, toolCallId, operationDigest } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    const safeToolCallId = requiredExecutionTaskToken(toolCallId, "toolCallId", 180);
    const safeOperationDigest = requiredExecutionTaskDigest(operationDigest, "operationDigest");
    const row = readOperationReceiptRow(safeTenantScope, safeTaskId, safeToolCallId);
    if (!row) return null;
    if (row.operation_digest !== safeOperationDigest) {
      throw executionTaskError("operation_receipt_conflict", "toolCallId is already bound to a different operation digest");
    }
    return rowToOperationReceipt(row, receiptCipher);
  }

  function commitOperationReceiptWithLease(value = {}) {
    const identity = normalizeLeaseIdentity(value);
    const toolCallId = requiredExecutionTaskToken(value.toolCallId, "toolCallId", 180);
    const operationDigest = requiredExecutionTaskDigest(value.operationDigest, "operationDigest");
    const outcome = normalizeOperationEffectOutcome({
      status: value.status,
      safeResultCode: value.safeResultCode,
      receiptPayload: value.receiptPayload,
    });
    const status = outcome.status;
    const safeResultCode = outcome.safeResultCode;
    const nowIso = normalizedExecutionTaskNow(value.now || new Date());
    const payload = outcome.receiptPayload;
    const payloadDigest = operationReceiptPayloadDigest(payload);
    database.exec("BEGIN IMMEDIATE");
    try {
      const existing = readOperationReceiptRow(identity.tenantScope, identity.taskId, toolCallId);
      if (!existing) {
        database.exec("COMMIT");
        return null;
      }
      if (existing.operation_digest !== operationDigest) {
        throw executionTaskError("operation_receipt_conflict", "toolCallId is already bound to a different operation digest");
      }
      const ownerDigest = operationReceiptOwnershipDigest(identity);
      if (existing.status !== "prepared") {
        if (existing.status !== status || existing.safe_result_code !== safeResultCode || existing.payload_digest !== payloadDigest) {
          throw executionTaskError("operation_receipt_idempotency_conflict", "terminal operation receipt conflicts with the committed result");
        }
        const receipt = rowToOperationReceipt(existing, receiptCipher);
        database.exec("COMMIT");
        return receipt;
      }
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      const ownsPrepared = existing.ownership_digest === ownerDigest;
      const ownsCurrentTask = ownsLiveLease(task, identity, nowIso);
      if (!ownsPrepared && !ownsCurrentTask) {
        database.exec("COMMIT");
        return null;
      }
      const descriptor = descriptorFromReceiptRow(existing);
      const ciphertext = receiptCipher.encrypt(payload, descriptorAad(identity, descriptor, {
        status,
        safeResultCode,
        payloadDigest,
        ownershipDigest: ownerDigest,
        createdAt: existing.created_at,
        updatedAt: nowIso,
        finishedAt: nowIso,
      }));
      const changed = database.prepare(`
        UPDATE execution_operation_receipts
        SET status = ?, fencing_token = ?, ownership_digest = ?, safe_result_code = ?,
            payload_digest = ?, receipt_ciphertext = ?, updated_at = ?, finished_at = ?
        WHERE tenant_scope = ? AND task_id = ? AND tool_call_id = ?
          AND operation_digest = ? AND status = 'prepared'
      `).run(
        status,
        identity.fencingToken,
        ownerDigest,
        safeResultCode,
        payloadDigest,
        ciphertext,
        nowIso,
        nowIso,
        identity.tenantScope,
        identity.taskId,
        toolCallId,
        operationDigest,
      );
      if (changed.changes !== 1) {
        throw executionTaskError("operation_receipt_transition_conflict", "operation receipt terminal transition lost its atomic update");
      }
      const receipt = rowToOperationReceipt(
        readOperationReceiptRow(identity.tenantScope, identity.taskId, toolCallId),
        receiptCipher,
      );
      database.exec("COMMIT");
      return receipt;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function markPreparedOperationUnknownWithLease(value = {}) {
    const identity = normalizeLeaseIdentity(value);
    const toolCallId = requiredExecutionTaskToken(value.toolCallId, "toolCallId", 180);
    const operationDigest = requiredExecutionTaskDigest(value.operationDigest, "operationDigest");
    const suppliedPayload = normalizeOperationEffectOutcome({
      status: "unknown",
      safeResultCode: value.safeResultCode || "external_effect_unknown",
      receiptPayload: value.receiptPayload ?? null,
    }).receiptPayload;
    const retainedPayload = suppliedPayload === null ? {} : typeof suppliedPayload === "object" && !Array.isArray(suppliedPayload)
      ? suppliedPayload : { outcomePayload: suppliedPayload };
    const unknownOutcome = normalizeOperationEffectOutcome({
      status: "unknown",
      safeResultCode: value.safeResultCode || "external_effect_unknown",
      receiptPayload: { ...retainedPayload, recovery: "manual_review_required" },
    });
    const safeResultCode = unknownOutcome.safeResultCode;
    const nowIso = normalizedExecutionTaskNow(value.now || new Date());
    database.exec("BEGIN IMMEDIATE");
    try {
      const existing = readOperationReceiptRow(identity.tenantScope, identity.taskId, toolCallId);
      if (!existing) {
        database.exec("COMMIT");
        return null;
      }
      if (existing.operation_digest !== operationDigest) {
        throw executionTaskError("operation_receipt_conflict", "toolCallId is already bound to a different operation digest");
      }
      if (existing.status !== "prepared") {
        const receipt = rowToOperationReceipt(existing, receiptCipher);
        database.exec("COMMIT");
        return receipt;
      }
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      const ownerDigest = operationReceiptOwnershipDigest(identity);
      if (existing.ownership_digest !== ownerDigest && !ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      const descriptor = descriptorFromReceiptRow(existing);
      const payload = unknownOutcome.receiptPayload;
      const payloadDigest = operationReceiptPayloadDigest(payload);
      const ciphertext = receiptCipher.encrypt(payload, descriptorAad(identity, descriptor, {
        status: "unknown",
        safeResultCode,
        payloadDigest,
        ownershipDigest: ownerDigest,
        createdAt: existing.created_at,
        updatedAt: nowIso,
        finishedAt: nowIso,
      }));
      const changed = database.prepare(`
        UPDATE execution_operation_receipts
        SET status = 'unknown', fencing_token = ?, ownership_digest = ?, safe_result_code = ?,
            payload_digest = ?, receipt_ciphertext = ?, updated_at = ?, finished_at = ?
        WHERE tenant_scope = ? AND task_id = ? AND tool_call_id = ?
          AND operation_digest = ? AND status = 'prepared'
      `).run(
        identity.fencingToken,
        ownerDigest,
        safeResultCode,
        payloadDigest,
        ciphertext,
        nowIso,
        nowIso,
        identity.tenantScope,
        identity.taskId,
        toolCallId,
        operationDigest,
      );
      if (changed.changes !== 1) {
        throw executionTaskError("operation_receipt_transition_conflict", "prepared receipt recovery lost its atomic update");
      }
      const receipt = rowToOperationReceipt(
        readOperationReceiptRow(identity.tenantScope, identity.taskId, toolCallId),
        receiptCipher,
      );
      database.exec("COMMIT");
      return receipt;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function readOperationReceiptRow(tenantScope, taskId, toolCallId) {
    return database.prepare(`
      SELECT * FROM execution_operation_receipts
      WHERE tenant_scope = ? AND task_id = ? AND tool_call_id = ?
    `).get(tenantScope, taskId, toolCallId) || null;
  }

  function summarizeOperationReceipts({ tenantScope, taskId } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    if (!readByTaskId(safeTaskId, safeTenantScope)) return null;
    const counts = database.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'prepared' THEN 1 ELSE 0 END) AS prepared,
        SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
        SUM(CASE WHEN status = 'definitive_failed' THEN 1 ELSE 0 END) AS definitive_failed,
        SUM(CASE WHEN status = 'unknown' THEN 1 ELSE 0 END) AS unknown_count
      FROM execution_operation_receipts
      WHERE tenant_scope = ? AND task_id = ?
    `).get(safeTenantScope, safeTaskId);
    const summary = {
      total: Number(counts?.total || 0),
      prepared: Number(counts?.prepared || 0),
      succeeded: Number(counts?.succeeded || 0),
      definitiveFailed: Number(counts?.definitive_failed || 0),
      unknown: Number(counts?.unknown_count || 0),
    };
    const effectState = summary.prepared > 0 || summary.unknown > 0
      ? "reconcile_required"
      : "settled";
    const evidenceDigest = taskEventKeyDigest([
      "execution-operation-receipt-summary.v1",
      safeTenantScope,
      safeTaskId,
      summary.total,
      summary.prepared,
      summary.succeeded,
      summary.definitiveFailed,
      summary.unknown,
      effectState,
    ]);
    return Object.freeze({ ...summary, effectState, evidenceDigest });
  }

  function listOperationReceiptExternalReferences({ tenantScope, taskId } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    if (!readByTaskId(safeTaskId, safeTenantScope)) return Object.freeze([]);
    const rows = database.prepare(`
      SELECT * FROM execution_operation_receipts
      WHERE tenant_scope = ? AND task_id = ? AND status = 'succeeded'
      ORDER BY created_at ASC, tool_call_id ASC
    `).all(safeTenantScope, safeTaskId);
    return Object.freeze(rows
      .map((row) => operationReceiptExternalReference(rowToOperationReceipt(row, receiptCipher)))
      .filter(Boolean));
  }

  return { prepareOperationReceiptWithLease, readOperationReceiptExact, commitOperationReceiptWithLease, markPreparedOperationUnknownWithLease, readOperationReceiptRow, summarizeOperationReceipts, listOperationReceiptExternalReferences };
}
