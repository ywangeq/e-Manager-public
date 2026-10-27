import { normalizeIdentity } from "./schedule-control-sqlite-operation-support.mjs";
import { positiveInteger, token, canonicalTimestamp, transaction, controlError } from "./schedule-control-sqlite-helpers.mjs";
import { normalizeControlAudit, rowToControl } from "./schedule-control-sqlite-control-codecs.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createScheduleControlSqliteEmergency({ database, requireControl, listCancelOutbox, insertControlEvent, insertCancelOutbox, readControlRow, requireNoPendingScheduleLedger }) {

  function emergencyStop({
    tenantScope,
    employeeId,
    scheduleId,
    expectedControlVersion,
    reasonCode,
    safeReason,
    actor,
    stoppedAt,
  } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const expected = positiveInteger(expectedControlVersion, "expectedControlVersion");
    const safeReasonCode = token(reasonCode, "reasonCode", 120);
    const audit = normalizeControlAudit({ actor, safeReason });
    const now = canonicalTimestamp(stoppedAt, "stoppedAt");
    return transaction(database, () => {
      const current = requireControl(identity);
      if (current.control_version !== expected) throw controlError("schedule_control_version_conflict");
      if (current.activation_state !== "registered" && current.activation_state !== "active" &&
        current.activation_state !== "paused") {
        throw controlError("schedule_control_emergency_stop_transition_invalid");
      }
      if (current.emergency_stop_active) {
        return Object.freeze({
          control: rowToControl(current),
          cancelOutbox: listCancelOutbox({
            ...identity,
            emergencyStopVersion: current.emergency_stop_version,
          }),
        });
      }
      const stopGeneration = current.emergency_stop_version + 1;
      database.prepare(`
        UPDATE schedule_controls
        SET control_version = control_version + 1,
            activation_version = CASE WHEN activation_state = 'active' THEN activation_version + 1 ELSE activation_version END,
            activation_state = CASE WHEN activation_state = 'active' THEN 'paused' ELSE activation_state END,
            emergency_stop_active = 1,
            emergency_stop_version = emergency_stop_version + 1,
            emergency_stop_reason_code = ?, emergency_stopped_at = ?,
            scanner_fencing_token = scanner_fencing_token + 1,
            scanner_lease_id = NULL, scanner_owner_digest = NULL, scanner_lease_expires_at = NULL,
            next_scan_at = NULL,
            updated_at = ?
        WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND control_version = ?
      `).run(safeReasonCode, now, now, identity.tenantScope, identity.employeeId, identity.scheduleId, expected);

      insertControlEvent({
        ...audit,
        controlVersion: expected + 1,
        eventAt: now,
        eventType: "emergency_stop_engaged",
        identity,
        reasonCode: safeReasonCode,
      });

      database.prepare(`
        UPDATE schedule_run_executions
        SET execution_version = execution_version + 1,
            execution_state = 'cancel_requested',
            fencing_token = fencing_token + 1,
            lease_id = NULL, owner_digest = NULL, lease_expires_at = NULL,
            last_error_code = 'schedule_emergency_stop', updated_at = ?
        WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
          AND execution_state = 'active'
      `).run(now, identity.tenantScope, identity.employeeId, identity.scheduleId);

      const pending = database.prepare(`
        SELECT * FROM schedule_run_intents
        WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
          AND intent_state IN ('prepared', 'reconcile_required', 'submitted', 'cancel_requested')
        ORDER BY scheduled_for ASC, run_id ASC
      `).all(identity.tenantScope, identity.employeeId, identity.scheduleId);
      for (const intent of pending) {
        const targetTaskId = intent.execution_task_id || intent.expected_execution_task_id;
        const nextState = intent.execution_task_id ? "cancel_requested" : "skipped_emergency_stop";
        database.prepare(`
          UPDATE schedule_run_intents
          SET intent_version = intent_version + 1, intent_state = ?,
              last_error_code = 'schedule_emergency_stop', reconciled_at = ?, updated_at = ?
          WHERE run_id = ?
        `).run(nextState, now, now, intent.run_id);
        insertCancelOutbox({
          activationVersion: intent.activation_version,
          emergencyStopVersion: stopGeneration,
          expectedTriggerId: intent.expected_trigger_id,
          identity,
          reasonCode: safeReasonCode,
          runId: intent.run_id,
          taskId: targetTaskId,
          now,
        });
      }
      return Object.freeze({
        control: rowToControl(readControlRow(identity)),
        cancelOutbox: listCancelOutbox({ ...identity, emergencyStopVersion: stopGeneration }),
      });
    });
  }

  function clearEmergencyStop({
    tenantScope,
    employeeId,
    scheduleId,
    expectedControlVersion,
    reasonCode,
    safeReason,
    actor,
    clearedAt,
  } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const expected = positiveInteger(expectedControlVersion, "expectedControlVersion");
    const safeReasonCode = token(reasonCode, "reasonCode", 120);
    const audit = normalizeControlAudit({ actor, safeReason });
    const now = canonicalTimestamp(clearedAt, "clearedAt");
    return transaction(database, () => {
      const current = requireControl(identity);
      if (current.control_version !== expected) throw controlError("schedule_control_version_conflict");
      if (current.activation_state !== "registered" && current.activation_state !== "paused") {
        throw controlError("schedule_control_emergency_stop_transition_invalid");
      }
      requireNoPendingScheduleLedger(identity, "schedule_control_cancellation_reconcile_pending");
      if (!current.emergency_stop_active) return rowToControl(current);
      database.prepare(`
        UPDATE schedule_controls
        SET control_version = control_version + 1,
            emergency_stop_active = 0,
            emergency_stop_version = emergency_stop_version + 1,
            emergency_stop_reason_code = NULL, emergency_stopped_at = NULL,
            scanner_fencing_token = scanner_fencing_token + 1,
            scanner_lease_id = NULL, scanner_owner_digest = NULL, scanner_lease_expires_at = NULL,
            next_scan_at = NULL,
            updated_at = ?
        WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND control_version = ?
      `).run(now, identity.tenantScope, identity.employeeId, identity.scheduleId, expected);
      insertControlEvent({
        ...audit,
        controlVersion: expected + 1,
        eventAt: now,
        eventType: "emergency_stop_cleared",
        identity,
        reasonCode: safeReasonCode,
      });
      return rowToControl(readControlRow(identity));
    });
  }

  return { emergencyStop, clearEmergencyStop };
}
