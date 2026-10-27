import { token, positiveInteger, enumValue, digest, canonicalTimestamp, transaction, controlError, boundedInteger, cappedLeaseExpiry } from "./schedule-control-sqlite-helpers.mjs";
import { normalizeDualRunLeaseIdentity, rowToRunExecution, normalizeRunLeaseIdentity } from "./schedule-control-sqlite-execution-support.mjs";
import { TERMINAL_TASK_STATUSES, RUN_RECEIPT_EFFECT_STATES, RUN_EXECUTION_PHASES, RUN_RESULT_RECEIPT_REQUIREMENTS, projectScheduleRunTerminalEvidence } from "./schedule-control-sqlite-operation-support.mjs";
import { rowToActivationSnapshot } from "./schedule-control-sqlite-control-codecs.mjs";
import { SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3 } from "./schedule-activation-snapshot.mjs";
import { rowToRunResultReceipt } from "./schedule-control-sqlite-result-codecs.mjs";
import { rowToIntent } from "./schedule-control-sqlite-intent-support.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createScheduleControlSqliteSettlement({ database, requireIntent, resolveAgentTerminalEvidence, getRunConfiguration, readRunResultReceipt }) {

  function finalizeRunExecution({
    tenantScope,
    runId,
    expectedIntentVersion,
    expectedExecutionVersion,
    leaseId,
    ownerDigest,
    fencingToken,
    taskLeaseId,
    taskOwnerDigest,
    taskFencingToken,
    canonicalTaskRevision,
    canonicalTaskStatus,
    receiptEffectState,
    receiptEvidenceDigest,
    resultReceiptDigest = null,
    canonicalTerminalEvidenceDigest = null,
    finalizedAt,
  } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeRunId = token(runId, "runId");
    const expectedIntent = positiveInteger(expectedIntentVersion, "expectedIntentVersion");
    const expectedExecution = positiveInteger(expectedExecutionVersion, "expectedExecutionVersion");
    const lease = normalizeDualRunLeaseIdentity({
      leaseId,
      ownerDigest,
      fencingToken,
      taskLeaseId,
      taskOwnerDigest,
      taskFencingToken,
    });
    const taskRevision = positiveInteger(canonicalTaskRevision, "canonicalTaskRevision");
    const taskStatus = enumValue(canonicalTaskStatus, TERMINAL_TASK_STATUSES, "schedule_control_task_status_invalid");
    const effectState = enumValue(
      receiptEffectState,
      RUN_RECEIPT_EFFECT_STATES,
      "schedule_control_run_receipt_effect_state_invalid",
    );
    const evidenceDigest = digest(receiptEvidenceDigest, "receiptEvidenceDigest");
    const referencedResultReceiptDigest = resultReceiptDigest === null
      ? null
      : digest(resultReceiptDigest, "resultReceiptDigest");
    const terminalEvidenceDigest = canonicalTerminalEvidenceDigest === null
      ? null
      : digest(canonicalTerminalEvidenceDigest, "canonicalTerminalEvidenceDigest");
    const now = canonicalTimestamp(finalizedAt, "finalizedAt");
    return transaction(database, () => {
      const intent = requireIntent(safeRunId, safeTenant);
      const execution = readRunExecution(safeRunId, safeTenant);
      if (execution?.execution_phase === "pre_effect" && taskStatus === "completed") {
        throw controlError("schedule_control_run_execution_effect_not_prepared");
      }
      const matches = execution && intent.intent_version === expectedIntent && intent.intent_state === "submitted" &&
        execution.execution_version === expectedExecution && execution.execution_state === "active" &&
        RUN_EXECUTION_PHASES.has(execution.execution_phase) &&
        execution.execution_task_id === intent.execution_task_id &&
        execution.employee_id === intent.employee_id && execution.schedule_id === intent.schedule_id &&
        execution.activation_version === intent.activation_version &&
        execution.lease_id === lease.leaseId && execution.owner_digest === lease.ownerDigest &&
        execution.fencing_token === lease.fencingToken && execution.task_lease_id === lease.taskLeaseId &&
        execution.task_owner_digest === lease.taskOwnerDigest &&
        execution.task_fencing_token === lease.taskFencingToken;
      if (!matches) throw controlError("schedule_control_run_execution_finalize_conflict");
      const requirement = enumValue(
        execution.result_receipt_requirement,
        RUN_RESULT_RECEIPT_REQUIREMENTS,
        "schedule_control_run_result_receipt_requirement_invalid",
      );
      let authoritativeEffectState = effectState;
      let authoritativeEvidenceDigest = evidenceDigest;
      let storedResultReceiptDigest = null;
      let storedTerminalEvidenceDigest = null;
      let receiptOutcome = null;
      let forcedErrorCode = null;
      const activationRow = database.prepare(`
        SELECT * FROM schedule_activation_snapshots WHERE snapshot_id = ? AND tenant_scope = ?
      `).get(intent.activation_snapshot_id, safeTenant);
      const activation = activationRow ? rowToActivationSnapshot(activationRow).snapshot : null;
      if (activation?.contractVersion === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3) {
        if (requirement !== "required" || referencedResultReceiptDigest ||
          activation.snapshotDigest !== intent.activation_snapshot_digest ||
          typeof resolveAgentTerminalEvidence !== "function") {
          throw controlError("schedule_control_agent_terminal_evidence_required");
        }
        let trusted;
        const runConfigurationDigest = getRunConfiguration({ tenantScope: safeTenant, runId: execution.run_id })?.configurationDigest;
        try {
          trusted = resolveAgentTerminalEvidence({
            tenantScope: safeTenant, taskId: execution.execution_task_id,
            employeeId: execution.employee_id, activationSnapshotDigest: activation.snapshotDigest, runConfigurationDigest,
          });
        } catch {
          throw controlError("schedule_control_agent_terminal_evidence_required");
        }
        if (!trusted || trusted instanceof Promise ||
          trusted.contractVersion !== (runConfigurationDigest ? "schedule-agent-terminal-evidence.v2" : "schedule-agent-terminal-evidence.v1") ||
          trusted.runConfigurationDigest !== runConfigurationDigest ||
          trusted.tenantScope !== safeTenant || trusted.taskId !== execution.execution_task_id ||
          trusted.employeeId !== execution.employee_id || trusted.activationSnapshotDigest !== activation.snapshotDigest ||
          trusted.taskRevision !== taskRevision || trusted.taskStatus !== taskStatus ||
          (execution.execution_phase === "pre_effect" && trusted.operationCount !== 0) ||
          trusted.effectState !== effectState || trusted.operationReceiptEvidenceDigest !== evidenceDigest ||
          trusted.terminalEvidenceDigest !== terminalEvidenceDigest) {
          throw controlError("schedule_control_agent_terminal_evidence_mismatch");
        }
        authoritativeEffectState = trusted.effectState;
        authoritativeEvidenceDigest = trusted.operationReceiptEvidenceDigest;
        storedTerminalEvidenceDigest = trusted.terminalEvidenceDigest;
      } else if (requirement === "required") {
        if (!terminalEvidenceDigest) {
          if (execution.execution_phase !== "effect_dispatch_prepared") {
            throw controlError("schedule_control_run_terminal_evidence_required");
          }
          authoritativeEffectState = "reconcile_required";
          forcedErrorCode = "schedule_run_terminal_evidence_required";
        } else if (execution.execution_phase === "pre_effect") {
          if (referencedResultReceiptDigest) {
            throw controlError("schedule_control_run_result_receipt_finalize_conflict");
          }
          if (effectState !== "settled" || terminalEvidenceDigest !== evidenceDigest) {
            authoritativeEffectState = "reconcile_required";
            forcedErrorCode = "schedule_run_pre_effect_evidence_required";
          }
          storedTerminalEvidenceDigest = terminalEvidenceDigest;
        } else {
          const receiptRow = readRunResultReceipt(safeRunId, safeTenant);
          if (!receiptRow || !referencedResultReceiptDigest) {
            authoritativeEffectState = "reconcile_required";
            forcedErrorCode = "schedule_run_result_receipt_required";
          } else {
            const receipt = rowToRunResultReceipt(receiptRow, intent);
            const receiptMatches = receipt.resultReceiptDigest === referencedResultReceiptDigest &&
              receipt.executionTaskId === execution.execution_task_id &&
              receipt.leaseId === lease.leaseId && receipt.ownerDigest === lease.ownerDigest &&
              receipt.fencingToken === lease.fencingToken && receipt.taskLeaseId === lease.taskLeaseId &&
              receipt.taskOwnerDigest === lease.taskOwnerDigest &&
              receipt.taskFencingToken === lease.taskFencingToken &&
              receipt.receiptEffectState === effectState &&
              receipt.operationReceiptEvidenceDigest === evidenceDigest;
            if (!receiptMatches) throw controlError("schedule_control_run_result_receipt_finalize_conflict");
            authoritativeEffectState = receipt.receiptEffectState;
            authoritativeEvidenceDigest = receipt.operationReceiptEvidenceDigest;
            storedResultReceiptDigest = receipt.resultReceiptDigest;
            receiptOutcome = receipt.outcome;
            const terminalEvidence = projectScheduleRunTerminalEvidence({
              receipt,
              canonicalTaskStatus: taskStatus,
            });
            if (terminalEvidenceDigest !== terminalEvidence.terminalEvidenceDigest) {
              throw controlError("schedule_control_run_terminal_evidence_mismatch");
            }
            storedTerminalEvidenceDigest = terminalEvidence.terminalEvidenceDigest;
          }
        }
      } else {
        throw controlError("schedule_control_legacy_run_reconciliation_required");
      }
      const released = authoritativeEffectState === "settled" && receiptOutcome !== "unknown";
      const nextExecutionState = released ? "released" : "reconcile_blocked";
      const lastErrorCode = released
        ? null
        : forcedErrorCode || (receiptOutcome === "unknown"
          ? "schedule_run_result_unknown"
          : "schedule_run_effect_reconcile_required");
      const intentResult = database.prepare(`
        UPDATE schedule_run_intents
        SET intent_version = intent_version + 1, intent_state = 'terminal_observed',
            observed_task_status = ?, last_error_code = ?, reconciled_at = ?, terminal_at = ?, updated_at = ?
        WHERE run_id = ? AND tenant_scope = ? AND intent_version = ? AND intent_state = 'submitted'
      `).run(
        taskStatus,
        lastErrorCode,
        now,
        now,
        now,
        safeRunId,
        safeTenant,
        expectedIntent,
      );
      if (intentResult.changes !== 1) throw controlError("schedule_control_run_execution_finalize_conflict");
      const executionResult = database.prepare(`
        UPDATE schedule_run_executions
        SET execution_version = execution_version + 1, execution_state = ?,
            observed_task_status = ?, last_error_code = ?,
            canonical_task_revision = ?, canonical_task_status = ?,
            effect_state = ?, effect_evidence_digest = ?, finalized_at = ?,
            result_receipt_digest = ?, canonical_terminal_evidence_digest = ?,
            lease_id = NULL, owner_digest = NULL, lease_expires_at = NULL,
            reconcile_blocked_at = CASE WHEN ? = 'reconcile_blocked' THEN ? ELSE NULL END,
            released_at = CASE WHEN ? = 'released' THEN ? ELSE NULL END,
            updated_at = ?
        WHERE run_id = ? AND tenant_scope = ? AND execution_version = ?
          AND execution_state = 'active'
          AND lease_id = ? AND owner_digest = ? AND fencing_token = ?
          AND task_lease_id = ? AND task_owner_digest = ? AND task_fencing_token = ?
      `).run(
        nextExecutionState,
        taskStatus,
        lastErrorCode,
        taskRevision,
        taskStatus,
        authoritativeEffectState,
        authoritativeEvidenceDigest,
        now,
        storedResultReceiptDigest,
        storedTerminalEvidenceDigest,
        nextExecutionState,
        now,
        nextExecutionState,
        now,
        now,
        safeRunId,
        safeTenant,
        expectedExecution,
        lease.leaseId,
        lease.ownerDigest,
        lease.fencingToken,
        lease.taskLeaseId,
        lease.taskOwnerDigest,
        lease.taskFencingToken,
      );
      if (executionResult.changes !== 1) throw controlError("schedule_control_run_execution_finalize_conflict");
      return Object.freeze({
        intent: rowToIntent(requireIntent(safeRunId, safeTenant)),
        execution: rowToRunExecution(readRunExecution(safeRunId, safeTenant)),
      });
    });
  }

  function renewRunExecution({
    tenantScope,
    runId,
    leaseId,
    ownerDigest,
    fencingToken,
    taskLeaseId,
    taskOwnerDigest,
    taskFencingToken,
    taskLeaseExpiresAt,
    leaseDurationMs = 30_000,
    now = new Date(),
  } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const lease = normalizeDualRunLeaseIdentity({
      leaseId,
      ownerDigest,
      fencingToken,
      taskLeaseId,
      taskOwnerDigest,
      taskFencingToken,
    });
    const safeRunId = token(runId, "runId");
    const safeNow = canonicalTimestamp(now, "now");
    const safeTaskLeaseExpiresAt = canonicalTimestamp(taskLeaseExpiresAt, "taskLeaseExpiresAt");
    if (safeTaskLeaseExpiresAt <= safeNow) return null;
    const duration = boundedInteger(leaseDurationMs, 1, 86_400_000, "leaseDurationMs");
    const expiresAt = cappedLeaseExpiry(safeNow, duration, safeTaskLeaseExpiresAt);
    const result = database.prepare(`
      UPDATE schedule_run_executions
      SET lease_expires_at = ?, task_lease_expires_at = ?, updated_at = ?
      WHERE run_id = ? AND tenant_scope = ? AND execution_state = 'active'
        AND lease_id = ? AND owner_digest = ? AND fencing_token = ?
        AND task_lease_id = ? AND task_owner_digest = ? AND task_fencing_token = ?
        AND lease_expires_at > ? AND task_lease_expires_at > ?
        AND task_lease_expires_at <= ?
    `).run(
      expiresAt,
      safeTaskLeaseExpiresAt,
      safeNow,
      safeRunId,
      safeTenant,
      lease.leaseId,
      lease.ownerDigest,
      lease.fencingToken,
      lease.taskLeaseId,
      lease.taskOwnerDigest,
      lease.taskFencingToken,
      safeNow,
      safeNow,
      safeTaskLeaseExpiresAt,
    );
    return result.changes === 1 ? rowToRunExecution(readRunExecution(safeRunId, safeTenant)) : null;
  }

  function releaseRunExecution({
    tenantScope,
    runId,
    leaseId,
    ownerDigest,
    fencingToken,
    taskFencingToken,
    taskStatus,
    releasedAt,
  } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const lease = normalizeRunLeaseIdentity({ leaseId, ownerDigest, fencingToken, taskFencingToken });
    const safeRunId = token(runId, "runId");
    const status = enumValue(taskStatus, TERMINAL_TASK_STATUSES, "schedule_control_task_status_invalid");
    const now = canonicalTimestamp(releasedAt, "releasedAt");
    const result = database.prepare(`
      UPDATE schedule_run_executions
      SET execution_version = execution_version + 1, execution_state = 'released',
          observed_task_status = ?, lease_id = NULL, owner_digest = NULL,
          lease_expires_at = NULL, released_at = ?, updated_at = ?
      WHERE run_id = ? AND tenant_scope = ? AND execution_state = 'active'
        AND execution_phase = 'pre_effect'
        AND lease_id = ? AND owner_digest = ? AND fencing_token = ? AND task_fencing_token = ?
        AND lease_expires_at > ?
    `).run(
      status,
      now,
      now,
      safeRunId,
      safeTenant,
      lease.leaseId,
      lease.ownerDigest,
      lease.fencingToken,
      lease.taskFencingToken,
      now,
    );
    if (result.changes !== 1) throw controlError("schedule_control_run_execution_fenced");
    return rowToRunExecution(readRunExecution(safeRunId, safeTenant));
  }

  function markRunExecutionReconcileBlocked({
    tenantScope,
    runId,
    leaseId,
    ownerDigest,
    fencingToken,
    taskFencingToken,
    errorCode,
    blockedAt,
  } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const lease = normalizeRunLeaseIdentity({ leaseId, ownerDigest, fencingToken, taskFencingToken });
    const safeRunId = token(runId, "runId");
    const safeError = token(errorCode, "errorCode", 120);
    const now = canonicalTimestamp(blockedAt, "blockedAt");
    const result = database.prepare(`
      UPDATE schedule_run_executions
      SET execution_version = execution_version + 1, execution_state = 'reconcile_blocked',
          last_error_code = ?, lease_id = NULL, owner_digest = NULL,
          lease_expires_at = NULL, reconcile_blocked_at = ?, updated_at = ?
      WHERE run_id = ? AND tenant_scope = ? AND execution_state = 'active'
        AND lease_id = ? AND owner_digest = ? AND fencing_token = ? AND task_fencing_token = ?
        AND lease_expires_at > ?
    `).run(
      safeError,
      now,
      now,
      safeRunId,
      safeTenant,
      lease.leaseId,
      lease.ownerDigest,
      lease.fencingToken,
      lease.taskFencingToken,
      now,
    );
    if (result.changes !== 1) throw controlError("schedule_control_run_execution_fenced");
    return rowToRunExecution(readRunExecution(safeRunId, safeTenant));
  }

  function getRunExecution(runId, { tenantScope } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const row = readRunExecution(token(runId, "runId"), safeTenant);
    return row ? rowToRunExecution(row) : null;
  }

  function readRunExecution(runId, tenantScope) {
    return database.prepare(`
      SELECT * FROM schedule_run_executions
      WHERE run_id = ? AND tenant_scope = ?
    `).get(runId, tenantScope) || null;
  }

  return { finalizeRunExecution, renewRunExecution, releaseRunExecution, markRunExecutionReconcileBlocked, getRunExecution, readRunExecution };
}
