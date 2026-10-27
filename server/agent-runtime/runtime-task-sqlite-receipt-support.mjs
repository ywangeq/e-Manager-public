import { descriptorFromReceiptRow } from "./runtime-task-sqlite-provider-support.mjs";
import { executionTaskError } from "./runtime-task-contract-v1.mjs";
import { safeExternalReferenceValue } from "./runtime-task-sqlite-common-support.mjs";
import { normalizeOperationReceiptRequest } from "./operation-receipt-contract-v1.mjs";
import crypto from "node:crypto";
import { taskEventKeyDigest } from "./sqlite-runtime-task-transaction-helpers.mjs";

export function rowToOperationReceipt(row, receiptCipher) {
  const descriptor = descriptorFromReceiptRow(row);
  const identity = {
    tenantScope: row.tenant_scope,
    taskId: row.task_id,
    fencingToken: row.fencing_token,
  };
  const payload = receiptCipher.decrypt(row.receipt_ciphertext, descriptorAad(identity, descriptor, {
    status: row.status,
    safeResultCode: row.safe_result_code,
    payloadDigest: row.payload_digest,
    ownershipDigest: row.ownership_digest,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  }));
  if (operationReceiptPayloadDigest(payload) !== row.payload_digest) {
    throw executionTaskError("operation_receipt_integrity_invalid", "operation receipt payload digest did not match its encrypted content");
  }
  return Object.freeze({
    contractVersion: row.contract_version,
    tenantScope: row.tenant_scope,
    taskId: row.task_id,
    toolCallId: row.tool_call_id,
    operationDigest: row.operation_digest,
    effectKind: row.effect_kind,
    adapterId: row.adapter_id,
    actionCode: row.action_code,
    targetScopeDigest: row.target_scope_digest,
    authorizationDigest: row.authorization_digest,
    recoveryMode: row.recovery_mode,
    status: row.status,
    fencingToken: row.fencing_token,
    safeResultCode: row.safe_result_code,
    payload,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  });
}

export function operationReceiptExternalReference(receipt = {}) {
  if (receipt.status !== "succeeded" || receipt.safeResultCode !== "external_write_succeeded") return null;
  if (receipt.adapterId !== "feishu-approval-openapi" || receipt.actionCode !== "approval.instances.create") return null;
  const instanceCode = safeExternalReferenceValue(
    receipt.payload?.toolResult?.data?.instance_code ||
    receipt.payload?.toolResult?.data?.instanceCode ||
    receipt.payload?.data?.instance_code ||
    receipt.payload?.instance_code,
  );
  if (!instanceCode) return null;
  return Object.freeze({
    contractVersion: "runtime-task-external-reference.v1",
    type: "feishu_approval_instance",
    label: "飞书审批实例",
    sourceField: "toolResult.data.instance_code",
    value: instanceCode,
    targetSystem: "feishu_approval",
    actionCode: receipt.actionCode,
    createdAt: receipt.createdAt,
    finishedAt: receipt.finishedAt || "",
  });
}

export function normalizeOperationReceiptDescriptor(value = {}) {
  const normalized = normalizeOperationReceiptRequest({
    contractVersion: "operation-receipt.v1",
    tenantScope: value.tenantScope,
    taskId: value.taskId,
    toolCallId: value.toolCallId,
    operationDigest: value.operationDigest,
    effectKind: value.effectKind,
    adapterId: value.adapterId,
    actionCode: value.actionCode,
    targetScopeDigest: value.targetScopeDigest,
    authorizationDigest: value.authorizationDigest,
    recoveryMode: value.recoveryMode,
  });
  return Object.freeze({
    toolCallId: normalized.toolCallId,
    operationDigest: normalized.operationDigest,
    effectKind: normalized.effectKind,
    adapterId: normalized.adapterId,
    actionCode: normalized.actionCode,
    targetScopeDigest: normalized.targetScopeDigest,
    authorizationDigest: normalized.authorizationDigest,
    recoveryMode: normalized.recoveryMode,
  });
}

export function assertSameOperationReceipt(row, descriptor) {
  const existing = descriptorFromReceiptRow(row);
  if (Object.keys(existing).some((key) => existing[key] !== descriptor[key])) {
    throw executionTaskError("operation_receipt_conflict", "toolCallId is already bound to different immutable operation receipt fields");
  }
}

export function operationReceiptPayloadDigest(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function operationReceiptOwnershipDigest(identity) {
  return taskEventKeyDigest([
    "operation-receipt-owner.v1",
    identity.tenantScope,
    identity.taskId,
    identity.leaseId,
    identity.workerIdDigest,
    identity.fencingToken,
  ]);
}

export function descriptorAad(identity, descriptor, receiptState = {}) {
  return [
    "operation-receipt.v1",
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
    receiptState.status,
    receiptState.safeResultCode || "",
    receiptState.payloadDigest,
    receiptState.ownershipDigest,
    receiptState.createdAt,
    receiptState.updatedAt,
    receiptState.finishedAt || "",
  ].join("\0");
}

export function createReceiptCipher(value) {
  if (value === null || value === undefined) {
    return Object.freeze({
      decrypt: () => { throw executionTaskError("operation_receipt_encryption_unavailable", "operation receipt encryption key is unavailable"); },
      encrypt: () => { throw executionTaskError("operation_receipt_encryption_unavailable", "operation receipt encryption key is unavailable"); },
    });
  }
  const key = Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(value);
  if (key.length !== 32) throw new TypeError("receiptEncryptionKey must contain exactly 32 bytes");
  return Object.freeze({
    encrypt(payload, aad) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(aad, "utf8"));
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
      return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64")).join(".");
    },
    decrypt(envelope, aad) {
      try {
        const [iv, tag, ciphertext] = String(envelope || "").split(".").map((part) => Buffer.from(part, "base64"));
        if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length) throw new Error("invalid envelope");
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAAD(Buffer.from(aad, "utf8"));
        decipher.setAuthTag(tag);
        return JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8"));
      } catch {
        throw executionTaskError("operation_receipt_decryption_failed", "operation receipt could not be decrypted or authenticated");
      }
    },
  });
}
