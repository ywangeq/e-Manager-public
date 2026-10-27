import { taskEventKeyDigest } from "./sqlite-runtime-task-transaction-helpers.mjs";
import { executionTaskError, requiredExecutionTaskToken, requiredExecutionTaskDigest } from "./runtime-task-contract-v1.mjs";
import path from "node:path";

export function safeExternalReferenceValue(value) {
  const text = String(value || "").trim();
  if (!text || text.length > 200 || /[\u0000-\u001F\u007F]/.test(text)) return "";
  if (!/^[A-Za-z0-9_.:-]{6,200}$/.test(text)) return "";
  return text;
}

export function providerAttemptOwnershipDigest(identity) {
  return taskEventKeyDigest([
    "provider-attempt-owner.v1",
    identity.tenantScope,
    identity.taskId,
    identity.leaseId,
    identity.workerIdDigest,
    identity.fencingToken,
  ]);
}

export function ownsLiveLease(task, identity, nowIso) {
  return Boolean(task && task.status === "running" &&
    task.lease?.leaseId === identity.leaseId &&
    task.lease?.workerIdDigest === identity.workerIdDigest &&
    task.fencingToken === identity.fencingToken &&
    task.lease.expiresAt > nowIso);
}

export function normalizeLeaseIdentity({ tenantScope, taskId, leaseId, workerIdDigest, fencingToken }) {
  const safeFencingToken = Number(fencingToken);
  if (!Number.isSafeInteger(safeFencingToken) || safeFencingToken < 1) {
    throw executionTaskError("execution_task_fencing_token_invalid", "fencingToken must be a positive integer");
  }
  return Object.freeze({
    tenantScope: requiredExecutionTaskToken(tenantScope, "tenantScope", 160),
    taskId: requiredExecutionTaskToken(taskId, "taskId", 128),
    leaseId: requiredExecutionTaskToken(leaseId, "leaseId", 128),
    workerIdDigest: requiredExecutionTaskDigest(workerIdDigest, "workerIdDigest"),
    fencingToken: safeFencingToken,
  });
}

export function requiredDatabasePath(value) {
  const databasePath = String(value || "").trim();
  if (!databasePath) throw new TypeError("execution task databasePath is required");
  return databasePath === ":memory:" ? databasePath : path.resolve(databasePath);
}

export function boundedPositiveInteger(value, fieldName, min, max) {
  const normalized = Number(value);
  if (!Number.isSafeInteger(normalized) || normalized < min || normalized > max) {
    throw executionTaskError(
      "execution_task_integer_invalid",
      `${fieldName} must be an integer between ${min} and ${max}`,
    );
  }
  return normalized;
}

export function boundedNonNegativeInteger(value, fieldName, max) {
  const normalized = Number(value);
  if (!Number.isSafeInteger(normalized) || normalized < 0 || normalized > max) {
    throw executionTaskError(
      "execution_task_integer_invalid",
      `${fieldName} must be an integer between 0 and ${max}`,
    );
  }
  return normalized;
}

export function requiredNonNegativeInteger(value, fieldName) {
  const normalized = Number(value);
  if (!Number.isSafeInteger(normalized) || normalized < 0) {
    throw executionTaskError("artifact_cleanup_integer_invalid", `${fieldName} must be a non-negative integer`);
  }
  return normalized;
}

export function requiredPositiveInteger(value, fieldName) {
  const normalized = requiredNonNegativeInteger(value, fieldName);
  if (normalized === 0) {
    throw executionTaskError("artifact_cleanup_integer_invalid", `${fieldName} must be a positive integer`);
  }
  return normalized;
}

export function taskEventOwnershipDigest(identity) {
  return taskEventKeyDigest([
    "task-event-owner.v1",
    identity.tenantScope,
    identity.taskId,
    identity.leaseId,
    identity.workerIdDigest,
    identity.fencingToken,
  ]);
}
