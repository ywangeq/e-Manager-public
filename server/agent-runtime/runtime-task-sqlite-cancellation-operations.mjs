import { rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";
import { requiredExecutionTaskToken, normalizedExecutionTaskNow, executionTaskError } from "./runtime-task-contract-v1.mjs";
import { normalizeScheduleCancellationIdentity, assertTaskMatchesScheduleCancellationIdentity, assertScheduleCancellationFenceMatchesIdentity } from "./runtime-task-sqlite-lifecycle-support.mjs";
import { boundedPositiveInteger } from "./runtime-task-sqlite-common-support.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteCancellation({ database, timeoutExpiredTaskInTransaction, readByTaskId, appendStateEventInTransaction }) {

  function cancel(...args) {
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = cancelInTransaction(...args);
      database.exec("COMMIT");
      return result;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function cancelInTransaction({
    tenantScope,
    taskId,
    reasonCode = "operator_requested",
    now = new Date(),
  } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    const safeReasonCode = requiredExecutionTaskToken(reasonCode, "reasonCode", 120);
    const nowIso = normalizedExecutionTaskNow(now);
    try {
      timeoutExpiredTaskInTransaction(nowIso, safeTenantScope, safeTaskId);
      const current = readByTaskId(safeTaskId, safeTenantScope);
      if (!current) {
        return Object.freeze({ changed: false, reason: "not_found", task: null });
      }
      if (!["queued", "running", "waiting"].includes(current.status)) {
        return Object.freeze({ changed: false, reason: "not_cancelable", task: current });
      }
      const result = database.prepare(`
        UPDATE execution_tasks
        SET status = 'canceled', wait_reason_code = NULL,
            finished_at = ?, updated_at = ?, revision = revision + 1,
            last_error_code = ?, fencing_token = fencing_token + 1,
            lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
            heartbeat_at = NULL, lease_expires_at = NULL
        WHERE tenant_scope = ? AND task_id = ? AND status IN ('queued', 'running', 'waiting')
      `).run(nowIso, nowIso, safeReasonCode, safeTenantScope, safeTaskId);
      if (result.changes !== 1) {
        throw executionTaskError("execution_task_cancel_conflict", "execution task cancel lost its atomic transition");
      }
      appendStateEventInTransaction(readByTaskId(safeTaskId, safeTenantScope), {
        code: "task_canceled",
      });
      const task = readByTaskId(safeTaskId, safeTenantScope);
      return Object.freeze({ changed: true, reason: "canceled", task });
    } catch (error) {
      throw error;
    }
  }

  function cancelScheduledTaskOrFence({ expectedIdentity, stopGeneration, now = new Date() } = {}) {
    const identity = normalizeScheduleCancellationIdentity(expectedIdentity);
    const generation = boundedPositiveInteger(stopGeneration, "stopGeneration", 1, Number.MAX_SAFE_INTEGER);
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      timeoutExpiredTaskInTransaction(nowIso, identity.tenantScope, identity.taskId);
      const current = readByTaskId(identity.taskId, identity.tenantScope);
      if (current) {
        assertTaskMatchesScheduleCancellationIdentity(current, identity);
        if (!["queued", "running", "waiting"].includes(current.status)) {
          database.exec("COMMIT");
          return Object.freeze({
            changed: false,
            outcome: current.status,
            stopGeneration: generation,
            task: current,
          });
        }
        const canceled = database.prepare(`
          UPDATE execution_tasks
          SET status = 'canceled', wait_reason_code = NULL,
              finished_at = ?, updated_at = ?, revision = revision + 1,
              last_error_code = 'schedule_task_cancellation_fenced', fencing_token = fencing_token + 1,
              lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
              heartbeat_at = NULL, lease_expires_at = NULL
          WHERE tenant_scope = ? AND task_id = ? AND status IN ('queued', 'running', 'waiting')
        `).run(nowIso, nowIso, identity.tenantScope, identity.taskId);
        if (canceled.changes !== 1) {
          throw executionTaskError(
            "execution_task_schedule_cancel_conflict",
            "Schedule execution task cancellation lost its atomic transition",
          );
        }
        appendStateEventInTransaction(readByTaskId(identity.taskId, identity.tenantScope), {
          code: "task_canceled",
        });
        const task = readByTaskId(identity.taskId, identity.tenantScope);
        database.exec("COMMIT");
        return Object.freeze({ changed: true, outcome: "canceled", stopGeneration: generation, task });
      }

      const existingFence = readScheduleCancellationFence(identity.tenantScope, identity.taskId);
      if (existingFence) {
        assertScheduleCancellationFenceMatchesIdentity(existingFence, identity);
        if (existingFence.stop_generation > generation) {
          throw executionTaskError(
            "execution_task_schedule_cancel_generation_conflict",
            "Schedule cancellation stopGeneration cannot move backwards",
          );
        }
        if (existingFence.stop_generation === generation) {
          database.exec("COMMIT");
          return Object.freeze({ changed: false, outcome: "fenced", stopGeneration: generation, task: null });
        }
        const updated = database.prepare(`
          UPDATE execution_schedule_cancel_fences
          SET stop_generation = ?, updated_at = ?
          WHERE tenant_scope = ? AND task_id = ? AND stop_generation = ?
        `).run(
          generation,
          nowIso,
          identity.tenantScope,
          identity.taskId,
          existingFence.stop_generation,
        );
        if (updated.changes !== 1) {
          throw executionTaskError(
            "execution_task_schedule_cancel_conflict",
            "Schedule cancellation fence generation update lost its atomic transition",
          );
        }
        database.exec("COMMIT");
        return Object.freeze({ changed: true, outcome: "fenced", stopGeneration: generation, task: null });
      }

      const conflictingFence = database.prepare(`
        SELECT task_id
        FROM execution_schedule_cancel_fences
        WHERE tenant_scope = ? AND submission_scope = ? AND idempotency_key = ?
      `).get(identity.tenantScope, identity.submissionScope, identity.idempotencyKey);
      if (conflictingFence) {
        throw executionTaskError(
          "execution_task_schedule_cancel_fence_conflict",
          "Schedule cancellation submission identity is already fenced for another task",
        );
      }
      database.prepare(`
        INSERT INTO execution_schedule_cancel_fences (
          tenant_scope, task_id, employee_id, source_system_id, channel_id, task_type,
          submission_scope, idempotency_key, execution_input_kind, execution_input_ref_id,
          stop_generation, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        identity.tenantScope,
        identity.taskId,
        identity.employeeId,
        identity.sourceSystemId,
        identity.channelId,
        identity.taskType,
        identity.submissionScope,
        identity.idempotencyKey,
        identity.executionInputRef.kind,
        identity.executionInputRef.refId,
        generation,
        nowIso,
        nowIso,
      );
      database.exec("COMMIT");
      return Object.freeze({ changed: true, outcome: "fenced", stopGeneration: generation, task: null });
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function readScheduleCancellationFence(tenantScope, taskId) {
    return database.prepare(`
      SELECT *
      FROM execution_schedule_cancel_fences
      WHERE tenant_scope = ? AND task_id = ?
    `).get(tenantScope, taskId) || null;
  }

  function readScheduleCancellationFenceBySubmissionKey(tenantScope, submissionScope, idempotencyKey) {
    return database.prepare(`
      SELECT *
      FROM execution_schedule_cancel_fences
      WHERE tenant_scope = ? AND submission_scope = ? AND idempotency_key = ?
    `).get(tenantScope, submissionScope, idempotencyKey) || null;
  }

  return { cancel, cancelInTransaction, cancelScheduledTaskOrFence, readScheduleCancellationFence, readScheduleCancellationFenceBySubmissionKey };
}
