import { normalizeLeaseIdentity } from "./runtime-task-sqlite-common-support.mjs";
import { normalizedExecutionTaskNow, requiredExecutionTaskToken, requiredExecutionTaskDigest, executionTaskError } from "./runtime-task-contract-v1.mjs";
import { createDesktopSandboxDispatchAttempt, normalizeDesktopSandboxDispatchAttempt } from "./desktop-sandbox-dispatch-attempt-v1.mjs";

export const DESKTOP_SANDBOX_DISPATCH_ATTEMPT_CREATE_FIELDS = new Set([
  "attemptId", "deviceSessionDigest", "expiresAt", "fencingToken", "leaseId", "now", "operationDigest",
  "profileDigest", "taskId", "taskInputDigest", "tenantScope", "workerIdDigest", "workspaceInputDigest",
]);

export const DESKTOP_SANDBOX_DISPATCH_ATTEMPT_TRANSITION_FIELDS = new Set([
  "attemptId", "deviceSessionDigest", "fencingToken", "leaseId", "nextStatus", "now", "taskId",
  "tenantScope", "workerIdDigest",
]);

export const DESKTOP_SANDBOX_DISPATCH_ATTEMPT_READ_FIELDS = new Set([
  "attemptId", "taskId", "tenantScope",
]);

export const DESKTOP_SANDBOX_DISPATCH_ATTEMPT_DEVICE_READ_FIELDS = new Set([
  "attemptId", "deviceSessionDigest", "now", "tenantScope",
]);

export function normalizeDesktopSandboxDispatchAttemptCreate(value) {
  requireExactDesktopSandboxDispatchAttemptObject(
    value,
    DESKTOP_SANDBOX_DISPATCH_ATTEMPT_CREATE_FIELDS,
    "desktop_sandbox_dispatch_attempt_request_invalid",
  );
  const identity = normalizeLeaseIdentity(value);
  const nowIso = normalizedExecutionTaskNow(value.now);
  return Object.freeze({
    attempt: createDesktopSandboxDispatchAttempt({
      attemptId: value.attemptId,
      deviceSessionDigest: value.deviceSessionDigest,
      expiresAt: value.expiresAt,
      taskInputDigest: value.taskInputDigest,
      workspaceInputDigest: value.workspaceInputDigest,
      now: nowIso,
      operationDigest: value.operationDigest,
      profileDigest: value.profileDigest,
      taskIdentity: { taskId: identity.taskId, tenantScope: identity.tenantScope },
      taskOwnership: {
        fencingToken: identity.fencingToken,
        leaseId: identity.leaseId,
        workerIdDigest: identity.workerIdDigest,
      },
    }),
    identity,
    nowIso,
  });
}

export function normalizeDesktopSandboxDispatchAttemptTransition(value) {
  requireExactDesktopSandboxDispatchAttemptObject(
    value,
    DESKTOP_SANDBOX_DISPATCH_ATTEMPT_TRANSITION_FIELDS,
    "desktop_sandbox_dispatch_attempt_transition_request_invalid",
  );
  return Object.freeze({
    attemptId: requiredExecutionTaskToken(value.attemptId, "attemptId", 180).toLowerCase(),
    deviceSessionDigest: requiredExecutionTaskDigest(value.deviceSessionDigest, "deviceSessionDigest"),
    identity: normalizeLeaseIdentity(value),
    nextStatus: String(value.nextStatus || "").trim(),
    nowIso: normalizedExecutionTaskNow(value.now),
  });
}

export function requireExactDesktopSandboxDispatchAttemptObject(value, fields, code) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw executionTaskError(code, "Desktop Sandbox dispatch attempt request must be a plain exact object");
  }
  const keys = Object.keys(value);
  if (keys.length !== fields.size || keys.some((key) => !fields.has(key))) {
    throw executionTaskError(code, "Desktop Sandbox dispatch attempt request contains unknown or missing fields");
  }
}

export function rowToDesktopSandboxDispatchAttempt(row) {
  if (!row) throw executionTaskError("desktop_sandbox_dispatch_attempt_integrity_invalid");
  try {
    return normalizeDesktopSandboxDispatchAttempt({
      attemptLeaseFenceDigest: row.attempt_lease_fence_digest,
      attemptLeaseFencingToken: row.attempt_lease_fencing_token,
      attemptId: row.attempt_id,
      contractVersion: row.contract_version,
      createdAt: row.created_at,
      deviceSessionDigest: row.device_session_digest,
      expiresAt: row.expires_at,
      taskInputDigest: row.task_input_digest,
      workspaceInputDigest: row.workspace_input_digest,
      operationDigest: row.operation_digest,
      profileDigest: row.profile_digest,
      stateEvidenceDigest: row.state_evidence_digest,
      status: row.status,
      taskId: row.task_id,
      tenantScope: row.tenant_scope,
      transitionLeaseFenceDigest: row.transition_lease_fence_digest,
      transitionLeaseFencingToken: row.transition_lease_fencing_token,
      updatedAt: row.updated_at,
    });
  } catch {
    throw executionTaskError(
      "desktop_sandbox_dispatch_attempt_integrity_invalid",
      "Desktop Sandbox dispatch attempt failed its canonical integrity contract",
    );
  }
}

export function requireDesktopSandboxDispatchAttemptTaskBinding(task, attempt) {
  if (task.tenantScope !== attempt.tenantScope || task.taskId !== attempt.taskId ||
    task.inputDigest !== attempt.taskInputDigest) {
    throw executionTaskError(
      "desktop_sandbox_dispatch_attempt_task_binding_mismatch",
      "Desktop Sandbox dispatch attempt does not match the canonical task input authority",
    );
  }
}

export function assertSameDesktopSandboxDispatchAttempt(stored, attempt) {
  const immutableFields = [
    "attemptLeaseFenceDigest", "attemptLeaseFencingToken", "attemptId", "contractVersion", "createdAt",
    "deviceSessionDigest", "expiresAt", "operationDigest", "profileDigest", "taskId", "taskInputDigest", "tenantScope",
    "workspaceInputDigest",
  ];
  if (immutableFields.some((field) => stored[field] !== attempt[field])) {
    throw executionTaskError(
      "desktop_sandbox_dispatch_attempt_idempotency_conflict",
      "Desktop Sandbox dispatch attempt identity conflicts with its canonical state",
    );
  }
}
