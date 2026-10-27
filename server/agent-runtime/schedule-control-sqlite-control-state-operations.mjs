import { normalizeIdentity, ACTIVATION_STATES } from "./schedule-control-sqlite-operation-support.mjs";
import { positiveInteger, enumValue, canonicalTimestamp, transaction, controlError, token, boundedInteger, deepFreeze, digestCanonical } from "./schedule-control-sqlite-helpers.mjs";
import { SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3, SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V2 } from "./schedule-activation-snapshot.mjs";
import { rowToControl, rowToControlEvent, rowToActivationSnapshot } from "./schedule-control-sqlite-control-codecs.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createScheduleControlSqliteControlState({ database, getActivationSnapshot, now, resolveAgentActivationAuthority, resolveProcessingAuthority, resolveTaskExecutionDefinition, requireCurrentActivationGovernance }) {

  function pause({ tenantScope, employeeId, scheduleId, expectedControlVersion, pausedAt } = {}) {
    return transitionActivation({
      tenantScope,
      employeeId,
      scheduleId,
      expectedControlVersion,
      state: "paused",
      timestamp: pausedAt,
    });
  }

  function retire({ tenantScope, employeeId, scheduleId, expectedControlVersion, retiredAt } = {}) {
    return transitionActivation({
      tenantScope,
      employeeId,
      scheduleId,
      expectedControlVersion,
      state: "retired",
      timestamp: retiredAt,
    });
  }

  function transitionActivation({ tenantScope, employeeId, scheduleId, expectedControlVersion, state, timestamp }) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const expected = positiveInteger(expectedControlVersion, "expectedControlVersion");
    const safeState = enumValue(state, ACTIVATION_STATES, "schedule_control_activation_state_invalid");
    const now = canonicalTimestamp(timestamp, `${safeState}At`);
    return transaction(database, () => {
      const current = requireControl(identity);
      if (current.control_version !== expected) throw controlError("schedule_control_version_conflict");
      if (current.emergency_stop_active) throw controlError("schedule_control_emergency_stop_active");
      if (current.activation_state === "retired") throw controlError("schedule_control_retired");
      if (safeState === "paused" && current.activation_state !== "active") {
        throw controlError("schedule_control_activation_transition_invalid");
      }
      const retainActivation = safeState === "paused" && getActivationSnapshot(current.activation_snapshot_id, { tenantScope: identity.tenantScope })?.contractVersion === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3;
      database.prepare(`
        UPDATE schedule_controls
        SET control_version = control_version + 1,
            activation_version = activation_version + ?,
            activation_state = ?,
            scanner_fencing_token = scanner_fencing_token + 1,
            scanner_lease_id = NULL, scanner_owner_digest = NULL, scanner_lease_expires_at = NULL,
            updated_at = ?
        WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND control_version = ?
      `).run(retainActivation ? 0 : 1, safeState, now, identity.tenantScope, identity.employeeId, identity.scheduleId, expected);
      return rowToControl(readControlRow(identity));
    });
  }

  function getControl({ tenantScope, employeeId, scheduleId } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const row = readControlRow(identity);
    return row ? rowToControl(row) : null;
  }

  function listActiveSnapshotControls({ tenantScope, limit = 100 } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeLimit = boundedInteger(limit, 1, 500, "limit");
    return database.prepare(`
      SELECT tenant_scope, employee_id, schedule_id, control_version, activation_version,
        activation_state, activation_snapshot_id, activation_snapshot_digest
      FROM schedule_controls
      WHERE tenant_scope = ? AND activation_state = 'active' AND emergency_stop_active = 0
        AND activation_snapshot_id IS NOT NULL AND activation_snapshot_digest IS NOT NULL
      ORDER BY employee_id ASC, schedule_id ASC
      LIMIT ?
    `).all(safeTenant, safeLimit).map((row) => deepFreeze({
      tenantScope: row.tenant_scope,
      employeeId: row.employee_id,
      scheduleId: row.schedule_id,
      controlVersion: row.control_version,
      activationVersion: row.activation_version,
      activationState: row.activation_state,
      activationSnapshotId: row.activation_snapshot_id,
      activationSnapshotDigest: row.activation_snapshot_digest,
      effectiveActive: true,
    }));
  }

  function listControlEvents({ tenantScope, employeeId, scheduleId, limit = 100 } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const safeLimit = boundedInteger(limit, 1, 500, "limit");
    return database.prepare(`
      SELECT * FROM schedule_control_events
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
      ORDER BY event_at DESC, event_id DESC
      LIMIT ?
    `).all(identity.tenantScope, identity.employeeId, identity.scheduleId, safeLimit).map(rowToControlEvent);
  }

  function insertControlEvent({
    actorDisplayName,
    actorIdentitySource,
    actorNameStatus,
    actorPrincipalId,
    actorResolvedAt,
    controlVersion,
    eventAt,
    eventType,
    identity,
    reasonCode,
    safeReason,
  }) {
    const eventId = `schedule-control-event-${digestCanonical([
      "schedule-control-event.v1",
      identity.tenantScope,
      identity.employeeId,
      identity.scheduleId,
      controlVersion,
      eventType,
    ])}`;
    database.prepare(`
      INSERT INTO schedule_control_events (
        event_id, tenant_scope, employee_id, schedule_id, control_version,
        event_type, reason_code, safe_reason,
        actor_principal_id, actor_display_name, actor_name_status,
        actor_identity_source, actor_resolved_at, event_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      eventId,
      identity.tenantScope,
      identity.employeeId,
      identity.scheduleId,
      controlVersion,
      eventType,
      reasonCode,
      safeReason,
      actorPrincipalId,
      actorDisplayName,
      actorNameStatus,
      actorIdentitySource,
      actorResolvedAt,
      eventAt,
    );
  }

  function readControlRow(identity) {
    return database.prepare(`
      SELECT * FROM schedule_controls
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
    `).get(identity.tenantScope, identity.employeeId, identity.scheduleId) || null;
  }

  function requireNoPendingScheduleLedger(identity, errorCode) {
    const pendingIntent = database.prepare(`
      SELECT run_id FROM schedule_run_intents
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
        AND intent_state IN ('prepared', 'submitted', 'cancel_requested', 'reconcile_required')
      LIMIT 1
    `).get(identity.tenantScope, identity.employeeId, identity.scheduleId);
    const pendingExecution = database.prepare(`
      SELECT run_id FROM schedule_run_executions
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
        AND execution_state IN ('active', 'cancel_requested', 'reconcile_blocked')
      LIMIT 1
    `).get(identity.tenantScope, identity.employeeId, identity.scheduleId);
    const pendingCancellation = database.prepare(`
      SELECT cancel_id FROM schedule_cancel_outbox
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
        AND reconcile_state != 'settled'
      LIMIT 1
    `).get(identity.tenantScope, identity.employeeId, identity.scheduleId);
    if (pendingIntent || pendingExecution || pendingCancellation) throw controlError(errorCode);
  }

  function requireActiveSnapshotRow(control) {
    if (!control.activation_snapshot_id || !control.activation_snapshot_digest) {
      throw controlError("schedule_control_activation_snapshot_required");
    }
    const row = database.prepare(`
      SELECT * FROM schedule_activation_snapshots
      WHERE snapshot_id = ? AND tenant_scope = ?
    `).get(control.activation_snapshot_id, control.tenant_scope);
    const stored = row ? rowToActivationSnapshot(row) : null;
    if (!stored || ![SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V2, SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3].includes(stored.snapshot.contractVersion) ||
      stored.snapshotDigest !== control.activation_snapshot_digest ||
      stored.snapshot.activationVersion !== control.activation_version ||
      stored.snapshot.employeeId !== control.employee_id || stored.snapshot.scheduleId !== control.schedule_id) {
      throw controlError("schedule_control_activation_snapshot_binding_mismatch");
    }
    if (typeof now !== "function" ||
        (stored.snapshot.contractVersion === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3
          ? typeof resolveAgentActivationAuthority !== "function" : typeof resolveProcessingAuthority !== "function") ||
      typeof resolveTaskExecutionDefinition !== "function") {
      throw controlError("schedule_control_activation_authority_unavailable");
    }
    requireCurrentActivationGovernance(stored.snapshot, canonicalTimestamp(now(), "now"));
    return stored;
  }

  function requireControl(identity) {
    const row = readControlRow(identity);
    if (!row) throw controlError("schedule_control_not_found");
    return row;
  }

  return { pause, retire, transitionActivation, getControl, listActiveSnapshotControls, listControlEvents, insertControlEvent, readControlRow, requireNoPendingScheduleLedger, requireActiveSnapshotRow, requireControl };
}
