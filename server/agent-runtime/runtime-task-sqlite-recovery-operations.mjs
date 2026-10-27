import { emptyRuntimeActivitySnapshot, runtimeEfficiencyMatchesTaskActivityPrefix } from "./sqlite-runtime-task-row-codecs.mjs";
import { readRuntimeToolEfficiencyState } from "./runtime-tool-efficiency-sqlite-store.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteRecovery({ database, appendStateEventInTransaction, readByTaskId, readRuntimeActivityState, efficiencyFingerprintKey }) {

  function reconcileExpiredLeasesInTransaction(nowIso, tenantScope) {
    const deadlineExpired = database.prepare(`
      SELECT task_id
      FROM execution_tasks
      WHERE tenant_scope = ? AND status IN ('queued', 'running', 'waiting')
        AND execution_deadline_at IS NOT NULL AND execution_deadline_at <= ?
      ORDER BY enqueue_seq ASC
    `).all(tenantScope, nowIso);
    let timedOut = 0;
    for (const row of deadlineExpired) {
      if (timeoutExpiredTaskInTransaction(nowIso, tenantScope, row.task_id)) timedOut += 1;
    }
    const expired = database.prepare(`
      SELECT task_id, recovery_count, max_recoveries
      FROM execution_tasks
      WHERE tenant_scope = ? AND status = 'running' AND lease_expires_at <= ?
      ORDER BY enqueue_seq ASC
    `).all(tenantScope, nowIso);
    let requeued = 0;
    let lost = 0;
    for (const row of expired) {
      if (settleExpiredToolLoopBreakerInTransaction(nowIso, tenantScope, row.task_id)) continue;
      const canRecover = row.recovery_count < row.max_recoveries;
      const nextStatus = canRecover ? "queued" : "lost";
      const result = database.prepare(`
        UPDATE execution_tasks
        SET status = ?, wait_reason_code = ?, recovery_count = recovery_count + ?,
            last_error_code = ?, finished_at = ?, updated_at = ?, revision = revision + 1,
            lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
            heartbeat_at = NULL, lease_expires_at = NULL
        WHERE tenant_scope = ? AND task_id = ? AND status = 'running' AND lease_expires_at <= ?
      `).run(
        nextStatus,
        canRecover ? "awaiting_worker" : null,
        canRecover ? 1 : 0,
        canRecover ? "worker_lease_expired_requeued" : "worker_recovery_budget_exhausted",
        canRecover ? null : nowIso,
        nowIso,
        tenantScope,
        row.task_id,
        nowIso,
      );
      if (result.changes === 1) {
        appendStateEventInTransaction(readByTaskId(row.task_id, tenantScope), {
          code: canRecover ? "worker_lease_expired_requeued" : "worker_recovery_budget_exhausted",
        });
        if (canRecover) requeued += 1;
        else lost += 1;
      }
    }
    return Object.freeze({ examined: expired.length + deadlineExpired.length, requeued, lost, timedOut });
  }

  function settleExpiredToolLoopBreakerInTransaction(nowIso, tenantScope, taskId) {
    const row = database.prepare(`
      SELECT * FROM execution_tasks
      WHERE tenant_scope = ? AND task_id = ? AND status = 'running' AND lease_expires_at <= ?
    `).get(tenantScope, taskId, nowIso);
    if (!row) return false;
    const activitySnapshot = readRuntimeActivityState(tenantScope, taskId)?.activitySnapshot ||
      emptyRuntimeActivitySnapshot(taskId);
    const efficiencyState = readRuntimeToolEfficiencyState(database, row, {
      fingerprintKey: efficiencyFingerprintKey,
    });
    const sourceSnapshot = efficiencyState?.sourceSnapshot;
    const terminalActivities = activitySnapshot.activities.filter((activity) =>
      ["blocked", "completed", "failed", "rejected", "target_rejected"].includes(activity.status));
    const lastActivity = terminalActivities[sourceSnapshot?.calls?.length - 1];
    if (sourceSnapshot?.breaker?.status !== "triggered" ||
      sourceSnapshot.calls.length > terminalActivities.length ||
      sourceSnapshot.breaker.activityId !== lastActivity?.activityId ||
      sourceSnapshot.breaker.sequence !== lastActivity?.sequence ||
      !runtimeEfficiencyMatchesTaskActivityPrefix({ activitySnapshot, row, sourceSnapshot })) return false;
    const result = database.prepare(`
      UPDATE execution_tasks
      SET status = 'blocked', wait_reason_code = NULL,
          last_error_code = 'agent_tool_loop_no_progress',
          result_summary = 'Agent turn was blocked by runtime policy.',
          finished_at = ?, updated_at = ?, revision = revision + 1,
          lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
          heartbeat_at = NULL, lease_expires_at = NULL
      WHERE tenant_scope = ? AND task_id = ? AND status = 'running' AND lease_expires_at <= ?
    `).run(nowIso, nowIso, tenantScope, taskId, nowIso);
    if (result.changes !== 1) return false;
    appendStateEventInTransaction(readByTaskId(taskId, tenantScope), { code: "worker_settled" });
    return true;
  }

  function timeoutExpiredTaskInTransaction(nowIso, tenantScope, taskId) {
    const result = database.prepare(`
      UPDATE execution_tasks
      SET status = 'timed_out', wait_reason_code = NULL,
          last_error_code = 'task_execution_timeout', result_summary = 'Execution stopped at a governed timeout boundary.',
          finished_at = ?, updated_at = ?, revision = revision + 1, fencing_token = fencing_token + 1,
          lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
          heartbeat_at = NULL, lease_expires_at = NULL
      WHERE tenant_scope = ? AND task_id = ? AND status IN ('queued', 'running', 'waiting')
        AND execution_deadline_at IS NOT NULL AND execution_deadline_at <= ?
    `).run(nowIso, nowIso, tenantScope, taskId, nowIso);
    if (result.changes !== 1) return false;
    appendStateEventInTransaction(readByTaskId(taskId, tenantScope), { code: "worker_settled" });
    return true;
  }

  return { reconcileExpiredLeasesInTransaction, settleExpiredToolLoopBreakerInTransaction, timeoutExpiredTaskInTransaction };
}
