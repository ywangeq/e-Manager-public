import { DEFAULT_LEASE_DURATION_MS, normalizeImportSummary } from "./runtime-task-sqlite-lifecycle-support.mjs";
import { normalizeLeaseIdentity, boundedPositiveInteger } from "./runtime-task-sqlite-common-support.mjs";
import { normalizedExecutionTaskNow, normalizeExecutionTaskSettlement, requiredExecutionTaskToken } from "./runtime-task-contract-v1.mjs";
import { rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteLeases({ database, timeoutExpiredTaskInTransaction, readByTaskId, appendStateEventInTransaction, reconcileExpiredLeasesInTransaction }) {

  function renewLease({
    tenantScope,
    taskId,
    leaseId,
    workerIdDigest,
    fencingToken,
    leaseDurationMs = DEFAULT_LEASE_DURATION_MS,
    now = new Date(),
  } = {}) {
    const identity = normalizeLeaseIdentity({ tenantScope, taskId, leaseId, workerIdDigest, fencingToken });
    const safeLeaseDurationMs = boundedPositiveInteger(leaseDurationMs, "leaseDurationMs", 1, 86_400_000);
    const nowIso = normalizedExecutionTaskNow(now);
    const leaseExpiresAt = new Date(new Date(nowIso).getTime() + safeLeaseDurationMs).toISOString();
    database.exec("BEGIN IMMEDIATE");
    try {
      timeoutExpiredTaskInTransaction(nowIso, identity.tenantScope, identity.taskId);
      const result = database.prepare(`
        UPDATE execution_tasks
        SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ?, revision = revision + 1
        WHERE tenant_scope = ? AND task_id = ? AND status = 'running'
          AND lease_id = ? AND worker_id_digest = ? AND fencing_token = ?
          AND lease_expires_at > ?
      `).run(
        nowIso,
        leaseExpiresAt,
        nowIso,
        identity.tenantScope,
        identity.taskId,
        identity.leaseId,
        identity.workerIdDigest,
        identity.fencingToken,
        nowIso,
      );
      if (result.changes !== 1) {
        database.exec("COMMIT");
        return null;
      }
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      database.exec("COMMIT");
      return task;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function settleWithLease({
    tenantScope,
    taskId,
    leaseId,
    workerIdDigest,
    fencingToken,
    status,
    lastErrorCode = null,
    resultSummary = null,
    terminalEvidenceDigest = null,
    now = new Date(),
  } = {}) {
    const identity = normalizeLeaseIdentity({ tenantScope, taskId, leaseId, workerIdDigest, fencingToken });
    const settlement = normalizeExecutionTaskSettlement({
      status,
      lastErrorCode,
      resultSummary,
      terminalEvidenceDigest,
    });
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      if (settlement.status !== "timed_out") {
        timeoutExpiredTaskInTransaction(nowIso, identity.tenantScope, identity.taskId);
      }
      const result = database.prepare(`
        UPDATE execution_tasks
        SET status = ?, last_error_code = ?, result_summary = ?, terminal_evidence_digest = ?,
            finished_at = ?, updated_at = ?, revision = revision + 1,
            lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
            heartbeat_at = NULL, lease_expires_at = NULL
        WHERE tenant_scope = ? AND task_id = ? AND status = 'running'
          AND lease_id = ? AND worker_id_digest = ? AND fencing_token = ?
          AND lease_expires_at > ?
      `).run(
        settlement.status,
        settlement.lastErrorCode,
        settlement.resultSummary,
        settlement.terminalEvidenceDigest,
        nowIso,
        nowIso,
        identity.tenantScope,
        identity.taskId,
        identity.leaseId,
        identity.workerIdDigest,
        identity.fencingToken,
        nowIso,
      );
      if (result.changes !== 1) {
        if (settlement.status === "timed_out") {
          timeoutExpiredTaskInTransaction(nowIso, identity.tenantScope, identity.taskId);
        }
        database.exec("COMMIT");
        return null;
      }
      appendStateEventInTransaction(readByTaskId(identity.taskId, identity.tenantScope), {
        code: "worker_settled",
      });
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      database.exec("COMMIT");
      return task;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function releaseToWaitingWithLease({
    tenantScope,
    taskId,
    leaseId,
    workerIdDigest,
    fencingToken,
    waitReasonCode,
    lastErrorCode = null,
    resultSummary = null,
    now = new Date(),
  } = {}) {
    const identity = normalizeLeaseIdentity({ tenantScope, taskId, leaseId, workerIdDigest, fencingToken });
    const reason = requiredExecutionTaskToken(waitReasonCode, "waitReasonCode", 120);
    const safeErrorCode = lastErrorCode ? requiredExecutionTaskToken(lastErrorCode, "lastErrorCode", 120) : null;
    const safeResultSummary = normalizeImportSummary(resultSummary);
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = database.prepare(`
        UPDATE execution_tasks
        SET status = 'waiting', wait_reason_code = ?, last_error_code = ?, result_summary = ?,
            updated_at = ?, revision = revision + 1,
            lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
            heartbeat_at = NULL, lease_expires_at = NULL
        WHERE tenant_scope = ? AND task_id = ? AND status = 'running'
          AND lease_id = ? AND worker_id_digest = ? AND fencing_token = ?
          AND lease_expires_at > ?
      `).run(
        reason,
        safeErrorCode,
        safeResultSummary,
        nowIso,
        identity.tenantScope,
        identity.taskId,
        identity.leaseId,
        identity.workerIdDigest,
        identity.fencingToken,
        nowIso,
      );
      if (result.changes !== 1) {
        database.exec("COMMIT");
        return null;
      }
      appendStateEventInTransaction(readByTaskId(identity.taskId, identity.tenantScope), {
        code: "worker_waiting",
      });
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      database.exec("COMMIT");
      return task;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function markReady({ tenantScope, taskId, now = new Date() } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = database.prepare(`
        UPDATE execution_tasks
        SET status = 'queued', wait_reason_code = 'awaiting_worker', available_at = ?,
            updated_at = ?, revision = revision + 1
        WHERE tenant_scope = ? AND task_id = ? AND status = 'waiting'
      `).run(nowIso, nowIso, safeTenantScope, safeTaskId);
      if (result.changes !== 1) {
        database.exec("COMMIT");
        return null;
      }
      appendStateEventInTransaction(readByTaskId(safeTaskId, safeTenantScope), {
        code: "task_ready",
      });
      const task = readByTaskId(safeTaskId, safeTenantScope);
      database.exec("COMMIT");
      return task;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function reconcileExpiredLeases({ tenantScope, now = new Date() } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = reconcileExpiredLeasesInTransaction(nowIso, safeTenantScope);
      database.exec("COMMIT");
      return result;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  return { renewLease, settleWithLease, releaseToWaitingWithLease, markReady, reconcileExpiredLeases };
}
