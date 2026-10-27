import { DEFAULT_LEASE_DURATION_MS, countBy, employeeKey, actorKey, employeeLeaseLimit } from "./runtime-task-sqlite-lifecycle-support.mjs";
import { requiredExecutionTaskToken, requiredExecutionTaskDigest, normalizedExecutionTaskNow, executionTaskError } from "./runtime-task-contract-v1.mjs";
import { boundedPositiveInteger } from "./runtime-task-sqlite-common-support.mjs";
import crypto from "node:crypto";
import { rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteClaims({ database, reconcileExpiredLeasesInTransaction, goalBindingAdmissionSql, appendStateEventInTransaction, readByTaskId }) {

  function claimNext({
    tenantScope,
    workerIdDigest,
    employeeId = null,
    leaseDurationMs = DEFAULT_LEASE_DURATION_MS,
    maxGlobalLeases = Number.MAX_SAFE_INTEGER,
    maxActorLeases = Number.MAX_SAFE_INTEGER,
    maxEmployeeLeases = 1,
    resolveMaxEmployeeLeases = null,
    excludedTaskIds = [],
    now = new Date(),
  } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeWorkerIdDigest = requiredExecutionTaskDigest(workerIdDigest, "workerIdDigest");
    if (!Array.isArray(excludedTaskIds)) throw executionTaskError("execution_task_claim_exclusions_invalid");
    const excluded = new Set(excludedTaskIds.map(id => requiredExecutionTaskToken(id, "taskId", 128)));
    const safeEmployeeId = employeeId === null
      ? null
      : requiredExecutionTaskToken(employeeId, "employeeId", 160);
    const safeLeaseDurationMs = boundedPositiveInteger(leaseDurationMs, "leaseDurationMs", 1, 86_400_000);
    const limits = {
      global: boundedPositiveInteger(maxGlobalLeases, "maxGlobalLeases", 1, Number.MAX_SAFE_INTEGER),
      actor: boundedPositiveInteger(maxActorLeases, "maxActorLeases", 1, Number.MAX_SAFE_INTEGER),
      employee: boundedPositiveInteger(maxEmployeeLeases, "maxEmployeeLeases", 1, Number.MAX_SAFE_INTEGER),
      resolveEmployee: typeof resolveMaxEmployeeLeases === "function" ? resolveMaxEmployeeLeases : null,
    };
    const nowIso = normalizedExecutionTaskNow(now);
    const leaseExpiresAt = new Date(new Date(nowIso).getTime() + safeLeaseDurationMs).toISOString();
    database.exec("BEGIN IMMEDIATE");
    try {
      reconcileExpiredLeasesInTransaction(nowIso, safeTenantScope);
      const queueProjection = refreshWaitReasonsInTransaction(nowIso, safeTenantScope, limits);
      if (queueProjection.activeCount >= limits.global) {
        database.exec("COMMIT");
        return null;
      }
      const candidates = database.prepare(`
        SELECT *
        FROM execution_tasks
        WHERE tenant_scope = ?
          AND status = 'queued'
          AND available_at <= ?
          AND (? IS NULL OR employee_id = ?)
          ${goalBindingAdmissionSql}
        ORDER BY queue_order ASC, enqueue_seq ASC
      `).all(safeTenantScope, nowIso, safeEmployeeId, safeEmployeeId);
      // A locally converging dispatch may already have released to waiting and
      // become ready again. Leave it queued until its owner finishes cleanup;
      // claiming it first would create a lease with no executor or heartbeat.
      // Preserve that employee's FIFO while other employees keep dispatching.
      const convergingEmployees = new Set();
      const candidate = candidates.find((row) => {
        if (excluded.has(row.task_id)) convergingEmployees.add(employeeKey(row));
        return row.wait_reason_code === "awaiting_worker" && !convergingEmployees.has(employeeKey(row));
      }) || null;
      if (!candidate) {
        database.exec("COMMIT");
        return null;
      }
      const leaseId = `lease_${crypto.randomUUID()}`;
      const executionDeadlineAt = candidate.execution_deadline_at || new Date(
        new Date(nowIso).getTime() + Number(candidate.timeout_task_total_ms),
      ).toISOString();
      const result = database.prepare(`
        UPDATE execution_tasks
        SET status = 'running', wait_reason_code = NULL,
            revision = revision + 1, attempt_count = attempt_count + 1,
            fencing_token = fencing_token + 1,
            lease_id = ?, worker_id_digest = ?, claimed_at = ?, heartbeat_at = ?, lease_expires_at = ?,
            execution_deadline_at = COALESCE(execution_deadline_at, ?),
            started_at = COALESCE(started_at, ?), updated_at = ?
        WHERE task_id = ? AND status = 'queued'
          ${goalBindingAdmissionSql}
      `).run(
        leaseId,
        safeWorkerIdDigest,
        nowIso,
        nowIso,
        leaseExpiresAt,
        executionDeadlineAt,
        nowIso,
        nowIso,
        candidate.task_id,
      );
      if (result.changes !== 1) {
        throw executionTaskError("execution_task_claim_conflict", "execution task claim lost its atomic transition");
      }
      refreshWaitReasonsInTransaction(nowIso, safeTenantScope, limits);
      appendStateEventInTransaction(readByTaskId(candidate.task_id, safeTenantScope), {
        code: "worker_claimed",
      });
      const task = readByTaskId(candidate.task_id, safeTenantScope);
      database.exec("COMMIT");
      return task;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function refreshWaitReasonsInTransaction(nowIso, tenantScope, limits) {
    const activeRows = database.prepare(`
      SELECT tenant_scope, employee_id, actor_issuer, actor_subject_digest
      FROM execution_tasks
      WHERE tenant_scope = ? AND status = 'running' AND lease_expires_at > ?
    `).all(tenantScope, nowIso);
    const queuedRows = database.prepare(`
      SELECT task_id, tenant_scope, employee_id, actor_issuer, actor_subject_digest, wait_reason_code
      FROM execution_tasks
      WHERE tenant_scope = ? AND status = 'queued' AND available_at <= ?
        ${goalBindingAdmissionSql}
      ORDER BY queue_order ASC, enqueue_seq ASC
    `).all(tenantScope, nowIso);
    const employeeCounts = countBy(activeRows, employeeKey);
    const actorCounts = countBy(activeRows, actorKey);
    const blockedEmployees = new Set();
    const updateReason = database.prepare(`
      UPDATE execution_tasks
      SET wait_reason_code = ?, updated_at = ?, revision = revision + 1
      WHERE task_id = ? AND status = 'queued' AND wait_reason_code IS NOT ?
    `);
    for (const row of queuedRows) {
      let reason = "awaiting_worker";
      const safeEmployeeKey = employeeKey(row);
      if (activeRows.length >= limits.global) {
        reason = "global_capacity";
      } else if (blockedEmployees.has(safeEmployeeKey)) {
        reason = "employee_fifo";
      } else if ((employeeCounts.get(safeEmployeeKey) || 0) >= employeeLeaseLimit(limits, row.employee_id)) {
        reason = "employee_capacity";
        blockedEmployees.add(safeEmployeeKey);
      } else if ((actorCounts.get(actorKey(row)) || 0) >= limits.actor) {
        reason = "actor_capacity";
        blockedEmployees.add(safeEmployeeKey);
      }
      if (row.wait_reason_code !== reason) {
        const changedReason = updateReason.run(reason, nowIso, row.task_id, reason);
        if (changedReason.changes === 1) {
          appendStateEventInTransaction(readByTaskId(row.task_id, tenantScope), { code: "queue_wait_reason_changed" });
        }
      }
    }
    return Object.freeze({ activeCount: activeRows.length });
  }

  return { claimNext, refreshWaitReasonsInTransaction };
}
