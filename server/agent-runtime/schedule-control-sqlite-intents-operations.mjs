import { controlError, digest, positiveInteger, transaction, canonicalTimestamp, token, enumValue, boundedInteger, deepFreeze } from "./schedule-control-sqlite-helpers.mjs";
import { normalizeIdentity, INCOMPLETE_INTENT_STATES, OBSERVABLE_TASK_STATUSES, TERMINAL_TASK_STATUSES } from "./schedule-control-sqlite-operation-support.mjs";
import { SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3 } from "./schedule-activation-snapshot.mjs";
import { rowToIntent, deterministicIntentIds } from "./schedule-control-sqlite-intent-support.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createScheduleControlSqliteIntents({ runConfigurations, database, authorizeManualRun, now, requireControl, requireActiveSnapshotRow, getActivationSnapshot, resolveRunConfiguration, readControlRow }) {

  function getRunConfiguration({ tenantScope, runId } = {}) {
    const intent = getIntent(runId, { tenantScope });
    if (!intent) return null;
    if (!runConfigurations) {
      const exists = database.prepare("SELECT 1 FROM schedule_run_configurations WHERE tenant_scope=? AND run_id=?").get(tenantScope, runId);
      if (exists) throw controlError("schedule_run_configuration_key_unavailable");
      return null;
    }
    return runConfigurations.read(intent);
  }

  // Internal ingress: the composition supplies RBAC and a principal-scoped request
  // digest. The server clock, not the caller, defines the first accepted date.
  function prepareManualIntent({ tenantScope, employeeId, scheduleId, expectedControlVersion, requestDigest, actor } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const manualRequestDigest = digest(requestDigest, "requestDigest");
    const expected = positiveInteger(expectedControlVersion, "expectedControlVersion");
    if (typeof authorizeManualRun !== "function" || typeof now !== "function") throw controlError("schedule_manual_authority_unavailable");
    return transaction(database, () => {
      const allowed = authorizeManualRun({ ...identity, actor, requestDigest: manualRequestDigest });
      if (allowed !== true) throw controlError("schedule_manual_forbidden");
      const control = requireControl(identity);
      if (!["active", "paused"].includes(control.activation_state) || control.emergency_stop_active) throw controlError("schedule_manual_control_blocked");
      const snapshot = requireActiveSnapshotRow(control).snapshot;
      if (snapshot.contractVersion !== SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3) throw controlError("schedule_manual_agent_required");
      const existing = database.prepare("SELECT * FROM schedule_run_intents WHERE tenant_scope=? AND employee_id=? AND schedule_id=? AND manual_request_digest=?")
        .get(identity.tenantScope, identity.employeeId, identity.scheduleId, manualRequestDigest);
      if (existing) {
        if (existing.activation_snapshot_digest !== control.activation_snapshot_digest || existing.schedule_version !== control.schedule_version) throw controlError("schedule_manual_idempotency_conflict");
        return rowToIntent(existing);
      }
      if (control.control_version !== expected) throw controlError("schedule_control_version_conflict");
      const acceptedAt = canonicalTimestamp(now(), "now");
      return prepareIntentInTransaction({ control, identity, scheduledFor: acceptedAt, scannerFencingToken: null, manualRequestDigest, now: acceptedAt });
    });
  }

  function markSubmitted({ tenantScope, runId, expectedIntentVersion, executionTaskId, submittedAt } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeRunId = token(runId, "runId");
    const expected = positiveInteger(expectedIntentVersion, "expectedIntentVersion");
    const taskId = token(executionTaskId, "executionTaskId");
    const now = canonicalTimestamp(submittedAt, "submittedAt");
    return transaction(database, () => {
      const current = requireIntent(safeRunId, safeTenant);
      if (current.intent_version !== expected) throw controlError("schedule_control_intent_version_conflict");
      requireCurrentIntentDispatchGovernance(current);
      if (current.expected_execution_task_id !== taskId) throw controlError("schedule_control_execution_task_binding_mismatch");
      if (!["prepared", "reconcile_required"].includes(current.intent_state)) {
        throw controlError("schedule_control_intent_transition_invalid");
      }
      database.prepare(`
        UPDATE schedule_run_intents
        SET intent_version = intent_version + 1, intent_state = 'submitted',
            execution_task_id = ?, submitted_at = COALESCE(submitted_at, ?),
            last_error_code = NULL, updated_at = ?
        WHERE run_id = ? AND tenant_scope = ? AND intent_version = ?
      `).run(taskId, now, now, safeRunId, safeTenant, expected);
      return rowToIntent(requireIntent(safeRunId, safeTenant));
    });
  }

  function revalidateSubmittedIntent({ tenantScope, runId, expectedIntentVersion, executionTaskId } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeRunId = token(runId, "runId");
    const expected = positiveInteger(expectedIntentVersion, "expectedIntentVersion");
    const taskId = token(executionTaskId, "executionTaskId");
    return transaction(database, () => {
      const current = requireIntent(safeRunId, safeTenant);
      if (current.intent_version !== expected) throw controlError("schedule_control_intent_version_conflict");
      if (current.intent_state !== "submitted") throw controlError("schedule_control_intent_transition_invalid");
      if (current.expected_execution_task_id !== taskId || current.execution_task_id !== taskId) {
        throw controlError("schedule_control_execution_task_binding_mismatch");
      }
      requireCurrentIntentDispatchGovernance(current);
      return rowToIntent(current);
    });
  }

  function markReconcileRequired({ tenantScope, runId, expectedIntentVersion, errorCode, reconciledAt } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeRunId = token(runId, "runId");
    const expected = positiveInteger(expectedIntentVersion, "expectedIntentVersion");
    const safeError = token(errorCode, "errorCode", 120);
    const now = canonicalTimestamp(reconciledAt, "reconciledAt");
    const current = requireIntent(safeRunId, safeTenant);
    if (current.intent_version !== expected) throw controlError("schedule_control_intent_version_conflict");
    if (!INCOMPLETE_INTENT_STATES.has(current.intent_state)) throw controlError("schedule_control_intent_transition_invalid");
    const result = database.prepare(`
      UPDATE schedule_run_intents
      SET intent_version = intent_version + 1, intent_state = 'reconcile_required',
          last_error_code = ?, reconciled_at = ?, updated_at = ?
      WHERE run_id = ? AND tenant_scope = ? AND intent_version = ?
    `).run(safeError, now, now, safeRunId, safeTenant, expected);
    if (result.changes !== 1) throw controlError("schedule_control_intent_version_conflict");
    return rowToIntent(requireIntent(safeRunId, safeTenant));
  }

  function observeExecutionTask({ tenantScope, runId, expectedIntentVersion, taskStatus, observedAt } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeRunId = token(runId, "runId");
    const expected = positiveInteger(expectedIntentVersion, "expectedIntentVersion");
    const status = enumValue(taskStatus, OBSERVABLE_TASK_STATUSES, "schedule_control_task_status_invalid");
    const now = canonicalTimestamp(observedAt, "observedAt");
    return transaction(database, () => {
      const current = requireIntent(safeRunId, safeTenant);
      if (current.intent_version !== expected) throw controlError("schedule_control_intent_version_conflict");
      if (!current.execution_task_id) throw controlError("schedule_control_execution_task_not_bound");
      const intentState = TERMINAL_TASK_STATUSES.has(status)
        ? "terminal_observed"
        : current.intent_state === "cancel_requested" ? "cancel_requested" : "submitted";
      const terminalAt = TERMINAL_TASK_STATUSES.has(status) ? now : null;
      const result = database.prepare(`
        UPDATE schedule_run_intents
        SET intent_version = intent_version + 1, intent_state = ?, observed_task_status = ?,
            reconciled_at = ?, terminal_at = ?, updated_at = ?
        WHERE run_id = ? AND tenant_scope = ? AND intent_version = ?
      `).run(intentState, status, now, terminalAt, now, safeRunId, safeTenant, expected);
      if (result.changes !== 1) throw controlError("schedule_control_intent_version_conflict");
      if (TERMINAL_TASK_STATUSES.has(status)) {
        database.prepare(`
          UPDATE schedule_run_executions
          SET execution_version = execution_version + 1,
              execution_state = CASE
                WHEN execution_state = 'reconcile_blocked' THEN execution_state
                WHEN execution_phase = 'effect_dispatch_prepared' THEN 'reconcile_blocked'
                ELSE 'released'
              END,
              observed_task_status = ?,
              last_error_code = CASE
                WHEN execution_phase = 'effect_dispatch_prepared' THEN 'schedule_run_effect_evidence_required'
                ELSE last_error_code
              END,
              lease_id = CASE WHEN execution_state = 'reconcile_blocked' THEN lease_id ELSE NULL END,
              owner_digest = CASE WHEN execution_state = 'reconcile_blocked' THEN owner_digest ELSE NULL END,
              lease_expires_at = CASE WHEN execution_state = 'reconcile_blocked' THEN lease_expires_at ELSE NULL END,
              reconcile_blocked_at = CASE
                WHEN execution_phase = 'effect_dispatch_prepared' THEN ?
                ELSE reconcile_blocked_at
              END,
              released_at = CASE
                WHEN execution_state = 'reconcile_blocked' OR execution_phase = 'effect_dispatch_prepared' THEN released_at
                ELSE ?
              END,
              updated_at = ?
          WHERE run_id = ? AND tenant_scope = ?
            AND execution_state IN ('active', 'cancel_requested', 'reconcile_blocked')
        `).run(status, now, now, now, safeRunId, safeTenant);
      }
      return rowToIntent(requireIntent(safeRunId, safeTenant));
    });
  }

  function getIntent(runId, { tenantScope } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const row = database.prepare(
      "SELECT * FROM schedule_run_intents WHERE run_id = ? AND tenant_scope = ?",
    ).get(token(runId, "runId"), safeTenant);
    return row ? rowToIntent(row) : null;
  }

  function listIncompleteIntents({ tenantScope, employeeId = null, scheduleId = null, limit = 100 } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeEmployee = employeeId === null ? null : token(employeeId, "employeeId");
    const safeSchedule = scheduleId === null ? null : token(scheduleId, "scheduleId");
    const safeLimit = boundedInteger(limit, 1, 500, "limit");
    return database.prepare(`
      SELECT * FROM schedule_run_intents
      WHERE tenant_scope = ?
        AND (? IS NULL OR employee_id = ?)
        AND (? IS NULL OR schedule_id = ?)
        AND intent_state IN ('prepared', 'reconcile_required', 'submitted', 'cancel_requested')
      ORDER BY scheduled_for ASC, run_id ASC
      LIMIT ?
    `).all(safeTenant, safeEmployee, safeEmployee, safeSchedule, safeSchedule, safeLimit).map(rowToIntent);
  }

  function listRunIntents({ tenantScope, employeeId, scheduleId, beforeScheduledFor = null, limit = 50 } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const before = beforeScheduledFor === null ? null : canonicalTimestamp(beforeScheduledFor, "beforeScheduledFor");
    const safeLimit = boundedInteger(limit, 1, 100, "limit");
    return database.prepare(`
      SELECT * FROM schedule_run_intents
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
        AND (? IS NULL OR scheduled_for < ?)
      ORDER BY scheduled_for DESC, run_id DESC
      LIMIT ?
    `).all(
      identity.tenantScope,
      identity.employeeId,
      identity.scheduleId,
      before,
      before,
      safeLimit,
    ).map(rowToIntent);
  }

  function summarizeRuns({ tenantScope, employeeId, scheduleId } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const intents = Object.fromEntries(database.prepare(`
      SELECT intent_state AS state, COUNT(*) AS count
      FROM schedule_run_intents
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
      GROUP BY intent_state
    `).all(identity.tenantScope, identity.employeeId, identity.scheduleId)
      .map((row) => [row.state, Number(row.count)]));
    const executions = Object.fromEntries(database.prepare(`
      SELECT execution_state AS state, COUNT(*) AS count
      FROM schedule_run_executions
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
      GROUP BY execution_state
    `).all(identity.tenantScope, identity.employeeId, identity.scheduleId)
      .map((row) => [row.state, Number(row.count)]));
    return deepFreeze({ intents, executions });
  }

  function prepareIntentInTransaction({ control, identity, scheduledFor, scannerFencingToken, manualRequestDigest, now }) {
    if (!control.activation_snapshot_id || !control.activation_snapshot_digest) {
      throw controlError("schedule_control_activation_snapshot_required");
    }
    const ids = deterministicIntentIds(identity, scheduledFor, manualRequestDigest);
    const existing = database.prepare(`
      SELECT * FROM schedule_run_intents
      WHERE run_id = ? AND tenant_scope = ?
    `).get(ids.runId, identity.tenantScope);
    if (existing) {
      const normalized = rowToIntent(existing);
      if (normalized.runId !== ids.runId || normalized.activationVersion !== control.activation_version ||
        normalized.activationSnapshotId !== control.activation_snapshot_id ||
        normalized.activationSnapshotDigest !== control.activation_snapshot_digest ||
        normalized.scheduleVersion !== control.schedule_version || normalized.schedulePolicyDigest !== control.schedule_policy_digest ||
        normalized.executionContractDigest !== control.execution_contract_digest) {
        throw controlError("schedule_control_slot_idempotency_conflict");
      }
      return normalized;
    }
    const overlapOutcome = "admitted";
    const state = "prepared";
    database.prepare(`
      INSERT INTO schedule_run_intents (
        run_id, intent_version, tenant_scope, employee_id, schedule_id,
        activation_version, activation_snapshot_id, activation_snapshot_digest,
        schedule_version, schedule_policy_digest, execution_contract_digest,
        scheduled_for, expected_trigger_id, expected_execution_task_id,
        intent_state, overlap_outcome, scanner_fencing_token,
        prepared_at, created_at, updated_at, manual_request_digest
      ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ids.runId,
      identity.tenantScope,
      identity.employeeId,
      identity.scheduleId,
      control.activation_version,
      control.activation_snapshot_id,
      control.activation_snapshot_digest,
      control.schedule_version,
      control.schedule_policy_digest,
      control.execution_contract_digest,
      scheduledFor,
      ids.triggerId,
      ids.executionTaskId,
      state,
      overlapOutcome,
      scannerFencingToken,
      now,
      now,
      now,
      manualRequestDigest ?? null,
    );
    const prepared = rowToIntent(requireIntent(ids.runId));
    const activationSnapshot = getActivationSnapshot(prepared.activationSnapshotId, { tenantScope: prepared.tenantScope });
    if (activationSnapshot.contractVersion === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3) {
      if (!resolveRunConfiguration) throw controlError("schedule_run_configuration_unavailable");
      const configuration = resolveRunConfiguration({ intent: prepared, activationSnapshot });
      if (!configuration || configuration instanceof Promise) throw controlError("schedule_run_configuration_unavailable");
      if (configuration.taskModelBinding?.taskId !== activationSnapshot.taskDefinitionId) throw controlError("schedule_run_configuration_task_mismatch");
      runConfigurations.seal(prepared, configuration);
    }
    return prepared;
  }

  function requireCurrentIntentDispatchGovernance(intent) {
    const control = readControlRow({
      tenantScope: intent.tenant_scope,
      employeeId: intent.employee_id,
      scheduleId: intent.schedule_id,
    });
    if (!control || !(control.activation_state === "active" || (intent.manual_request_digest && control.activation_state === "paused")) || control.emergency_stop_active === 1 ||
      control.activation_version !== intent.activation_version || control.schedule_version !== intent.schedule_version ||
      control.activation_snapshot_id !== intent.activation_snapshot_id ||
      control.activation_snapshot_digest !== intent.activation_snapshot_digest ||
      control.schedule_policy_digest !== intent.schedule_policy_digest ||
      control.execution_contract_digest !== intent.execution_contract_digest) {
      throw controlError("schedule_control_intent_governance_changed");
    }
    try {
      requireActiveSnapshotRow(control);
    } catch {
      throw controlError("schedule_control_intent_governance_changed");
    }
    return control;
  }

  function requireIntent(runId, tenantScope = null) {
    const row = tenantScope === null
      ? database.prepare("SELECT * FROM schedule_run_intents WHERE run_id = ?").get(runId)
      : database.prepare("SELECT * FROM schedule_run_intents WHERE run_id = ? AND tenant_scope = ?").get(runId, tenantScope);
    if (!row) throw controlError("schedule_control_intent_not_found");
    return row;
  }

  return { getRunConfiguration, prepareManualIntent, markSubmitted, revalidateSubmittedIntent, markReconcileRequired, observeExecutionTask, getIntent, listIncompleteIntents, listRunIntents, summarizeRuns, prepareIntentInTransaction, requireCurrentIntentDispatchGovernance, requireIntent };
}
