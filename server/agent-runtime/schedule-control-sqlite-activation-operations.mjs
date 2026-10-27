import { normalizeIdentity, controlBindingMatches } from "./schedule-control-sqlite-operation-support.mjs";
import { nonNegativeInteger, canonicalTimestamp, transaction, controlError, positiveInteger, token, digest, deepFreeze } from "./schedule-control-sqlite-helpers.mjs";
import { normalizeControlBinding, rowToControl, requireSameControlBinding, rowToActivationSnapshot } from "./schedule-control-sqlite-control-codecs.mjs";
import { normalizeRunnableScheduleActivationSnapshot, SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3, SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V2, projectRunnableGovernedScheduleFromActivationSnapshot } from "./schedule-activation-snapshot.mjs";
import { isDeepStrictEqual } from "node:util";

// One injected connection; original transaction and fencing bodies are retained.
export function createScheduleControlSqliteActivation({ database, readControlRow, requireNoPendingScheduleLedger, now, resolveAgentActivationAuthority, resolveProcessingAuthority, resolveTaskExecutionDefinition, requireCurrentActivationGovernance, requireIntent }) {

  function initializeRegisteredControl({
    tenantScope,
    employeeId,
    scheduleId,
    expectedControlVersion = 0,
    registrationVersion,
    scheduleVersion,
    schedulePolicyDigest,
    executionContractDigest,
    maxConcurrentRuns,
    overlapWindowMinutes,
    initializedAt,
  } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const expected = nonNegativeInteger(expectedControlVersion, "expectedControlVersion");
    const binding = normalizeControlBinding({
      executionContractDigest,
      maxConcurrentRuns,
      overlapWindowMinutes,
      registrationVersion,
      schedulePolicyDigest,
      scheduleVersion,
    });
    const now = canonicalTimestamp(initializedAt, "initializedAt");
    return transaction(database, () => {
      const current = readControlRow(identity);
      if (current) {
        if (current.control_version !== expected) throw controlError("schedule_control_version_conflict");
        if (controlBindingMatches(current, binding)) return rowToControl(current);
        if (current.emergency_stop_active) throw controlError("schedule_control_emergency_stop_active");
        if (current.activation_state !== "registered" && current.activation_state !== "paused") {
          throw controlError("schedule_control_registration_transition_invalid");
        }
        requireNoPendingScheduleLedger(identity, "schedule_control_registration_reconcile_pending");
        database.prepare(`
          UPDATE schedule_controls
          SET control_version = control_version + 1,
              activation_state = 'registered',
              registration_version = ?, schedule_version = ?,
              schedule_policy_digest = ?, execution_contract_digest = ?,
              max_concurrent_runs = ?, overlap_window_minutes = ?,
              activation_snapshot_id = NULL, activation_snapshot_digest = NULL,
              activated_at = NULL, cursor_after = NULL,
              scanner_fencing_token = scanner_fencing_token + 1,
              scanner_lease_id = NULL, scanner_owner_digest = NULL, scanner_lease_expires_at = NULL,
              next_scan_at = NULL, updated_at = ?
          WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND control_version = ?
        `).run(
          binding.registrationVersion,
          binding.scheduleVersion,
          binding.schedulePolicyDigest,
          binding.executionContractDigest,
          binding.maxConcurrentRuns,
          binding.overlapWindowMinutes,
          now,
          identity.tenantScope,
          identity.employeeId,
          identity.scheduleId,
          expected,
        );
        return rowToControl(readControlRow(identity));
      }
      if (expected !== 0) throw controlError("schedule_control_version_conflict");
      database.prepare(`
        INSERT INTO schedule_controls (
          tenant_scope, employee_id, schedule_id,
          control_version, activation_version, activation_state,
          registration_version, schedule_version, schedule_policy_digest, execution_contract_digest,
          max_concurrent_runs, overlap_window_minutes,
          activated_at, cursor_after, next_scan_at,
          emergency_stop_active, emergency_stop_version,
          scanner_fencing_token, created_at, updated_at
        ) VALUES (?, ?, ?, 1, 0, 'registered', ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 0, 0, 0, ?, ?)
      `).run(
        identity.tenantScope,
        identity.employeeId,
        identity.scheduleId,
        binding.registrationVersion,
        binding.scheduleVersion,
        binding.schedulePolicyDigest,
        binding.executionContractDigest,
        binding.maxConcurrentRuns,
        binding.overlapWindowMinutes,
        now,
        now,
      );
      return rowToControl(readControlRow(identity));
    });
  }

  function activate({
    activationSnapshot,
    expectedControlVersion,
  } = {}) {
    const snapshot = normalizeRunnableScheduleActivationSnapshot(activationSnapshot);
    const identity = normalizeIdentity(snapshot);
    const expected = positiveInteger(expectedControlVersion, "expectedControlVersion");
    const binding = normalizeControlBinding({
      executionContractDigest: snapshot.executionContractDigest,
      maxConcurrentRuns: snapshot.maxConcurrentRuns,
      overlapWindowMinutes: snapshot.overlapWindowMinutes,
      registrationVersion: snapshot.registrationVersion,
      schedulePolicyDigest: snapshot.schedulePolicyDigest,
      scheduleVersion: snapshot.scheduleVersion,
    });
    return transaction(database, () => {
      if (typeof now !== "function" ||
        (snapshot.contractVersion === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3
          ? typeof resolveAgentActivationAuthority !== "function" : typeof resolveProcessingAuthority !== "function") ||
        typeof resolveTaskExecutionDefinition !== "function") {
        throw controlError("schedule_control_activation_authority_unavailable");
      }
      const activationTime = canonicalTimestamp(now(), "now");
      if (snapshot.createdAt > activationTime) {
        throw controlError("schedule_control_activation_snapshot_from_future");
      }
      const current = readControlRow(identity);
      if (!current) throw controlError("schedule_control_activation_registration_required");
      if (current.control_version !== expected) throw controlError("schedule_control_version_conflict");
      if (current.activation_state === "retired") throw controlError("schedule_control_retired");
      if (current.activation_state !== "registered" && current.activation_state !== "paused") {
        throw controlError("schedule_control_activation_transition_invalid");
      }
      if (current.emergency_stop_active) throw controlError("schedule_control_emergency_stop_active");
      const nextActivationVersion = current.activation_version + 1;
      if (snapshot.activationVersion !== nextActivationVersion || snapshot.snapshotVersion !== nextActivationVersion) {
        throw controlError("schedule_control_activation_snapshot_version_conflict");
      }
      try {
        requireSameControlBinding(current, binding);
      } catch {
        throw controlError("schedule_control_activation_snapshot_registration_stale");
      }
      requireNoPendingScheduleLedger(identity, "schedule_control_activation_reconcile_pending");
      requireCurrentActivationGovernance(snapshot, activationTime, true);
      const storedSnapshot = saveActivationSnapshotInTransaction(snapshot);
      database.prepare(`
          UPDATE schedule_controls
          SET control_version = control_version + 1,
              activation_version = activation_version + 1,
              activation_state = 'active',
              activation_snapshot_id = ?, activation_snapshot_digest = ?,
              registration_version = ?, schedule_version = ?,
              schedule_policy_digest = ?, execution_contract_digest = ?,
              max_concurrent_runs = ?, overlap_window_minutes = ?,
              activated_at = ?, cursor_after = ?,
              scanner_fencing_token = scanner_fencing_token + 1,
              scanner_lease_id = NULL, scanner_owner_digest = NULL, scanner_lease_expires_at = NULL,
              next_scan_at = NULL,
              updated_at = ?
          WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND control_version = ?
      `).run(
          storedSnapshot.snapshotId,
          snapshot.snapshotDigest,
          binding.registrationVersion,
          binding.scheduleVersion,
          binding.schedulePolicyDigest,
          binding.executionContractDigest,
          binding.maxConcurrentRuns,
          binding.overlapWindowMinutes,
          activationTime,
          activationTime,
          activationTime,
          identity.tenantScope,
          identity.employeeId,
          identity.scheduleId,
          expected,
      );
      return rowToControl(readControlRow(identity));
    });
  }

  function getActivationSnapshot(snapshotId, { tenantScope } = {}) {
    const safeSnapshotId = token(snapshotId, "snapshotId");
    const safeTenantScope = token(tenantScope, "tenantScope");
    const row = database.prepare(`
      SELECT * FROM schedule_activation_snapshots
      WHERE snapshot_id = ? AND tenant_scope = ?
    `).get(safeSnapshotId, safeTenantScope);
    return row ? rowToActivationSnapshot(row).snapshot : null;
  }

  function resolveActiveActivationSnapshot({
    runId,
    tenantScope,
    employeeId,
    scheduleId,
    activationVersion,
    activationSnapshotId,
    activationSnapshotDigest,
  } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const expectedActivationVersion = positiveInteger(activationVersion, "activationVersion");
    const expectedSnapshotId = token(activationSnapshotId, "activationSnapshotId");
    const expectedSnapshotDigest = digest(activationSnapshotDigest, "activationSnapshotDigest");
    const control = readControlRow(identity);
    const run = runId ? requireIntent(token(runId, "runId"), identity.tenantScope) : null;
    const manual = run?.manual_request_digest && run.employee_id === identity.employeeId && run.schedule_id === identity.scheduleId &&
      run.activation_snapshot_digest === expectedSnapshotDigest;
    if (!control || !(control.activation_state === "active" || (manual && control.activation_state === "paused")) || control.emergency_stop_active === 1 ||
      control.activation_version !== expectedActivationVersion ||
      control.activation_snapshot_id !== expectedSnapshotId ||
      control.activation_snapshot_digest !== expectedSnapshotDigest) {
      throw controlError("schedule_control_activation_snapshot_not_active");
    }
    const row = database.prepare(`
      SELECT * FROM schedule_activation_snapshots
      WHERE snapshot_id = ? AND tenant_scope = ?
    `).get(expectedSnapshotId, identity.tenantScope);
    if (!row) throw controlError("schedule_control_activation_snapshot_not_found");
    const stored = rowToActivationSnapshot(row);
    const snapshot = stored.snapshot;
    if (![SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V2, SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3].includes(snapshot.contractVersion) ||
      stored.snapshotDigest !== expectedSnapshotDigest || snapshot.activationVersion !== expectedActivationVersion ||
      snapshot.tenantScope !== identity.tenantScope || snapshot.employeeId !== identity.employeeId ||
      snapshot.scheduleId !== identity.scheduleId || snapshot.registrationVersion !== control.registration_version ||
      snapshot.scheduleVersion !== control.schedule_version || snapshot.schedulePolicyDigest !== control.schedule_policy_digest ||
      snapshot.executionContractDigest !== control.execution_contract_digest) {
      throw controlError("schedule_control_activation_snapshot_binding_mismatch");
    }
    if (typeof now !== "function" ||
        (snapshot.contractVersion === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3
          ? typeof resolveAgentActivationAuthority !== "function" : typeof resolveProcessingAuthority !== "function") ||
      typeof resolveTaskExecutionDefinition !== "function") {
      throw controlError("schedule_control_activation_authority_unavailable");
    }
    requireCurrentActivationGovernance(snapshot, canonicalTimestamp(now(), "now"));
    return deepFreeze({
      snapshot,
      governedSchedule: projectRunnableGovernedScheduleFromActivationSnapshot(snapshot),
    });
  }

  function saveActivationSnapshotInTransaction(snapshotValue) {
    const snapshot = normalizeRunnableScheduleActivationSnapshot(snapshotValue);
    const snapshotId = `schedule_activation_snapshot_${snapshot.snapshotDigest}`;
    const serialized = JSON.stringify(snapshot);
    const existingGeneration = database.prepare(`
      SELECT snapshot_id FROM schedule_activation_snapshots
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND activation_version = ?
    `).get(snapshot.tenantScope, snapshot.employeeId, snapshot.scheduleId, snapshot.activationVersion);
    if (existingGeneration && existingGeneration.snapshot_id !== snapshotId) {
      throw controlError("schedule_control_activation_snapshot_conflict");
    }
    const existing = database.prepare(`
      SELECT * FROM schedule_activation_snapshots
      WHERE snapshot_id = ? AND tenant_scope = ?
    `).get(snapshotId, snapshot.tenantScope);
    if (existing) {
      const stored = rowToActivationSnapshot(existing);
      if (stored.snapshotDigest !== snapshot.snapshotDigest || !isDeepStrictEqual(stored.snapshot, snapshot)) {
        throw controlError("schedule_control_activation_snapshot_conflict");
      }
      return stored;
    }
    database.prepare(`
      INSERT INTO schedule_activation_snapshots (
        snapshot_id, snapshot_version, snapshot_digest,
        tenant_scope, employee_id, schedule_id, activation_version,
        registration_version, schedule_version, snapshot_json, created_at,
        snapshot_contract_version, acceptance_candidate_digest,
        acceptance_revision_digest, acceptance_proof_digest, processing_authority_digest
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      snapshotId,
      snapshot.snapshotVersion,
      snapshot.snapshotDigest,
      snapshot.tenantScope,
      snapshot.employeeId,
      snapshot.scheduleId,
      snapshot.activationVersion,
      snapshot.registrationVersion,
      snapshot.scheduleVersion,
      serialized,
      snapshot.createdAt,
      snapshot.contractVersion,
      snapshot.approval?.acceptanceCandidateDigest ?? null,
      snapshot.approval?.acceptanceRevisionDigest ?? null,
      snapshot.approval?.proofDigest ?? null,
      snapshot.processingAuthorityDigest ?? null,
    );
    return rowToActivationSnapshot(database.prepare(`
      SELECT * FROM schedule_activation_snapshots
      WHERE snapshot_id = ? AND tenant_scope = ?
    `).get(snapshotId, snapshot.tenantScope));
  }

  return { initializeRegisteredControl, activate, getActivationSnapshot, resolveActiveActivationSnapshot, saveActivationSnapshotInTransaction };
}
