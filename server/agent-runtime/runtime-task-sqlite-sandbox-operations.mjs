import { normalizeDesktopSandboxDispatchAttemptCreate, requireDesktopSandboxDispatchAttemptTaskBinding, rowToDesktopSandboxDispatchAttempt, assertSameDesktopSandboxDispatchAttempt, normalizeDesktopSandboxDispatchAttemptTransition, requireExactDesktopSandboxDispatchAttemptObject, DESKTOP_SANDBOX_DISPATCH_ATTEMPT_READ_FIELDS, DESKTOP_SANDBOX_DISPATCH_ATTEMPT_DEVICE_READ_FIELDS } from "./runtime-task-sqlite-sandbox-support.mjs";
import { ownsLiveLease } from "./runtime-task-sqlite-common-support.mjs";
import { rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";
import { executionTaskError, requiredExecutionTaskToken, requiredExecutionTaskDigest, normalizedExecutionTaskNow } from "./runtime-task-contract-v1.mjs";
import { transitionDesktopSandboxDispatchAttempt } from "./desktop-sandbox-dispatch-attempt-v1.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteSandbox({ database, readByTaskId }) {

  function createDesktopSandboxDispatchAttemptWithLease(value = {}) {
    const { attempt, identity, nowIso } = normalizeDesktopSandboxDispatchAttemptCreate(value);
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!task) {
        database.exec("COMMIT");
        return null;
      }
      requireDesktopSandboxDispatchAttemptTaskBinding(task, attempt);
      const existing = readDesktopSandboxDispatchAttemptRow(identity.tenantScope, attempt.attemptId);
      if (existing) {
        const stored = rowToDesktopSandboxDispatchAttempt(existing);
        assertSameDesktopSandboxDispatchAttempt(stored, attempt);
        database.exec("COMMIT");
        return Object.freeze({ created: false, attempt: stored });
      }
      if (!ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      database.prepare(`
        INSERT INTO execution_desktop_sandbox_dispatch_attempts (
          tenant_scope, task_id, attempt_id, contract_version, device_session_digest, profile_digest,
          operation_digest, task_input_digest, workspace_input_digest, attempt_lease_fence_digest, attempt_lease_fencing_token,
          status, transition_lease_fence_digest, transition_lease_fencing_token, state_evidence_digest,
          created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        attempt.tenantScope,
        attempt.taskId,
        attempt.attemptId,
        attempt.contractVersion,
        attempt.deviceSessionDigest,
        attempt.profileDigest,
        attempt.operationDigest,
        attempt.taskInputDigest,
        attempt.workspaceInputDigest,
        attempt.attemptLeaseFenceDigest,
        attempt.attemptLeaseFencingToken,
        attempt.status,
        attempt.transitionLeaseFenceDigest,
        attempt.transitionLeaseFencingToken,
        attempt.stateEvidenceDigest,
        attempt.createdAt,
        attempt.updatedAt,
        attempt.expiresAt,
      );
      const stored = rowToDesktopSandboxDispatchAttempt(
        readDesktopSandboxDispatchAttemptRow(identity.tenantScope, attempt.attemptId),
      );
      database.exec("COMMIT");
      return Object.freeze({ created: true, attempt: stored });
    } catch (error) {
      rollbackIfActive(database);
      if (String(error?.message || "").includes("execution_desktop_sandbox_dispatch_attempts.tenant_scope")) {
        throw executionTaskError(
          "desktop_sandbox_dispatch_attempt_operation_conflict",
          "canonical task operation already owns a different Desktop Sandbox dispatch attempt",
        );
      }
      throw error;
    }
  }

  function transitionDesktopSandboxDispatchAttemptWithLease(value = {}) {
    const { attemptId, deviceSessionDigest, identity, nextStatus, nowIso } =
      normalizeDesktopSandboxDispatchAttemptTransition(value);
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!task) {
        database.exec("COMMIT");
        return null;
      }
      const row = readDesktopSandboxDispatchAttemptRow(identity.tenantScope, attemptId);
      if (!row) {
        database.exec("COMMIT");
        return null;
      }
      const stored = rowToDesktopSandboxDispatchAttempt(row);
      if (stored.taskId !== identity.taskId) {
        throw executionTaskError(
          "desktop_sandbox_dispatch_attempt_scope_conflict",
          "Desktop Sandbox dispatch attempt does not belong to the canonical task",
        );
      }
      requireDesktopSandboxDispatchAttemptTaskBinding(task, stored);
      const preparedClaim = stored.status === "prepared" && nextStatus === "running";
      if (!preparedClaim && !ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      const next = transitionDesktopSandboxDispatchAttempt({
        attempt: stored,
        deviceSessionDigest,
        nextStatus,
        now: nowIso,
        taskIdentity: { taskId: identity.taskId, tenantScope: identity.tenantScope },
        taskOwnership: {
          fencingToken: identity.fencingToken,
          leaseId: identity.leaseId,
          workerIdDigest: identity.workerIdDigest,
        },
      });
      const changed = database.prepare(`
        UPDATE execution_desktop_sandbox_dispatch_attempts
        SET status = ?, transition_lease_fence_digest = ?, transition_lease_fencing_token = ?,
            state_evidence_digest = ?, updated_at = ?
        WHERE tenant_scope = ? AND attempt_id = ? AND state_evidence_digest = ?
      `).run(
        next.status,
        next.transitionLeaseFenceDigest,
        next.transitionLeaseFencingToken,
        next.stateEvidenceDigest,
        next.updatedAt,
        identity.tenantScope,
        attemptId,
        stored.stateEvidenceDigest,
      );
      if (changed.changes !== 1) {
        throw executionTaskError(
          "desktop_sandbox_dispatch_attempt_transition_conflict",
          "Desktop Sandbox dispatch transition lost its atomic update",
        );
      }
      database.exec("COMMIT");
      return rowToDesktopSandboxDispatchAttempt(
        readDesktopSandboxDispatchAttemptRow(identity.tenantScope, attemptId),
      );
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function readDesktopSandboxDispatchAttemptExact(value = {}) {
    requireExactDesktopSandboxDispatchAttemptObject(
      value,
      DESKTOP_SANDBOX_DISPATCH_ATTEMPT_READ_FIELDS,
      "desktop_sandbox_dispatch_attempt_read_request_invalid",
    );
    const tenantScope = requiredExecutionTaskToken(value.tenantScope, "tenantScope", 160);
    const taskId = requiredExecutionTaskToken(value.taskId, "taskId", 128);
    const attemptId = requiredExecutionTaskToken(value.attemptId, "attemptId", 180).toLowerCase();
    const row = readDesktopSandboxDispatchAttemptRow(tenantScope, attemptId);
    if (!row) return null;
    const attempt = rowToDesktopSandboxDispatchAttempt(row);
    if (attempt.taskId !== taskId) {
      throw executionTaskError(
        "desktop_sandbox_dispatch_attempt_scope_conflict",
        "Desktop Sandbox dispatch attempt does not belong to the canonical task",
      );
    }
    const task = readByTaskId(taskId, tenantScope);
    if (!task) {
      throw executionTaskError(
        "desktop_sandbox_dispatch_attempt_integrity_invalid",
        "Desktop Sandbox dispatch attempt lost its canonical task",
      );
    }
    requireDesktopSandboxDispatchAttemptTaskBinding(task, attempt);
    return attempt;
  }

  // This is a locator for the existing canonical attempt authority, not a
  // second dispatch queue. An omitted attempt id is permitted only when one
  // currently prepared attempt is uniquely bound to the authenticated Device.
  function readDesktopSandboxDispatchAttemptForDevice(value = {}) {
    requireExactDesktopSandboxDispatchAttemptObject(
      value,
      DESKTOP_SANDBOX_DISPATCH_ATTEMPT_DEVICE_READ_FIELDS,
      "desktop_sandbox_dispatch_attempt_device_read_request_invalid",
    );
    const tenantScope = requiredExecutionTaskToken(value.tenantScope, "tenantScope", 160);
    const deviceSessionDigest = requiredExecutionTaskDigest(value.deviceSessionDigest, "deviceSessionDigest");
    const nowIso = normalizedExecutionTaskNow(value.now);
    const attemptId = String(value.attemptId || "").trim().toLowerCase();
    if (attemptId && !/^sandbox_dispatch_[a-z0-9][a-z0-9._:-]{0,159}$/.test(attemptId)) {
      throw executionTaskError(
        "desktop_sandbox_dispatch_attempt_device_read_request_invalid",
        "Desktop Sandbox dispatch Device lookup attempt id is invalid",
      );
    }
    const rows = database.prepare(attemptId ? `
      SELECT * FROM execution_desktop_sandbox_dispatch_attempts
      WHERE tenant_scope = ? AND device_session_digest = ? AND attempt_id = ?
      LIMIT 2
    ` : `
      SELECT * FROM execution_desktop_sandbox_dispatch_attempts
      WHERE tenant_scope = ? AND device_session_digest = ? AND status = 'prepared' AND expires_at > ?
      ORDER BY created_at ASC, attempt_id ASC
      LIMIT 2
    `).all(
      tenantScope,
      deviceSessionDigest,
      ...(attemptId ? [attemptId] : [nowIso]),
    );
    if (rows.length !== 1) return null;
    const attempt = rowToDesktopSandboxDispatchAttempt(rows[0]);
    if (!attemptId && attempt.status !== "prepared") return null;
    const task = readByTaskId(attempt.taskId, tenantScope);
    if (!task) {
      throw executionTaskError(
        "desktop_sandbox_dispatch_attempt_integrity_invalid",
        "Desktop Sandbox dispatch attempt lost its canonical task",
      );
    }
    requireDesktopSandboxDispatchAttemptTaskBinding(task, attempt);
    const identity = {
      fencingToken: attempt.attemptLeaseFencingToken,
      leaseId: task.lease?.leaseId,
      taskId: attempt.taskId,
      tenantScope,
      workerIdDigest: task.lease?.workerIdDigest,
    };
    // A prepared claim is the local-execution handoff boundary. Do not add a
    // second live-worker-lease gate after the immutable attempt was prepared.
    if (attempt.status !== "prepared" && (!task.lease || !ownsLiveLease(task, identity, nowIso))) return null;
    return Object.freeze({ attempt, task });
  }

  function readDesktopSandboxDispatchAttemptRow(tenantScope, attemptId) {
    return database.prepare(`
      SELECT * FROM execution_desktop_sandbox_dispatch_attempts
      WHERE tenant_scope = ? AND attempt_id = ?
    `).get(tenantScope, attemptId) || null;
  }

  return { createDesktopSandboxDispatchAttemptWithLease, transitionDesktopSandboxDispatchAttemptWithLease, readDesktopSandboxDispatchAttemptExact, readDesktopSandboxDispatchAttemptForDevice, readDesktopSandboxDispatchAttemptRow };
}
