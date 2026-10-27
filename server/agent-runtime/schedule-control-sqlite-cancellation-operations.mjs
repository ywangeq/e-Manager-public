import { token, positiveInteger, nonNegativeInteger, enumValue, digest, controlError, canonicalTimestamp, transaction, boundedInteger, digestCanonical } from "./schedule-control-sqlite-helpers.mjs";
import { CANCEL_CANONICAL_TASK_STATUSES, CANCEL_EFFECT_STATES, CANCEL_RECONCILE_STATES } from "./schedule-control-sqlite-operation-support.mjs";
import { requireCancelCanonicalEvidence, isCancellationTerminalStatus, rowToCancelOutbox } from "./schedule-control-sqlite-cancellation-support.mjs";
import { rowToIntent } from "./schedule-control-sqlite-intent-support.mjs";
import { rowToRunExecution } from "./schedule-control-sqlite-execution-support.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createScheduleControlSqliteCancellation({ database, requireIntent, readRunExecution }) {

  function recordCancelDispatch({
    tenantScope,
    cancelId,
    runId,
    emergencyStopVersion,
    expectedOutboxVersion,
    canonicalTaskRevision,
    canonicalTaskStatus,
    effectState,
    effectEvidenceDigest,
    dispatchedAt,
  } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeCancelId = token(cancelId, "cancelId");
    const safeRunId = token(runId, "runId");
    const stopGeneration = positiveInteger(emergencyStopVersion, "emergencyStopVersion");
    const expected = positiveInteger(expectedOutboxVersion, "expectedOutboxVersion");
    const taskRevision = nonNegativeInteger(canonicalTaskRevision, "canonicalTaskRevision");
    const taskStatus = enumValue(canonicalTaskStatus, CANCEL_CANONICAL_TASK_STATUSES, "schedule_control_task_status_invalid");
    const safeEffectState = enumValue(effectState, CANCEL_EFFECT_STATES, "schedule_control_cancel_effect_state_invalid");
    const evidenceDigest = digest(effectEvidenceDigest, "effectEvidenceDigest");
    requireCancelCanonicalEvidence({ effectState: safeEffectState, taskRevision, taskStatus });
    if (safeEffectState === "safe_terminal" && !isCancellationTerminalStatus(taskStatus)) {
      throw controlError("schedule_control_cancel_terminal_evidence_invalid");
    }
    const now = canonicalTimestamp(dispatchedAt, "dispatchedAt");
    return transaction(database, () => {
      const result = database.prepare(`
        UPDATE schedule_cancel_outbox
        SET outbox_version = outbox_version + 1,
            outbox_state = 'dispatched',
            canonical_task_revision = ?, canonical_task_status = ?,
            effect_state = ?, effect_evidence_digest = ?,
            dispatched_at = ?, updated_at = ?
        WHERE cancel_id = ? AND tenant_scope = ? AND run_id = ?
          AND emergency_stop_version = ?
          AND outbox_version = ? AND outbox_state = 'pending'
          AND reconcile_state = 'pending'
      `).run(
        taskRevision,
        taskStatus,
        safeEffectState,
        evidenceDigest,
        now,
        now,
        safeCancelId,
        safeTenant,
        safeRunId,
        stopGeneration,
        expected,
      );
      if (result.changes !== 1) throw controlError("schedule_control_cancel_outbox_conflict");
      return rowToCancelOutbox(requireCancelOutbox(safeCancelId, safeTenant));
    });
  }

  function observeCancellationOutcome({
    tenantScope,
    cancelId,
    runId,
    emergencyStopVersion,
    expectedOutboxVersion,
    expectedIntentVersion,
    expectedExecutionVersion = null,
    canonicalTaskRevision,
    canonicalTaskStatus,
    effectState,
    effectEvidenceDigest,
    reconciledAt,
  } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeCancelId = token(cancelId, "cancelId");
    const safeRunId = token(runId, "runId");
    const stopGeneration = positiveInteger(emergencyStopVersion, "emergencyStopVersion");
    const expectedOutbox = positiveInteger(expectedOutboxVersion, "expectedOutboxVersion");
    const expectedIntent = positiveInteger(expectedIntentVersion, "expectedIntentVersion");
    const expectedExecution = expectedExecutionVersion === null
      ? null
      : positiveInteger(expectedExecutionVersion, "expectedExecutionVersion");
    const taskRevision = nonNegativeInteger(canonicalTaskRevision, "canonicalTaskRevision");
    const taskStatus = enumValue(canonicalTaskStatus, CANCEL_CANONICAL_TASK_STATUSES, "schedule_control_task_status_invalid");
    const safeEffectState = enumValue(effectState, CANCEL_EFFECT_STATES, "schedule_control_cancel_effect_state_invalid");
    const evidenceDigest = digest(effectEvidenceDigest, "effectEvidenceDigest");
    const now = canonicalTimestamp(reconciledAt, "reconciledAt");
    requireCancelCanonicalEvidence({ effectState: safeEffectState, taskRevision, taskStatus });
    if (safeEffectState === "safe_terminal" && !isCancellationTerminalStatus(taskStatus)) {
      throw controlError("schedule_control_cancel_terminal_evidence_invalid");
    }
    return transaction(database, () => {
      const outbox = requireCancelOutbox(safeCancelId, safeTenant);
      if (outbox.run_id !== safeRunId || outbox.emergency_stop_version !== stopGeneration ||
        outbox.outbox_version !== expectedOutbox || outbox.outbox_state !== "dispatched" ||
        outbox.reconcile_state !== "pending" || outbox.canonical_task_revision !== taskRevision ||
        outbox.canonical_task_status !== taskStatus || outbox.effect_state !== safeEffectState ||
        outbox.effect_evidence_digest !== evidenceDigest) {
        throw controlError("schedule_control_cancel_outbox_conflict");
      }
      const intent = requireIntent(safeRunId, safeTenant);
      if (intent.intent_version !== expectedIntent || intent.employee_id !== outbox.employee_id ||
        intent.schedule_id !== outbox.schedule_id || intent.activation_version !== outbox.activation_version ||
        intent.expected_trigger_id !== outbox.expected_trigger_id ||
        (intent.execution_task_id || intent.expected_execution_task_id) !== outbox.execution_task_id) {
        throw controlError("schedule_control_cancel_intent_conflict");
      }
      const execution = readRunExecution(safeRunId, safeTenant);
      if ((execution && expectedExecution === null) || (!execution && expectedExecution !== null) ||
        (execution && execution.execution_version !== expectedExecution)) {
        throw controlError("schedule_control_cancel_execution_conflict");
      }

      if (safeEffectState === "safe_terminal") {
        if (!["cancel_requested", "skipped_emergency_stop"].includes(intent.intent_state)) {
          throw controlError("schedule_control_cancel_intent_conflict");
        }
        const intentResult = database.prepare(`
          UPDATE schedule_run_intents
          SET intent_version = intent_version + 1, intent_state = 'terminal_observed',
              observed_task_status = ?, reconciled_at = ?, terminal_at = ?, updated_at = ?
          WHERE run_id = ? AND tenant_scope = ? AND intent_version = ?
            AND intent_state IN ('cancel_requested', 'skipped_emergency_stop')
        `).run(taskStatus, now, now, now, safeRunId, safeTenant, expectedIntent);
        if (intentResult.changes !== 1) throw controlError("schedule_control_cancel_intent_conflict");
        if (execution && execution.execution_state !== "reconcile_blocked") {
          const executionResult = database.prepare(`
            UPDATE schedule_run_executions
            SET execution_version = execution_version + 1, execution_state = 'released',
                observed_task_status = ?, lease_id = NULL, owner_digest = NULL,
                lease_expires_at = NULL, released_at = ?, updated_at = ?
            WHERE run_id = ? AND tenant_scope = ? AND execution_version = ?
              AND execution_state = 'cancel_requested'
          `).run(taskStatus, now, now, safeRunId, safeTenant, expectedExecution);
          if (executionResult.changes !== 1) throw controlError("schedule_control_cancel_execution_conflict");
        }
      } else {
        if (intent.intent_state !== "cancel_requested") {
          throw controlError("schedule_control_cancel_intent_conflict");
        }
        const intentResult = database.prepare(`
          UPDATE schedule_run_intents
          SET intent_version = intent_version + 1, intent_state = 'cancel_requested',
              observed_task_status = ?, last_error_code = 'schedule_cancel_effect_reconcile_required',
              reconciled_at = ?, updated_at = ?
          WHERE run_id = ? AND tenant_scope = ? AND intent_version = ?
            AND intent_state = 'cancel_requested'
        `).run(taskStatus, now, now, safeRunId, safeTenant, expectedIntent);
        if (intentResult.changes !== 1) throw controlError("schedule_control_cancel_intent_conflict");
        if (execution) {
          const executionResult = database.prepare(`
            UPDATE schedule_run_executions
            SET execution_version = execution_version + 1, execution_state = 'reconcile_blocked',
                observed_task_status = ?, last_error_code = 'schedule_cancel_effect_reconcile_required',
                fencing_token = fencing_token + 1,
                lease_id = NULL, owner_digest = NULL, lease_expires_at = NULL,
                reconcile_blocked_at = ?, updated_at = ?
            WHERE run_id = ? AND tenant_scope = ? AND execution_version = ?
              AND execution_state IN ('cancel_requested', 'reconcile_blocked')
          `).run(taskStatus, now, now, safeRunId, safeTenant, expectedExecution);
          if (executionResult.changes !== 1) throw controlError("schedule_control_cancel_execution_conflict");
        }
      }

      const reconcileState = safeEffectState === "safe_terminal" ? "settled" : "reconcile_required";
      const outboxResult = database.prepare(`
        UPDATE schedule_cancel_outbox
        SET outbox_version = outbox_version + 1, reconcile_state = ?, reconciled_at = ?, updated_at = ?
        WHERE cancel_id = ? AND tenant_scope = ? AND run_id = ?
          AND emergency_stop_version = ? AND outbox_version = ?
          AND outbox_state = 'dispatched' AND reconcile_state = 'pending'
      `).run(
        reconcileState,
        now,
        now,
        safeCancelId,
        safeTenant,
        safeRunId,
        stopGeneration,
        expectedOutbox,
      );
      if (outboxResult.changes !== 1) throw controlError("schedule_control_cancel_outbox_conflict");
      return Object.freeze({
        intent: rowToIntent(requireIntent(safeRunId, safeTenant)),
        execution: readRunExecution(safeRunId, safeTenant)
          ? rowToRunExecution(readRunExecution(safeRunId, safeTenant))
          : null,
        outbox: rowToCancelOutbox(requireCancelOutbox(safeCancelId, safeTenant)),
      });
    });
  }

  function markCancelDispatched({ tenantScope, cancelId, expectedOutboxVersion, dispatchedAt } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeCancelId = token(cancelId, "cancelId");
    const expected = positiveInteger(expectedOutboxVersion, "expectedOutboxVersion");
    const now = canonicalTimestamp(dispatchedAt, "dispatchedAt");
    const result = database.prepare(`
      UPDATE schedule_cancel_outbox
      SET outbox_version = outbox_version + 1, outbox_state = 'dispatched',
          reconcile_state = 'reconcile_required', effect_state = 'reconcile_required',
          dispatched_at = ?, reconciled_at = ?, updated_at = ?
      WHERE cancel_id = ? AND tenant_scope = ? AND outbox_version = ? AND outbox_state = 'pending'
    `).run(now, now, now, safeCancelId, safeTenant, expected);
    if (result.changes !== 1) throw controlError("schedule_control_cancel_outbox_conflict");
    return rowToCancelOutbox(requireCancelOutbox(safeCancelId, safeTenant));
  }

  function listCancelOutbox({
    tenantScope,
    employeeId = null,
    scheduleId = null,
    emergencyStopVersion = null,
    state = "pending",
    reconcileState = null,
    limit = 100,
  } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeEmployee = employeeId === null ? null : token(employeeId, "employeeId");
    const safeSchedule = scheduleId === null ? null : token(scheduleId, "scheduleId");
    const safeStopGeneration = emergencyStopVersion === null
      ? null
      : nonNegativeInteger(emergencyStopVersion, "emergencyStopVersion");
    const safeState = enumValue(state, new Set(["pending", "dispatched"]), "schedule_control_cancel_outbox_state_invalid");
    const safeReconcileState = reconcileState === null
      ? null
      : enumValue(reconcileState, CANCEL_RECONCILE_STATES, "schedule_control_cancel_reconcile_state_invalid");
    const safeLimit = boundedInteger(limit, 1, 500, "limit");
    return database.prepare(`
      SELECT * FROM schedule_cancel_outbox
      WHERE tenant_scope = ?
        AND (? IS NULL OR employee_id = ?)
        AND (? IS NULL OR schedule_id = ?)
        AND (? IS NULL OR emergency_stop_version = ?)
        AND outbox_state = ?
        AND (? IS NULL OR reconcile_state = ?)
      ORDER BY created_at ASC, cancel_id ASC
      LIMIT ?
    `).all(
      safeTenant,
      safeEmployee,
      safeEmployee,
      safeSchedule,
      safeSchedule,
      safeStopGeneration,
      safeStopGeneration,
      safeState,
      safeReconcileState,
      safeReconcileState,
      safeLimit,
    ).map(rowToCancelOutbox);
  }

  function insertCancelOutbox({
    activationVersion,
    emergencyStopVersion,
    expectedTriggerId,
    identity,
    reasonCode,
    runId,
    taskId,
    now,
  }) {
    const cancelId = `schedule-cancel-${digestCanonical([
      identity.tenantScope,
      identity.employeeId,
      identity.scheduleId,
      taskId,
      emergencyStopVersion,
    ])}`;
    database.prepare(`
      INSERT INTO schedule_cancel_outbox (
        cancel_id, outbox_version, tenant_scope, employee_id, schedule_id,
        run_id, execution_task_id, emergency_stop_version, activation_version,
        expected_trigger_id, reason_code, outbox_state, reconcile_state,
        created_at, updated_at
      ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', ?, ?)
      ON CONFLICT(cancel_id) DO NOTHING
    `).run(
      cancelId,
      identity.tenantScope,
      identity.employeeId,
      identity.scheduleId,
      runId,
      taskId,
      emergencyStopVersion,
      activationVersion,
      expectedTriggerId,
      reasonCode,
      now,
      now,
    );
  }

  function requireCancelOutbox(cancelId, tenantScope = null) {
    const row = tenantScope === null
      ? database.prepare("SELECT * FROM schedule_cancel_outbox WHERE cancel_id = ?").get(cancelId)
      : database.prepare("SELECT * FROM schedule_cancel_outbox WHERE cancel_id = ? AND tenant_scope = ?").get(cancelId, tenantScope);
    if (!row) throw controlError("schedule_control_cancel_outbox_not_found");
    return row;
  }

  return { recordCancelDispatch, observeCancellationOutcome, markCancelDispatched, listCancelOutbox, insertCancelOutbox, requireCancelOutbox };
}
