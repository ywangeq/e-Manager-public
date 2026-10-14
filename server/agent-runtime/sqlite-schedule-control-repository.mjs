import { initializeDatabase } from "./schedule-control-sqlite-schema.mjs";
import { transaction, requireExactObject, requiredDatabasePath, token, safeLine, digest, canonicalTimestamp, liveTaskLeaseExpiry, cappedLeaseExpiry, positiveInteger, nonNegativeInteger, boundedInteger, enumValue, digestCanonical, deepFreeze, controlError } from "./schedule-control-sqlite-helpers.mjs";
import { createScheduleRunConfigurationStore, SCHEDULE_RUN_CONFIGURATION_TABLE_SQL } from "./schedule-run-configuration.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION,
  SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V2,
  SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3,
  normalizeScheduleActivationSnapshotV3,
  normalizeRunnableScheduleActivationSnapshot,
  projectRunnableGovernedScheduleFromActivationSnapshot,
  normalizeScheduleActivationSnapshot,
  normalizeScheduleActivationSnapshotV2,
} from "./schedule-activation-snapshot.mjs";
import {
  SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION,
  SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION_V2,
  normalizeScheduleBusinessOwnerAcceptanceRevision,
  normalizeScheduleBusinessOwnerAcceptanceRevisionV2,
  projectScheduleBusinessOwnerAcceptanceProofV2,
} from "./schedule-business-owner-acceptance.mjs";
import { normalizeScheduleResultProcessingAuthority } from "./schedule-result-processing-contract.mjs";
import { normalizeScheduleTaskExecutionDefinitionV2, normalizeScheduleAgentTaskDefinition } from "./schedule-task-execution-definition.mjs";
import { scheduleTriggerSlotDigest } from "./schedule-trigger-service.mjs";

const SCHEDULE_CONTROL_REPOSITORY_CONTRACT_VERSION = "schedule-control-repository.v1";
const SCHEDULE_RUN_TERMINAL_EVIDENCE_CONTRACT_VERSION = "schedule-run-terminal-evidence.v1";
const ACTIVATION_STATES = new Set(["active", "paused", "registered", "retired"]);
const TERMINAL_TASK_STATUSES = new Set(["blocked", "canceled", "completed", "failed", "lost", "rejected", "timed_out"]);
const OBSERVABLE_TASK_STATUSES = new Set([...TERMINAL_TASK_STATUSES, "queued", "running", "waiting"]);
const INCOMPLETE_INTENT_STATES = new Set(["prepared", "reconcile_required", "submitted"]);
const RUN_EXECUTION_STATES = new Set([
  "active",
  "cancel_requested",
  "reconcile_blocked",
  "released",
  "skipped_admission",
]);
const CANCEL_RECONCILE_STATES = new Set(["pending", "reconcile_required", "settled"]);
const CANCEL_EFFECT_STATES = new Set(["safe_terminal", "reconcile_required"]);
const CANCEL_CANONICAL_TASK_STATUSES = new Set([...OBSERVABLE_TASK_STATUSES, "pre_canceled"]);
const RUN_EXECUTION_PHASES = new Set(["pre_effect", "effect_dispatch_prepared"]);
const RUN_RESULT_RECEIPT_REQUIREMENTS = new Set(["required", "legacy_unknown", "legacy_not_required"]);
const RUN_RECEIPT_EFFECT_STATES = new Set(["settled", "reconcile_required"]);
const RUN_RESULT_OUTCOMES = new Set(["parsed_result", "parse_failed", "no_result_safe", "unknown"]);
const RUN_RESULT_RECEIPT_FIELDS = new Set([
  "activationSnapshotDigest", "activationSnapshotId", "executionTaskId", "expectedExecutionVersion",
  "expectedIntentVersion", "fencingToken", "leaseId", "operationReceiptEvidenceDigest", "outcome",
  "ownerDigest", "receiptEffectState", "recordedAt", "resultEvidenceDigest", "runId", "taskFencingToken",
  "taskLeaseId", "taskOwnerDigest", "tenantScope",
]);
const RUN_RESULT_RECEIPT_ADOPTION_FIELDS = new Set([
  "expectedExecutionVersion", "expectedIntentVersion", "runId", "tenantScope",
]);
const INTERNAL_PROCESSING_OUTCOME_FIELDS = new Set([
  "binding", "contractVersion", "evidenceBoundary", "outcome",
]);
const INTERNAL_PROCESSING_BINDING_FIELDS = new Set([
  "activationSnapshotDigest", "activationSnapshotId", "activationVersion", "alertContractDigest",
  "canonicalTaskId", "contractVersion", "employeeId", "ingestEvidenceDigest", "ingestRef",
  "processingAuthorityDigest", "providerAttemptEvidenceDigest", "resultContractDigest",
  "retentionDefinitionDigest", "runId", "runLeaseBindingDigest", "scheduleId", "scheduledFor",
  "tenantScope", "triggerId",
]);
const INTERNAL_PROCESSING_EVIDENCE_FIELDS = new Set([
  "contractVersion", "processedAt", "processingEvidenceDigest", "resultEvidenceDigest",
  "safeFailureCode", "state",
]);

function createSqliteScheduleControlRepository({
  databasePath,
  now,
  resolveProcessingAuthority,
  resolveTaskExecutionDefinition,
  resolveResultProcessingOutcome,
  resolveAgentActivationAuthority,
  resolveAgentTerminalEvidence,
  runConfigurationEncryption,
  resolveRunConfiguration,
  authorizeManualRun,
} = {}) {
  if (resolveAgentActivationAuthority !== undefined && typeof resolveAgentActivationAuthority !== "function") {
    throw new TypeError("resolveAgentActivationAuthority must be a function");
  }
  if (resolveAgentTerminalEvidence !== undefined && typeof resolveAgentTerminalEvidence !== "function") {
    throw new TypeError("resolveAgentTerminalEvidence must be a function");
  }
  if (resolveRunConfiguration !== undefined && (typeof resolveRunConfiguration !== "function" || !runConfigurationEncryption)) {
    throw new TypeError("run configuration resolver requires encryption authority");
  }
  const safeDatabasePath = requiredDatabasePath(databasePath);
  if (now !== undefined && typeof now !== "function") throw new TypeError("now must be a function");
  if (resolveProcessingAuthority !== undefined && typeof resolveProcessingAuthority !== "function") {
    throw new TypeError("resolveProcessingAuthority must be a function");
  }
  if (resolveTaskExecutionDefinition !== undefined && typeof resolveTaskExecutionDefinition !== "function") {
    throw new TypeError("resolveTaskExecutionDefinition must be a function");
  }
  if (resolveResultProcessingOutcome !== undefined && typeof resolveResultProcessingOutcome !== "function") {
    throw new TypeError("resolveResultProcessingOutcome must be a function");
  }
  if (safeDatabasePath !== ":memory:") fs.mkdirSync(path.dirname(safeDatabasePath), { recursive: true });
  const database = new DatabaseSync(safeDatabasePath);
  let runConfigurations;
  try {
    runConfigurations = runConfigurationEncryption
      ? createScheduleRunConfigurationStore({ ...runConfigurationEncryption, database }) : null;
    initializeDatabase(database);
  } catch (error) {
    database.close();
    throw error;
  }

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

  function claimScannerLease({ tenantScope, employeeId, scheduleId, ownerDigest, leaseDurationMs = 30_000, now = new Date() } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const safeOwnerDigest = digest(ownerDigest, "ownerDigest");
    const safeNow = canonicalTimestamp(now, "now");
    const duration = boundedInteger(leaseDurationMs, 1, 86_400_000, "leaseDurationMs");
    const expiresAt = new Date(Date.parse(safeNow) + duration).toISOString();
    return transaction(database, () => {
      const current = requireControl(identity);
      if (current.activation_state !== "active" || current.emergency_stop_active) return null;
      requireActiveSnapshotRow(current);
      if (current.scanner_lease_expires_at && current.scanner_lease_expires_at > safeNow) return null;
      const leaseId = `schedule-scan-lease-${crypto.randomUUID()}`;
      database.prepare(`
        UPDATE schedule_controls
        SET scanner_fencing_token = scanner_fencing_token + 1,
            scanner_lease_id = ?, scanner_owner_digest = ?, scanner_lease_expires_at = ?, updated_at = ?
        WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
          AND activation_state = 'active' AND emergency_stop_active = 0
          AND activation_snapshot_id IS NOT NULL AND activation_snapshot_digest IS NOT NULL
          AND (scanner_lease_expires_at IS NULL OR scanner_lease_expires_at <= ?)
      `).run(
        leaseId,
        safeOwnerDigest,
        expiresAt,
        safeNow,
        identity.tenantScope,
        identity.employeeId,
        identity.scheduleId,
        safeNow,
      );
      const claimed = readControlRow(identity);
      if (claimed.scanner_lease_id !== leaseId) return null;
      return rowToScannerLease(claimed);
    });
  }

  function renewScannerLease({ tenantScope, employeeId, scheduleId, leaseId, ownerDigest, fencingToken, leaseDurationMs = 30_000, now = new Date() } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const lease = normalizeLeaseIdentity({ leaseId, ownerDigest, fencingToken });
    const safeNow = canonicalTimestamp(now, "now");
    const duration = boundedInteger(leaseDurationMs, 1, 86_400_000, "leaseDurationMs");
    const expiresAt = new Date(Date.parse(safeNow) + duration).toISOString();
    const result = database.prepare(`
      UPDATE schedule_controls
      SET scanner_lease_expires_at = ?, updated_at = ?
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
        AND activation_state = 'active' AND emergency_stop_active = 0
        AND activation_snapshot_id IS NOT NULL AND activation_snapshot_digest IS NOT NULL
        AND scanner_lease_id = ? AND scanner_owner_digest = ? AND scanner_fencing_token = ?
        AND scanner_lease_expires_at > ?
    `).run(
      expiresAt,
      safeNow,
      identity.tenantScope,
      identity.employeeId,
      identity.scheduleId,
      lease.leaseId,
      lease.ownerDigest,
      lease.fencingToken,
      safeNow,
    );
    return result.changes === 1 ? rowToScannerLease(readControlRow(identity)) : null;
  }

  function releaseScannerLease({ tenantScope, employeeId, scheduleId, leaseId, ownerDigest, fencingToken, releasedAt } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const lease = normalizeLeaseIdentity({ leaseId, ownerDigest, fencingToken });
    const now = canonicalTimestamp(releasedAt, "releasedAt");
    const result = database.prepare(`
      UPDATE schedule_controls
      SET scanner_lease_id = NULL, scanner_owner_digest = NULL, scanner_lease_expires_at = NULL, updated_at = ?
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
        AND scanner_lease_id = ? AND scanner_owner_digest = ? AND scanner_fencing_token = ?
    `).run(
      now,
      identity.tenantScope,
      identity.employeeId,
      identity.scheduleId,
      lease.leaseId,
      lease.ownerDigest,
      lease.fencingToken,
    );
    return result.changes === 1;
  }

  function commitCursorAndPrepareIntent({
    tenantScope,
    employeeId,
    scheduleId,
    leaseId,
    ownerDigest,
    fencingToken,
    expectedCursorAfter,
    throughInclusive,
    scheduledFor = null,
    committedAt,
  } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const lease = normalizeLeaseIdentity({ leaseId, ownerDigest, fencingToken });
    const expectedCursor = canonicalTimestamp(expectedCursorAfter, "expectedCursorAfter");
    const through = canonicalTimestamp(throughInclusive, "throughInclusive");
    const now = canonicalTimestamp(committedAt, "committedAt");
    if (through < expectedCursor) throw controlError("schedule_control_cursor_not_monotonic");
    if (through > now) throw controlError("schedule_control_cursor_in_future");
    const slot = scheduledFor === null ? null : canonicalTimestamp(scheduledFor, "scheduledFor");
    if (slot && (slot <= expectedCursor || slot > through)) throw controlError("schedule_control_slot_outside_cursor_window");
    return transaction(database, () => {
      const current = requireControl(identity);
      requireCurrentScannerLease(current, lease, now);
      requireActiveSnapshotRow(current);
      if (current.cursor_after !== expectedCursor) throw controlError("schedule_control_cursor_conflict");
      let intent = null;
      if (slot) {
        intent = prepareIntentInTransaction({
          control: current,
          identity,
          scheduledFor: slot,
          scannerFencingToken: lease.fencingToken,
          now,
        });
      }
      const updated = database.prepare(`
        UPDATE schedule_controls
        SET cursor_after = ?, updated_at = ?
        WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
          AND cursor_after = ?
          AND activation_state = 'active' AND emergency_stop_active = 0
          AND scanner_lease_id = ? AND scanner_owner_digest = ? AND scanner_fencing_token = ?
          AND scanner_lease_expires_at > ?
      `).run(
        through,
        now,
        identity.tenantScope,
        identity.employeeId,
        identity.scheduleId,
        expectedCursor,
        lease.leaseId,
        lease.ownerDigest,
        lease.fencingToken,
        now,
      );
      if (updated.changes !== 1) throw controlError("schedule_control_scanner_fenced");
      return Object.freeze({ control: rowToControl(readControlRow(identity)), intent });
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

  function claimRunExecution({
    tenantScope,
    employeeId,
    scheduleId,
    runId,
    executionTaskId,
    expectedIntentVersion,
    activationVersion,
    taskLeaseId,
    taskOwnerDigest,
    taskFencingToken,
    taskLeaseExpiresAt,
    runOwnerDigest,
    leaseDurationMs = 30_000,
    now = new Date(),
  } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const safeRunId = token(runId, "runId");
    const taskId = token(executionTaskId, "executionTaskId");
    const expectedVersion = positiveInteger(expectedIntentVersion, "expectedIntentVersion");
    const expectedActivation = positiveInteger(activationVersion, "activationVersion");
    const safeTaskLeaseId = token(taskLeaseId, "taskLeaseId");
    const safeTaskOwnerDigest = digest(taskOwnerDigest, "taskOwnerDigest");
    const safeTaskFencingToken = positiveInteger(taskFencingToken, "taskFencingToken");
    const safeRunOwnerDigest = digest(runOwnerDigest, "runOwnerDigest");
    const safeNow = canonicalTimestamp(now, "now");
    const safeTaskLeaseExpiresAt = liveTaskLeaseExpiry(taskLeaseExpiresAt, safeNow);
    const duration = boundedInteger(leaseDurationMs, 1, 86_400_000, "leaseDurationMs");
    const leaseExpiresAt = cappedLeaseExpiry(safeNow, duration, safeTaskLeaseExpiresAt);
    return transaction(database, () => {
      const control = requireControl(identity);
      const intent = requireIntent(safeRunId, identity.tenantScope);
      requireRunExecutionClaim({
        activationVersion: expectedActivation,
        control,
        executionTaskId: taskId,
        expectedIntentVersion: expectedVersion,
        identity,
        intent,
      });
      const existing = readRunExecution(safeRunId, identity.tenantScope);
      if (existing) {
        requireSameRunExecution(existing, {
          activationVersion: expectedActivation,
          executionTaskId: taskId,
          identity,
          taskFencingToken: safeTaskFencingToken,
          taskLeaseId: safeTaskLeaseId,
          taskLeaseExpiresAt: safeTaskLeaseExpiresAt,
          taskOwnerDigest: safeTaskOwnerDigest,
          runOwnerDigest: safeRunOwnerDigest,
        });
        return rowToRunExecution(existing);
      }
      const windowEnd = intent.scheduled_for;
      const windowStart = new Date(
        Date.parse(windowEnd) - control.overlap_window_minutes * 60_000,
      ).toISOString();
      const activeCount = Number(database.prepare(`
        SELECT COUNT(*) AS count
        FROM schedule_run_executions
        WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
          AND execution_state IN ('active', 'cancel_requested')
      `).get(identity.tenantScope, identity.employeeId, identity.scheduleId).count);
      let admissionOutcome = "admitted";
      if (activeCount >= control.max_concurrent_runs) {
        admissionOutcome = "skipped_max_concurrency";
      } else if (control.overlap_window_minutes > 0) {
        const overlapping = database.prepare(`
          SELECT run_id
          FROM schedule_run_executions
          WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
            AND execution_state IN ('active', 'cancel_requested', 'reconcile_blocked')
            AND window_start < ? AND ? < window_end
          LIMIT 1
        `).get(
          identity.tenantScope,
          identity.employeeId,
          identity.scheduleId,
          windowEnd,
          windowStart,
        );
        if (overlapping) admissionOutcome = "skipped_overlap_window";
      }
      const admitted = admissionOutcome === "admitted";
      const leaseId = admitted ? `schedule-run-lease-${crypto.randomUUID()}` : null;
      database.prepare(`
        INSERT INTO schedule_run_executions (
          run_id, execution_version, tenant_scope, employee_id, schedule_id,
          execution_task_id, activation_version, window_start, window_end,
          execution_state, execution_phase, admission_outcome,
          lease_id, owner_digest, fencing_token, lease_expires_at,
          task_lease_id, task_owner_digest, task_fencing_token, task_lease_expires_at,
          result_receipt_requirement,
          claimed_at, released_at, updated_at
        ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'required', ?, ?, ?)
      `).run(
        safeRunId,
        identity.tenantScope,
        identity.employeeId,
        identity.scheduleId,
        taskId,
        expectedActivation,
        windowStart,
        windowEnd,
        admitted ? "active" : "skipped_admission",
        "pre_effect",
        admissionOutcome,
        leaseId,
        admitted ? safeRunOwnerDigest : null,
        admitted ? 1 : 0,
        admitted ? leaseExpiresAt : null,
        safeTaskLeaseId,
        safeTaskOwnerDigest,
        safeTaskFencingToken,
        safeTaskLeaseExpiresAt,
        safeNow,
        admitted ? null : safeNow,
        safeNow,
      );
      return rowToRunExecution(readRunExecution(safeRunId, identity.tenantScope));
    });
  }

  function rebindPreEffectRunExecution({
    tenantScope,
    employeeId,
    scheduleId,
    runId,
    executionTaskId,
    expectedIntentVersion,
    expectedExecutionVersion,
    activationVersion,
    taskLeaseId,
    taskOwnerDigest,
    taskFencingToken,
    taskLeaseExpiresAt,
    runOwnerDigest,
    leaseDurationMs = 30_000,
    now = new Date(),
  } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const safeRunId = token(runId, "runId");
    const taskId = token(executionTaskId, "executionTaskId");
    const expectedIntent = positiveInteger(expectedIntentVersion, "expectedIntentVersion");
    const expectedExecution = positiveInteger(expectedExecutionVersion, "expectedExecutionVersion");
    const expectedActivation = positiveInteger(activationVersion, "activationVersion");
    const safeTaskLeaseId = token(taskLeaseId, "taskLeaseId");
    const safeTaskOwnerDigest = digest(taskOwnerDigest, "taskOwnerDigest");
    const safeTaskFencingToken = positiveInteger(taskFencingToken, "taskFencingToken");
    const safeRunOwnerDigest = digest(runOwnerDigest, "runOwnerDigest");
    const safeNow = canonicalTimestamp(now, "now");
    const safeTaskLeaseExpiresAt = liveTaskLeaseExpiry(taskLeaseExpiresAt, safeNow);
    const duration = boundedInteger(leaseDurationMs, 1, 86_400_000, "leaseDurationMs");
    const leaseExpiresAt = cappedLeaseExpiry(safeNow, duration, safeTaskLeaseExpiresAt);
    const leaseId = `schedule-run-lease-${crypto.randomUUID()}`;
    return transaction(database, () => {
      const control = requireControl(identity);
      const intent = requireIntent(safeRunId, identity.tenantScope);
      requireRunExecutionClaim({
        activationVersion: expectedActivation,
        control,
        executionTaskId: taskId,
        expectedIntentVersion: expectedIntent,
        identity,
        intent,
      });
      const existing = readRunExecution(safeRunId, identity.tenantScope);
      const matches = existing && existing.execution_version === expectedExecution &&
        existing.employee_id === identity.employeeId && existing.schedule_id === identity.scheduleId &&
        existing.execution_task_id === taskId && existing.activation_version === expectedActivation &&
        existing.execution_state === "active" && existing.execution_phase === "pre_effect" &&
        existing.admission_outcome === "admitted" && existing.lease_expires_at <= safeNow &&
        existing.task_lease_expires_at !== null &&
        safeTaskFencingToken > existing.task_fencing_token;
      if (!matches) throw controlError("schedule_control_run_execution_takeover_conflict");
      const result = database.prepare(`
        UPDATE schedule_run_executions
        SET execution_version = execution_version + 1,
            lease_id = ?, owner_digest = ?, fencing_token = fencing_token + 1,
            lease_expires_at = ?, task_lease_id = ?, task_owner_digest = ?, task_fencing_token = ?,
            task_lease_expires_at = ?, claimed_at = ?, updated_at = ?
        WHERE run_id = ? AND tenant_scope = ? AND execution_version = ?
          AND execution_state = 'active' AND execution_phase = 'pre_effect'
          AND execution_task_id = ? AND activation_version = ?
          AND lease_expires_at <= ? AND task_lease_expires_at IS NOT NULL AND task_fencing_token < ?
      `).run(
        leaseId,
        safeRunOwnerDigest,
        leaseExpiresAt,
        safeTaskLeaseId,
        safeTaskOwnerDigest,
        safeTaskFencingToken,
        safeTaskLeaseExpiresAt,
        safeNow,
        safeNow,
        safeRunId,
        identity.tenantScope,
        expectedExecution,
        taskId,
        expectedActivation,
        safeNow,
        safeTaskFencingToken,
      );
      if (result.changes !== 1) throw controlError("schedule_control_run_execution_takeover_conflict");
      return rowToRunExecution(readRunExecution(safeRunId, identity.tenantScope));
    });
  }

  function prepareRunExecutionEffectDispatch({
    tenantScope,
    runId,
    expectedExecutionVersion,
    leaseId,
    ownerDigest,
    fencingToken,
    taskLeaseId,
    taskOwnerDigest,
    taskFencingToken,
    preparedAt,
  } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeRunId = token(runId, "runId");
    const expectedExecution = positiveInteger(expectedExecutionVersion, "expectedExecutionVersion");
    const lease = normalizeDualRunLeaseIdentity({
      leaseId,
      ownerDigest,
      fencingToken,
      taskLeaseId,
      taskOwnerDigest,
      taskFencingToken,
    });
    const now = canonicalTimestamp(preparedAt, "preparedAt");
    const result = database.prepare(`
      UPDATE schedule_run_executions
      SET execution_version = execution_version + 1,
          execution_phase = 'effect_dispatch_prepared', updated_at = ?
      WHERE run_id = ? AND tenant_scope = ? AND execution_version = ?
        AND execution_state = 'active' AND execution_phase = 'pre_effect'
        AND lease_id = ? AND owner_digest = ? AND fencing_token = ?
        AND task_lease_id = ? AND task_owner_digest = ? AND task_fencing_token = ?
        AND lease_expires_at > ? AND task_lease_expires_at > ?
    `).run(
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
      now,
      now,
    );
    if (result.changes !== 1) throw controlError("schedule_control_run_execution_phase_conflict");
    return rowToRunExecution(readRunExecution(safeRunId, safeTenant));
  }

  function guardRunExecutionEffectDispatch({
    tenantScope,
    runId,
    executionTaskId,
    expectedIntentVersion,
    expectedExecutionVersion,
    activationVersion,
    leaseId,
    ownerDigest,
    fencingToken,
    leaseExpiresAt,
    taskLeaseId,
    taskOwnerDigest,
    taskFencingToken,
    taskLeaseExpiresAt,
  } = {}) {
    const safeTenant = token(tenantScope, "tenantScope");
    const safeRunId = token(runId, "runId");
    const taskId = token(executionTaskId, "executionTaskId");
    const expectedIntent = positiveInteger(expectedIntentVersion, "expectedIntentVersion");
    const expectedExecution = positiveInteger(expectedExecutionVersion, "expectedExecutionVersion");
    const expectedActivation = positiveInteger(activationVersion, "activationVersion");
    const lease = normalizeDualRunLeaseIdentity({
      leaseId,
      ownerDigest,
      fencingToken,
      taskLeaseId,
      taskOwnerDigest,
      taskFencingToken,
    });
    const expectedLeaseExpiry = canonicalTimestamp(leaseExpiresAt, "leaseExpiresAt");
    const expectedTaskLeaseExpiry = canonicalTimestamp(taskLeaseExpiresAt, "taskLeaseExpiresAt");
    if (typeof now !== "function") throw controlError("schedule_control_activation_authority_unavailable");
    const safeNow = canonicalTimestamp(now(), "now");
    return transaction(database, () => {
      const intent = requireIntent(safeRunId, safeTenant);
      const identity = normalizeIdentity({
        tenantScope: intent.tenant_scope,
        employeeId: intent.employee_id,
        scheduleId: intent.schedule_id,
      });
      const control = requireControl(identity);
      requireRunExecutionClaim({
        activationVersion: expectedActivation,
        control,
        executionTaskId: taskId,
        expectedIntentVersion: expectedIntent,
        identity,
        intent,
      });
      const execution = readRunExecution(safeRunId, safeTenant);
      const slotDigest = scheduleTriggerSlotDigest({
        tenantScope: intent.tenant_scope,
        employeeId: intent.employee_id,
        scheduleId: intent.schedule_id,
        scheduledFor: intent.scheduled_for, manualRequestDigest: intent.manual_request_digest ?? undefined,
      });
      const matches = execution && execution.execution_version === expectedExecution &&
        intent.run_id === `schedule_run_${slotDigest}` &&
        intent.expected_trigger_id === `schedule_trigger_${slotDigest}` &&
        intent.expected_execution_task_id === `task_${slotDigest}` &&
        taskId === `task_${slotDigest}` &&
        execution.tenant_scope === safeTenant && execution.employee_id === identity.employeeId &&
        execution.schedule_id === identity.scheduleId && execution.execution_task_id === taskId &&
        execution.window_end === intent.scheduled_for && execution.result_receipt_requirement === "required" &&
        execution.activation_version === expectedActivation && execution.execution_state === "active" &&
        execution.execution_phase === "effect_dispatch_prepared" && execution.admission_outcome === "admitted" &&
        execution.lease_id === lease.leaseId && execution.owner_digest === lease.ownerDigest &&
        execution.fencing_token === lease.fencingToken && execution.lease_expires_at === expectedLeaseExpiry &&
        execution.task_lease_id === lease.taskLeaseId && execution.task_owner_digest === lease.taskOwnerDigest &&
        execution.task_fencing_token === lease.taskFencingToken &&
        execution.task_lease_expires_at === expectedTaskLeaseExpiry &&
        expectedLeaseExpiry > safeNow && expectedTaskLeaseExpiry > safeNow &&
        readRunResultReceipt(safeRunId, safeTenant) === null;
      if (!matches) throw controlError("schedule_control_run_execution_effect_guard_fenced");
      const changed = database.prepare(`
        UPDATE schedule_run_executions
        SET execution_version = execution_version + 1, updated_at = ?
        WHERE run_id = ? AND tenant_scope = ? AND execution_version = ?
          AND execution_state = 'active' AND execution_phase = 'effect_dispatch_prepared'
          AND admission_outcome = 'admitted' AND execution_task_id = ? AND activation_version = ?
          AND lease_id = ? AND owner_digest = ? AND fencing_token = ? AND lease_expires_at = ?
          AND task_lease_id = ? AND task_owner_digest = ? AND task_fencing_token = ?
          AND task_lease_expires_at = ? AND lease_expires_at > ? AND task_lease_expires_at > ?
      `).run(
        safeNow,
        safeRunId,
        safeTenant,
        expectedExecution,
        taskId,
        expectedActivation,
        lease.leaseId,
        lease.ownerDigest,
        lease.fencingToken,
        expectedLeaseExpiry,
        lease.taskLeaseId,
        lease.taskOwnerDigest,
        lease.taskFencingToken,
        expectedTaskLeaseExpiry,
        safeNow,
        safeNow,
      );
      if (changed.changes !== 1) throw controlError("schedule_control_run_execution_effect_guard_fenced");
      return rowToRunExecution(readRunExecution(safeRunId, safeTenant));
    });
  }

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

  function recordRunResultReceipt(value = {}) {
    requireExactObject(value, RUN_RESULT_RECEIPT_FIELDS, "schedule_control_run_result_receipt_invalid");
    const safeTenant = token(value.tenantScope, "tenantScope");
    const safeRunId = token(value.runId, "runId");
    return transaction(database, () => {
      const intent = requireIntent(safeRunId, safeTenant);
      const candidate = normalizeRunResultReceiptCandidate(value, {
        employeeId: intent.employee_id,
        scheduleId: intent.schedule_id,
      });
      const existing = readRunResultReceipt(candidate.runId, candidate.tenantScope);
      if (existing) {
        const receipt = rowToRunResultReceipt(existing, intent);
        if (!sameRunResultReceiptCandidate(receipt, candidate)) {
          throw controlError("schedule_control_run_result_receipt_conflict");
        }
        const currentExecution = readRunExecution(candidate.runId, candidate.tenantScope);
        return Object.freeze({
          created: false,
          receipt,
          execution: currentExecution ? rowToRunExecution(currentExecution) : null,
        });
      }
      const execution = readRunExecution(candidate.runId, candidate.tenantScope);
      const current = intent.intent_state === "submitted" &&
        intent.intent_version === candidate.baseIntentVersion && execution &&
        execution.execution_version === candidate.baseExecutionVersion &&
        execution.execution_state === "active" && execution.execution_phase === "effect_dispatch_prepared" &&
        intent.execution_task_id === candidate.executionTaskId &&
        execution.execution_task_id === candidate.executionTaskId &&
        execution.employee_id === intent.employee_id && execution.schedule_id === intent.schedule_id &&
        execution.activation_version === intent.activation_version &&
        intent.activation_snapshot_id === candidate.activationSnapshotId &&
        intent.activation_snapshot_digest === candidate.activationSnapshotDigest &&
        execution.lease_id === candidate.leaseId && execution.owner_digest === candidate.ownerDigest &&
        execution.fencing_token === candidate.fencingToken &&
        execution.task_lease_id === candidate.taskLeaseId &&
        execution.task_owner_digest === candidate.taskOwnerDigest &&
        execution.task_fencing_token === candidate.taskFencingToken &&
        execution.lease_expires_at > candidate.recordedAt &&
        execution.task_lease_expires_at > candidate.recordedAt;
      if (!current) throw controlError("schedule_control_run_result_receipt_fenced");

      insertRunResultReceipt(candidate);
      const changed = database.prepare(`
        UPDATE schedule_run_executions
        SET execution_version = execution_version + 1, updated_at = ?
        WHERE tenant_scope = ? AND run_id = ? AND execution_version = ?
          AND execution_state = 'active' AND execution_phase = 'effect_dispatch_prepared'
          AND execution_task_id = ?
          AND lease_id = ? AND owner_digest = ? AND fencing_token = ?
          AND task_lease_id = ? AND task_owner_digest = ? AND task_fencing_token = ?
          AND lease_expires_at > ? AND task_lease_expires_at > ?
      `).run(
        candidate.recordedAt, candidate.tenantScope, candidate.runId, candidate.baseExecutionVersion,
        candidate.executionTaskId, candidate.leaseId, candidate.ownerDigest, candidate.fencingToken,
        candidate.taskLeaseId, candidate.taskOwnerDigest, candidate.taskFencingToken,
        candidate.recordedAt, candidate.recordedAt,
      );
      if (changed.changes !== 1) throw controlError("schedule_control_run_result_receipt_fenced");
      return Object.freeze({
        created: true,
        receipt: rowToRunResultReceipt(
          readRunResultReceipt(candidate.runId, candidate.tenantScope),
          intent,
        ),
        execution: rowToRunExecution(readRunExecution(candidate.runId, candidate.tenantScope)),
      });
    });
  }

  function adoptRunResultReceiptForReconciliation(value = {}) {
    requireExactObject(
      value,
      RUN_RESULT_RECEIPT_ADOPTION_FIELDS,
      "schedule_control_run_result_receipt_adoption_invalid",
    );
    if (typeof now !== "function" || typeof resolveResultProcessingOutcome !== "function") {
      throw controlError("schedule_control_run_result_receipt_adoption_unavailable");
    }
    const safeTenant = token(value.tenantScope, "tenantScope");
    const safeRunId = token(value.runId, "runId");
    const expectedIntent = positiveInteger(value.expectedIntentVersion, "expectedIntentVersion");
    const expectedExecution = positiveInteger(value.expectedExecutionVersion, "expectedExecutionVersion");
    const adoptedAt = canonicalTimestamp(now(), "now");
    return transaction(database, () => {
      const intent = requireIntent(safeRunId, safeTenant);
      const execution = readRunExecution(safeRunId, safeTenant);
      const resolved = requireResultProcessingOutcomeResolution(resolveResultProcessingOutcome({
        tenantScope: safeTenant,
        runId: safeRunId,
      }));
      const existing = readRunResultReceipt(safeRunId, safeTenant);
      const existingReceipt = existing ? rowToRunResultReceipt(existing, intent) : null;
      requireResultProcessingOutcomeMatches({
        adoptedAt,
        execution,
        intent,
        receipt: existingReceipt,
        resolved,
      });
      const lease = existingReceipt || execution;
      const candidate = normalizeRunResultReceiptCandidate({
        tenantScope: safeTenant,
        runId: safeRunId,
        expectedIntentVersion: expectedIntent,
        expectedExecutionVersion: expectedExecution,
        executionTaskId: intent.execution_task_id,
        activationSnapshotId: intent.activation_snapshot_id,
        activationSnapshotDigest: intent.activation_snapshot_digest,
        leaseId: existingReceipt ? lease.leaseId : lease?.lease_id,
        ownerDigest: existingReceipt ? lease.ownerDigest : lease?.owner_digest,
        fencingToken: existingReceipt ? lease.fencingToken : lease?.fencing_token,
        taskLeaseId: existingReceipt ? lease.taskLeaseId : lease?.task_lease_id,
        taskOwnerDigest: existingReceipt ? lease.taskOwnerDigest : lease?.task_owner_digest,
        taskFencingToken: existingReceipt ? lease.taskFencingToken : lease?.task_fencing_token,
        operationReceiptEvidenceDigest: resolved.outcome.processingEvidenceDigest,
        receiptEffectState: "reconcile_required",
        outcome: resolved.outcome.state,
        resultEvidenceDigest: resolved.outcome.resultEvidenceDigest,
        recordedAt: adoptedAt,
      }, {
        employeeId: intent.employee_id,
        scheduleId: intent.schedule_id,
      });
      if (existing) {
        if (!sameRunResultReceiptCandidate(existingReceipt, candidate)) {
          throw controlError("schedule_control_run_result_receipt_conflict");
        }
        return Object.freeze({
          created: false,
          receipt: existingReceipt,
          execution: execution ? rowToRunExecution(execution) : null,
        });
      }
      const adoptable = intent.intent_state === "submitted" && intent.intent_version === expectedIntent &&
        execution && execution.execution_version === expectedExecution && execution.execution_state === "active" &&
        execution.execution_phase === "effect_dispatch_prepared" &&
        execution.result_receipt_requirement === "required" &&
        execution.execution_task_id === intent.execution_task_id &&
        execution.lease_expires_at !== null && execution.task_lease_expires_at !== null &&
        execution.lease_expires_at <= adoptedAt && execution.task_lease_expires_at <= adoptedAt;
      if (!adoptable) throw controlError("schedule_control_run_result_receipt_adoption_fenced");
      insertRunResultReceipt(candidate);
      const changed = database.prepare(`
        UPDATE schedule_run_executions
        SET execution_version = execution_version + 1,
            execution_state = 'reconcile_blocked',
            last_error_code = 'schedule_run_result_receipt_recovery_adopted',
            lease_id = NULL, owner_digest = NULL, lease_expires_at = NULL,
            reconcile_blocked_at = ?, updated_at = ?
        WHERE tenant_scope = ? AND run_id = ? AND execution_version = ?
          AND execution_state = 'active' AND execution_phase = 'effect_dispatch_prepared'
          AND result_receipt_requirement = 'required'
          AND execution_task_id = ?
          AND lease_id = ? AND owner_digest = ? AND fencing_token = ?
          AND task_lease_id = ? AND task_owner_digest = ? AND task_fencing_token = ?
          AND lease_expires_at <= ? AND task_lease_expires_at <= ?
      `).run(
        adoptedAt,
        adoptedAt,
        safeTenant,
        safeRunId,
        expectedExecution,
        candidate.executionTaskId,
        candidate.leaseId,
        candidate.ownerDigest,
        candidate.fencingToken,
        candidate.taskLeaseId,
        candidate.taskOwnerDigest,
        candidate.taskFencingToken,
        adoptedAt,
        adoptedAt,
      );
      if (changed.changes !== 1) {
        throw controlError("schedule_control_run_result_receipt_adoption_fenced");
      }
      return Object.freeze({
        created: true,
        receipt: rowToRunResultReceipt(readRunResultReceipt(safeRunId, safeTenant), intent),
        execution: rowToRunExecution(readRunExecution(safeRunId, safeTenant)),
      });
    });
  }

  function insertRunResultReceipt(candidate) {
    database.prepare(`
      INSERT INTO schedule_run_result_receipts (
        tenant_scope, run_id, employee_id, schedule_id, receipt_version, result_receipt_digest,
        base_intent_version, base_execution_version, execution_task_id,
        activation_snapshot_id, activation_snapshot_digest,
        lease_id, owner_digest, fencing_token,
        task_lease_id, task_owner_digest, task_fencing_token, lease_binding_digest,
        operation_receipt_evidence_digest, receipt_effect_state, outcome,
        result_evidence_digest, recorded_at
      ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      candidate.tenantScope, candidate.runId, candidate.employeeId, candidate.scheduleId,
      candidate.resultReceiptDigest,
      candidate.baseIntentVersion, candidate.baseExecutionVersion, candidate.executionTaskId,
      candidate.activationSnapshotId, candidate.activationSnapshotDigest,
      candidate.leaseId, candidate.ownerDigest, candidate.fencingToken,
      candidate.taskLeaseId, candidate.taskOwnerDigest, candidate.taskFencingToken,
      candidate.leaseBindingDigest,
      candidate.operationReceiptEvidenceDigest, candidate.receiptEffectState, candidate.outcome,
      candidate.resultEvidenceDigest, candidate.recordedAt,
    );
  }

  function requireResultProcessingOutcomeMatches({ adoptedAt, execution, intent, receipt, resolved }) {
    const snapshotRow = database.prepare(`
      SELECT * FROM schedule_activation_snapshots
      WHERE tenant_scope = ? AND snapshot_id = ?
    `).get(intent.tenant_scope, intent.activation_snapshot_id);
    if (!snapshotRow) throw controlError("schedule_control_run_result_processing_binding_mismatch");
    const snapshotRecord = rowToActivationSnapshot(snapshotRow);
    const snapshot = snapshotRecord.snapshot;
    const binding = resolved.binding;
    const leaseBindingDigest = receipt?.leaseBindingDigest || (execution ? digestCanonical({
      contractVersion: "schedule-run-dual-lease-binding.v1",
      leaseId: execution.lease_id,
      ownerDigest: execution.owner_digest,
      fencingToken: execution.fencing_token,
      taskLeaseId: execution.task_lease_id,
      taskOwnerDigest: execution.task_owner_digest,
      taskFencingToken: execution.task_fencing_token,
    }) : null);
    const matches = snapshot.contractVersion === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V2 &&
      snapshotRecord.snapshotDigest === intent.activation_snapshot_digest &&
      binding.tenantScope === intent.tenant_scope && binding.employeeId === intent.employee_id &&
      binding.scheduleId === intent.schedule_id && binding.runId === intent.run_id &&
      binding.canonicalTaskId === intent.execution_task_id && binding.triggerId === intent.expected_trigger_id &&
      binding.scheduledFor === intent.scheduled_for && binding.activationVersion === intent.activation_version &&
      binding.activationSnapshotId === intent.activation_snapshot_id &&
      binding.activationSnapshotDigest === intent.activation_snapshot_digest &&
      binding.processingAuthorityDigest === snapshot.processingAuthorityDigest &&
      binding.resultContractDigest === snapshot.resultContractDigest &&
      binding.alertContractDigest === snapshot.alertContractDigest &&
      binding.retentionDefinitionDigest === snapshot.retentionDefinitionDigest &&
      binding.runLeaseBindingDigest === leaseBindingDigest &&
      resolved.outcome.processedAt >= intent.submitted_at && resolved.outcome.processedAt <= adoptedAt;
    if (!matches) throw controlError("schedule_control_run_result_processing_binding_mismatch");
  }

  function getRunResultReceipt(runId, { tenantScope } = {}) {
    const safeRunId = token(runId, "runId");
    const safeTenant = token(tenantScope, "tenantScope");
    const row = readRunResultReceipt(safeRunId, safeTenant);
    if (!row) return null;
    return rowToRunResultReceipt(row, requireIntent(safeRunId, safeTenant));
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

  function requireCurrentActivationGovernance(snapshot, evaluatedAt, initialActivation = false) {
    if (snapshot.contractVersion === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3) {
      return requireCurrentAgentActivationGovernance(snapshot, evaluatedAt, initialActivation);
    }
    const identity = normalizeIdentity(snapshot);
    const head = readBusinessOwnerAcceptanceHeadRow(identity);
    if (!head) throw controlError("schedule_control_activation_owner_acceptance_required");
    const acceptance = requireBusinessOwnerAcceptanceHeadRevision(identity, head);
    if (acceptance.contractVersion !== SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION_V2 ||
      acceptance.decision !== "accepted") {
      throw controlError("schedule_control_activation_owner_acceptance_v2_required");
    }
    let proof;
    try {
      proof = projectScheduleBusinessOwnerAcceptanceProofV2({
        acceptance,
        currentCandidate: acceptance.candidate,
        evaluatedAt,
      });
    } catch {
      throw controlError("schedule_control_activation_owner_acceptance_not_current");
    }
    if (!isDeepStrictEqual(proof, snapshot.approval)) {
      throw controlError("schedule_control_activation_owner_acceptance_proof_mismatch");
    }

    let resolution;
    try {
      resolution = resolveProcessingAuthority({
        tenantScope: identity.tenantScope,
        processingAuthorityDigest: snapshot.processingAuthorityDigest,
      });
    } catch {
      throw controlError("schedule_control_activation_processing_authority_unavailable");
    }
    const expectedResolutionFields = [
      "alertContract", "authority", "contractVersion", "resultContract", "retentionDefinition",
    ];
    if (!resolution || resolution instanceof Promise ||
      !isDeepStrictEqual(Object.keys(resolution).sort(), expectedResolutionFields)) {
      throw controlError("schedule_control_activation_processing_authority_invalid");
    }
    let authority;
    try {
      if (resolution.contractVersion !== "schedule-result-processing-resolution.v1") {
        throw new TypeError("processing resolution version invalid");
      }
      authority = normalizeScheduleResultProcessingAuthority(resolution.authority, {
        resultContract: resolution.resultContract,
        alertContract: resolution.alertContract,
        retentionDefinition: resolution.retentionDefinition,
      });
    } catch {
      throw controlError("schedule_control_activation_processing_authority_invalid");
    }
    if (authority.resultContractDigest !== snapshot.resultContractDigest ||
      authority.alertContractDigest !== snapshot.alertContractDigest ||
      authority.retentionDefinitionDigest !== snapshot.retentionDefinitionDigest ||
      authority.processingAuthorityDigest !== snapshot.processingAuthorityDigest) {
      throw controlError("schedule_control_activation_processing_authority_mismatch");
    }

    let taskResolution;
    try {
      taskResolution = resolveTaskExecutionDefinition({
        tenantScope: identity.tenantScope,
        taskDefinitionId: snapshot.taskDefinitionId,
        executionContractDigest: snapshot.executionContractDigest,
      });
    } catch {
      throw controlError("schedule_control_activation_task_definition_unavailable");
    }
    const expectedTaskResolutionFields = [
      "contractVersion", "definition", "executionContractDigest", "payloadBoundary", "publishedAt",
    ];
    if (!taskResolution || typeof taskResolution !== "object" || Array.isArray(taskResolution) ||
      taskResolution instanceof Promise ||
      !isDeepStrictEqual(Object.keys(taskResolution).sort(), expectedTaskResolutionFields)) {
      throw controlError("schedule_control_activation_task_definition_invalid");
    }
    let taskDefinition;
    let taskDefinitionPublishedAt;
    try {
      if (taskResolution.contractVersion !== "schedule-task-execution-definition-resolution.v1" ||
        taskResolution.payloadBoundary !== "internal_only") {
        throw new TypeError("task definition resolution boundary invalid");
      }
      taskDefinition = normalizeScheduleTaskExecutionDefinitionV2(taskResolution.definition);
      taskDefinitionPublishedAt = canonicalTimestamp(taskResolution.publishedAt, "taskDefinitionPublishedAt");
    } catch {
      throw controlError("schedule_control_activation_task_definition_invalid");
    }
    if (taskResolution.executionContractDigest !== snapshot.executionContractDigest ||
      taskDefinition.taskDefinitionId !== snapshot.taskDefinitionId ||
      taskDefinition.resultContractDigest !== snapshot.resultContractDigest ||
      taskDefinitionPublishedAt > evaluatedAt) {
      throw controlError("schedule_control_activation_task_definition_mismatch");
    }
  }

  function requireCurrentAgentActivationGovernance(snapshot, evaluatedAt, initialActivation) {
    let resolution;
    let authority;
    try {
      resolution = resolveTaskExecutionDefinition({
        tenantScope: snapshot.tenantScope,
        taskDefinitionId: snapshot.taskDefinitionId,
        executionContractDigest: snapshot.executionContractDigest,
      });
      if (resolution?.contractVersion !== "schedule-task-execution-definition-resolution.v1" ||
        resolution.payloadBoundary !== "internal_only" || resolution instanceof Promise) throw new Error();
      const definition = normalizeScheduleAgentTaskDefinition(resolution.definition);
      if (resolution.executionContractDigest !== snapshot.executionContractDigest ||
        definition.taskDefinitionId !== snapshot.taskDefinitionId ||
        definition.taskDefinitionVersion !== snapshot.taskDefinitionVersion ||
        definition.resultContractDigest !== snapshot.resultContractDigest ||
        canonicalTimestamp(resolution.publishedAt, "publishedAt") > evaluatedAt) throw new Error();
      // Trusted composition resolves current administrator/owner, employee, model and
      // mounted immutable policies. No caller-supplied approval flag grants authority.
      authority = resolveAgentActivationAuthority({
        tenantScope: snapshot.tenantScope, employeeId: snapshot.employeeId,
        scheduleId: snapshot.scheduleId, actor: snapshot.actor,
        owner: snapshot.owner, scheduleScope: snapshot.scheduleScope,
        definition, evaluatedAt, initialActivation,
      });
    } catch {
      throw controlError("schedule_control_agent_activation_authority_unavailable");
    }
    const expected = {
      contractVersion: "schedule-agent-activation-authority.v1",
      actor: snapshot.actor, owner: snapshot.owner, scheduleScope: snapshot.scheduleScope,
      employeeVersion: snapshot.employeeVersion, taskModelBinding: snapshot.taskModelBinding,
      skillPolicyDigest: snapshot.skillPolicyDigest, toolPolicyDigest: snapshot.toolPolicyDigest,
    };
    const actual = initialActivation ? authority : {
      contractVersion: authority?.contractVersion, actor: authority?.actor, owner: authority?.owner, scheduleScope: authority?.scheduleScope,
    };
    if (!initialActivation) for (const field of ["employeeVersion", "taskModelBinding", "skillPolicyDigest", "toolPolicyDigest"]) delete expected[field];
    if (!isDeepStrictEqual(actual, expected)) {
      throw controlError("schedule_control_agent_activation_authority_mismatch");
    }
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

  function requireCancelOutbox(cancelId, tenantScope = null) {
    const row = tenantScope === null
      ? database.prepare("SELECT * FROM schedule_cancel_outbox WHERE cancel_id = ?").get(cancelId)
      : database.prepare("SELECT * FROM schedule_cancel_outbox WHERE cancel_id = ? AND tenant_scope = ?").get(cancelId, tenantScope);
    if (!row) throw controlError("schedule_control_cancel_outbox_not_found");
    return row;
  }

  function readRunExecution(runId, tenantScope) {
    return database.prepare(`
      SELECT * FROM schedule_run_executions
      WHERE run_id = ? AND tenant_scope = ?
    `).get(runId, tenantScope) || null;
  }

  function readRunResultReceipt(runId, tenantScope) {
    return database.prepare(`
      SELECT * FROM schedule_run_result_receipts
      WHERE run_id = ? AND tenant_scope = ?
    `).get(runId, tenantScope) || null;
  }

  function requireRunExecutionClaim({
    activationVersion,
    control,
    executionTaskId,
    expectedIntentVersion,
    identity,
    intent,
  }) {
    let storedSnapshot;
    try {
      storedSnapshot = requireActiveSnapshotRow(control);
    } catch {
      throw controlError("schedule_control_run_execution_governance_changed");
    }
    const snapshot = storedSnapshot.snapshot;
    const validControl = (control.activation_state === "active" || (intent.manual_request_digest && control.activation_state === "paused")) && control.emergency_stop_active === 0 &&
      control.activation_version === activationVersion &&
      Number.isInteger(control.max_concurrent_runs) && Number.isInteger(control.overlap_window_minutes);
    const validIntent = intent.intent_version === expectedIntentVersion && intent.intent_state === "submitted" &&
      intent.tenant_scope === identity.tenantScope && intent.employee_id === identity.employeeId &&
      intent.schedule_id === identity.scheduleId && intent.execution_task_id === executionTaskId &&
      intent.activation_version === activationVersion && intent.schedule_version === control.schedule_version &&
      intent.activation_snapshot_id === control.activation_snapshot_id &&
      intent.activation_snapshot_digest === control.activation_snapshot_digest &&
      intent.schedule_policy_digest === control.schedule_policy_digest &&
      intent.execution_contract_digest === control.execution_contract_digest;
    const validSnapshot = snapshot.tenantScope === identity.tenantScope &&
      snapshot.employeeId === identity.employeeId && snapshot.scheduleId === identity.scheduleId &&
      snapshot.activationVersion === activationVersion && storedSnapshot.snapshotId === control.activation_snapshot_id &&
      storedSnapshot.snapshotDigest === control.activation_snapshot_digest &&
      snapshot.scheduleVersion === control.schedule_version &&
      snapshot.schedulePolicyDigest === control.schedule_policy_digest &&
      snapshot.executionContractDigest === control.execution_contract_digest &&
      /^[a-f0-9]{64}$/.test(snapshot.resultContractDigest);
    if (!validControl || !validIntent || !validSnapshot) {
      throw controlError("schedule_control_run_execution_governance_changed");
    }
  }

  function requireSameRunExecution(existing, {
    activationVersion,
    executionTaskId,
    identity,
    taskFencingToken,
    taskLeaseId,
    taskLeaseExpiresAt,
    taskOwnerDigest,
    runOwnerDigest,
  }) {
    const matches = existing.tenant_scope === identity.tenantScope &&
      existing.employee_id === identity.employeeId && existing.schedule_id === identity.scheduleId &&
      existing.execution_task_id === executionTaskId && existing.activation_version === activationVersion &&
      existing.task_lease_id === taskLeaseId && existing.task_owner_digest === taskOwnerDigest &&
      existing.task_fencing_token === taskFencingToken && existing.task_lease_expires_at === taskLeaseExpiresAt &&
      (existing.execution_state !== "active" || existing.owner_digest === runOwnerDigest);
    if (!matches) throw controlError("schedule_control_run_execution_idempotency_conflict");
  }

  function recordBusinessOwnerAcceptanceV2({
    revision,
    expectedAcceptanceVersion,
    expectedPreviousRevisionDigest,
  } = {}) {
    const acceptance = normalizeScheduleBusinessOwnerAcceptanceRevisionV2(revision);
    const identity = normalizeIdentity(acceptance.candidate);
    const expectedVersion = nonNegativeInteger(expectedAcceptanceVersion, "expectedAcceptanceVersion");
    if (acceptance.acceptanceVersion !== expectedVersion + 1 ||
      acceptance.previousAcceptanceVersion !== expectedVersion) {
      throw controlError("schedule_control_owner_acceptance_version_conflict");
    }
    let expectedPreviousDigest = null;
    if (expectedVersion === 0) {
      if (expectedPreviousRevisionDigest !== null) {
        throw controlError("schedule_control_owner_acceptance_previous_digest_invalid");
      }
    } else {
      expectedPreviousDigest = digest(expectedPreviousRevisionDigest, "expectedPreviousRevisionDigest");
    }

    return transaction(database, () => {
      const head = readBusinessOwnerAcceptanceHeadRow(identity);
      const existingRevisionRow = readBusinessOwnerAcceptanceRevisionRow(identity, acceptance.acceptanceVersion);
      if (existingRevisionRow) {
        const existing = rowToBusinessOwnerAcceptance(existingRevisionRow);
        if (existing.revisionDigest !== acceptance.revisionDigest) {
          throw controlError("schedule_control_owner_acceptance_revision_conflict");
        }
        if (existingRevisionRow.previous_revision_digest !== expectedPreviousDigest) {
          throw controlError("schedule_control_owner_acceptance_previous_digest_conflict");
        }
        if (!head || head.acceptance_version !== existing.acceptanceVersion ||
          head.revision_digest !== existing.revisionDigest) {
          throw controlError("schedule_control_owner_acceptance_version_conflict");
        }
        return deepFreeze({ created: false, acceptance: existing });
      }

      const currentVersion = Number(head?.acceptance_version || 0);
      if (currentVersion !== expectedVersion) {
        throw controlError("schedule_control_owner_acceptance_version_conflict");
      }
      if (expectedVersion > 0 && (!head || head.revision_digest !== expectedPreviousDigest)) {
        throw controlError("schedule_control_owner_acceptance_previous_digest_conflict");
      }
      const currentAcceptance = head ? requireBusinessOwnerAcceptanceHeadRevision(identity, head) : null;
      if (acceptance.decision === "revoked") {
        if (!currentAcceptance || currentAcceptance.decision !== "accepted" ||
          currentAcceptance.candidate.candidateDigest !== acceptance.candidate.candidateDigest) {
          throw controlError("schedule_control_owner_acceptance_revoke_transition_invalid");
        }
      } else if (currentAcceptance?.decision === "accepted" &&
        currentAcceptance.candidate.candidateDigest === acceptance.candidate.candidateDigest) {
        throw controlError("schedule_control_owner_acceptance_refresh_not_allowed");
      }

      const serialized = JSON.stringify(acceptance);
      database.prepare(`
        INSERT INTO schedule_business_owner_acceptance_revisions (
          tenant_scope, employee_id, schedule_id, acceptance_version,
          revision_digest, previous_revision_digest, decision, candidate_digest,
          revision_json, decided_at, acceptance_contract_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        identity.tenantScope,
        identity.employeeId,
        identity.scheduleId,
        acceptance.acceptanceVersion,
        acceptance.revisionDigest,
        expectedPreviousDigest,
        acceptance.decision,
        acceptance.candidate.candidateDigest,
        serialized,
        acceptance.decidedAt,
        acceptance.contractVersion,
      );
      database.prepare(`
        INSERT INTO schedule_business_owner_acceptance_heads (
          tenant_scope, employee_id, schedule_id, acceptance_version, revision_digest, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_scope, employee_id, schedule_id) DO UPDATE SET
          acceptance_version = excluded.acceptance_version,
          revision_digest = excluded.revision_digest,
          updated_at = excluded.updated_at
      `).run(
        identity.tenantScope,
        identity.employeeId,
        identity.scheduleId,
        acceptance.acceptanceVersion,
        acceptance.revisionDigest,
        acceptance.decidedAt,
      );
      return deepFreeze({ created: true, acceptance });
    });
  }

  function getBusinessOwnerAcceptance(value = {}) {
    const identity = normalizeIdentity(value);
    const joined = readBusinessOwnerAcceptanceHeadRevisionRow(identity);
    if (joined) return requireBusinessOwnerAcceptanceJoinedRevision(joined);
    if (hasBusinessOwnerAcceptanceRevision(identity)) {
      throw controlError("schedule_control_owner_acceptance_head_invalid");
    }
    return null;
  }

  function listBusinessOwnerAcceptanceHistory(value = {}, { limit = 50, beforeVersion = null } = {}) {
    const identity = normalizeIdentity(value);
    const safeLimit = boundedInteger(limit, 1, 100, "limit");
    const before = beforeVersion === null ? null : positiveInteger(beforeVersion, "beforeVersion");
    const rows = database.prepare(`
      SELECT * FROM schedule_business_owner_acceptance_revisions
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
        AND (? IS NULL OR acceptance_version < ?)
      ORDER BY acceptance_version DESC
      LIMIT ?
    `).all(
      identity.tenantScope,
      identity.employeeId,
      identity.scheduleId,
      before,
      before,
      safeLimit + 1,
    );
    const head = readBusinessOwnerAcceptanceHeadRow(identity);
    if (!head) {
      if (rows.length > 0 || hasBusinessOwnerAcceptanceRevision(identity)) {
        throw controlError("schedule_control_owner_acceptance_head_invalid");
      }
      return [];
    }
    requireBusinessOwnerAcceptanceHeadRevision(identity, head);
    for (let index = 0; index + 1 < rows.length; index += 1) {
      requireBusinessOwnerAcceptanceHistoryLink(rows[index], rows[index + 1]);
    }
    if (rows.length > 0) {
      if (before === null) {
        if (rows[0].acceptance_version !== head.acceptance_version ||
          rows[0].revision_digest !== head.revision_digest) {
          throw controlError("schedule_control_owner_acceptance_history_invalid");
        }
      } else {
        const upperAnchor = database.prepare(`
          SELECT * FROM schedule_business_owner_acceptance_revisions
          WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND acceptance_version >= ?
          ORDER BY acceptance_version ASC
          LIMIT 1
        `).get(identity.tenantScope, identity.employeeId, identity.scheduleId, before) || null;
        if (upperAnchor) {
          requireBusinessOwnerAcceptanceHistoryLink(upperAnchor, rows[0]);
        } else if (rows[0].acceptance_version !== head.acceptance_version ||
          rows[0].revision_digest !== head.revision_digest) {
          throw controlError("schedule_control_owner_acceptance_history_invalid");
        }
      }
      if (rows.length <= safeLimit) {
        const oldest = rows.at(-1);
        if (oldest.acceptance_version !== 1 || oldest.previous_revision_digest !== null) {
          throw controlError("schedule_control_owner_acceptance_history_invalid");
        }
      }
    }
    return rows.slice(0, safeLimit).map(rowToBusinessOwnerAcceptance);
  }

  function readBusinessOwnerAcceptanceHeadRow(identity) {
    return database.prepare(`
      SELECT * FROM schedule_business_owner_acceptance_heads
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
    `).get(identity.tenantScope, identity.employeeId, identity.scheduleId) || null;
  }

  function readBusinessOwnerAcceptanceRevisionRow(identity, acceptanceVersion) {
    return database.prepare(`
      SELECT * FROM schedule_business_owner_acceptance_revisions
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND acceptance_version = ?
    `).get(identity.tenantScope, identity.employeeId, identity.scheduleId, acceptanceVersion) || null;
  }

  function hasBusinessOwnerAcceptanceRevision(identity) {
    return Boolean(database.prepare(`
      SELECT 1 FROM schedule_business_owner_acceptance_revisions
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
      LIMIT 1
    `).get(identity.tenantScope, identity.employeeId, identity.scheduleId));
  }

  function readBusinessOwnerAcceptanceHeadRevisionRow(identity) {
    return database.prepare(`
      SELECT
        head.acceptance_version AS head_acceptance_version,
        head.revision_digest AS head_revision_digest,
        revision.*
      FROM schedule_business_owner_acceptance_heads AS head
      LEFT JOIN schedule_business_owner_acceptance_revisions AS revision
        ON revision.tenant_scope = head.tenant_scope
        AND revision.employee_id = head.employee_id
        AND revision.schedule_id = head.schedule_id
        AND revision.acceptance_version = head.acceptance_version
      WHERE head.tenant_scope = ? AND head.employee_id = ? AND head.schedule_id = ?
    `).get(identity.tenantScope, identity.employeeId, identity.scheduleId) || null;
  }

  function requireBusinessOwnerAcceptanceHeadRevision(identity, head) {
    const joined = readBusinessOwnerAcceptanceHeadRevisionRow(identity);
    if (!joined || joined.head_acceptance_version !== head.acceptance_version ||
      joined.head_revision_digest !== head.revision_digest) {
      throw controlError("schedule_control_owner_acceptance_head_invalid");
    }
    return requireBusinessOwnerAcceptanceJoinedRevision(joined);
  }

  function requireBusinessOwnerAcceptanceJoinedRevision(row) {
    if (!row.revision_digest || row.head_acceptance_version !== row.acceptance_version ||
      row.head_revision_digest !== row.revision_digest) {
      throw controlError("schedule_control_owner_acceptance_head_invalid");
    }
    return rowToBusinessOwnerAcceptance(row);
  }

  function requireBusinessOwnerAcceptanceHistoryLink(newer, older) {
    rowToBusinessOwnerAcceptance(newer);
    rowToBusinessOwnerAcceptance(older);
    if (newer.acceptance_version !== older.acceptance_version + 1 ||
      newer.previous_revision_digest !== older.revision_digest) {
      throw controlError("schedule_control_owner_acceptance_history_invalid");
    }
  }

  return Object.freeze({
    activate,
    adoptRunResultReceiptForReconciliation,
    adapterKind: "sqlite_schedule_control_and_outbox",
    claimRunExecution,
    claimScannerLease,
    clearEmergencyStop,
    close: () => database.close(),
    commitCursorAndPrepareIntent,
    prepareManualIntent,
    contractVersion: SCHEDULE_CONTROL_REPOSITORY_CONTRACT_VERSION,
    deploymentScope: "single_center",
    distributedCoordination: false,
    emergencyStop,
    finalizeRunExecution,
    guardRunExecutionEffectDispatch,
    getRunResultReceipt,
    getActivationSnapshot,
    getBusinessOwnerAcceptance,
    getControl,
    getIntent,
    getRunExecution,
    getRunConfiguration,
    initializeRegisteredControl,
    listCancelOutbox,
    listActiveSnapshotControls,
    listBusinessOwnerAcceptanceHistory,
    listControlEvents,
    listIncompleteIntents,
    listRunIntents,
    markCancelDispatched,
    markReconcileRequired,
    markRunExecutionReconcileBlocked,
    markSubmitted,
    observeCancellationOutcome,
    observeExecutionTask,
    pause,
    prepareRunExecutionEffectDispatch,
    recordRunResultReceipt,
    recordBusinessOwnerAcceptanceV2,
    revalidateSubmittedIntent,
    rebindPreEffectRunExecution,
    releaseScannerLease,
    releaseRunExecution,
    resolveActiveActivationSnapshot,
    recordCancelDispatch,
    renewRunExecution,
    renewScannerLease,
    retire,
    summarizeRuns,
  });
}

function rowToBusinessOwnerAcceptance(row) {
  let value;
  try {
    const normalizer = row.acceptance_contract_version === SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION
      ? normalizeScheduleBusinessOwnerAcceptanceRevision
      : row.acceptance_contract_version === SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION_V2
        ? normalizeScheduleBusinessOwnerAcceptanceRevisionV2
        : null;
    if (!normalizer) throw new TypeError("unsupported acceptance contract version");
    value = normalizer(JSON.parse(row.revision_json));
  } catch {
    throw controlError("schedule_control_owner_acceptance_record_invalid");
  }
  const matches = row.tenant_scope === value.candidate.tenantScope &&
    row.employee_id === value.candidate.employeeId && row.schedule_id === value.candidate.scheduleId &&
    row.acceptance_version === value.acceptanceVersion && row.revision_digest === value.revisionDigest &&
    row.decision === value.decision && row.candidate_digest === value.candidate.candidateDigest &&
    row.acceptance_contract_version === value.contractVersion &&
    (!Object.hasOwn(row, "decided_at") || row.decided_at === value.decidedAt);
  if (!matches) throw controlError("schedule_control_owner_acceptance_record_invalid");
  return value;
}

function rowToControl(row) {
  return deepFreeze({
    tenantScope: row.tenant_scope,
    employeeId: row.employee_id,
    scheduleId: row.schedule_id,
    controlVersion: row.control_version,
    activationVersion: row.activation_version,
    activationState: row.activation_state,
    activationSnapshotId: row.activation_snapshot_id,
    activationSnapshotDigest: row.activation_snapshot_digest,
    effectiveActive: row.activation_state === "active" && row.emergency_stop_active === 0,
    registrationVersion: row.registration_version,
    scheduleVersion: row.schedule_version,
    schedulePolicyDigest: row.schedule_policy_digest,
    executionContractDigest: row.execution_contract_digest,
    maxConcurrentRuns: row.max_concurrent_runs,
    overlapWindowMinutes: row.overlap_window_minutes,
    activatedAt: row.activated_at,
    cursorAfter: row.cursor_after,
    nextScanAt: row.next_scan_at,
    emergencyStop: {
      active: row.emergency_stop_active === 1,
      version: row.emergency_stop_version,
      reasonCode: row.emergency_stop_reason_code,
      stoppedAt: row.emergency_stopped_at,
    },
    scanner: {
      fencingToken: row.scanner_fencing_token,
      leaseId: row.scanner_lease_id,
      ownerDigest: row.scanner_owner_digest,
      leaseExpiresAt: row.scanner_lease_expires_at,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function rowToActivationSnapshot(row) {
  let value;
  try {
    value = JSON.parse(row.snapshot_json);
  } catch {
    throw controlError("schedule_control_activation_snapshot_invalid");
  }
  let snapshot;
  try {
    const normalizer = row.snapshot_contract_version === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION
      ? normalizeScheduleActivationSnapshot
      : row.snapshot_contract_version === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V2
        ? normalizeScheduleActivationSnapshotV2
        : row.snapshot_contract_version === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3
          ? normalizeScheduleActivationSnapshotV3 : null;
    if (!normalizer) throw new TypeError("unsupported activation snapshot contract version");
    snapshot = normalizer(value);
  } catch {
    throw controlError("schedule_control_activation_snapshot_invalid");
  }
  const matches = row.snapshot_id === `schedule_activation_snapshot_${snapshot.snapshotDigest}` &&
    row.snapshot_version === snapshot.snapshotVersion && row.snapshot_digest === snapshot.snapshotDigest &&
    row.tenant_scope === snapshot.tenantScope && row.employee_id === snapshot.employeeId &&
    row.schedule_id === snapshot.scheduleId && row.activation_version === snapshot.activationVersion &&
    row.registration_version === snapshot.registrationVersion && row.schedule_version === snapshot.scheduleVersion &&
    row.created_at === snapshot.createdAt && row.snapshot_contract_version === snapshot.contractVersion &&
    (snapshot.contractVersion !== SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V2
      ? row.acceptance_candidate_digest === null && row.acceptance_revision_digest === null &&
        row.acceptance_proof_digest === null && row.processing_authority_digest === null
      : row.acceptance_candidate_digest === snapshot.approval.acceptanceCandidateDigest &&
        row.acceptance_revision_digest === snapshot.approval.acceptanceRevisionDigest &&
        row.acceptance_proof_digest === snapshot.approval.proofDigest &&
        row.processing_authority_digest === snapshot.processingAuthorityDigest);
  if (!matches) throw controlError("schedule_control_activation_snapshot_binding_mismatch");
  return deepFreeze({
    snapshotId: row.snapshot_id,
    snapshotVersion: row.snapshot_version,
    snapshotDigest: row.snapshot_digest,
    snapshot,
  });
}

function rowToScannerLease(row) {
  return deepFreeze({
    tenantScope: row.tenant_scope,
    employeeId: row.employee_id,
    scheduleId: row.schedule_id,
    leaseId: row.scanner_lease_id,
    ownerDigest: row.scanner_owner_digest,
    fencingToken: row.scanner_fencing_token,
    leaseExpiresAt: row.scanner_lease_expires_at,
    cursorAfter: row.cursor_after,
    activationVersion: row.activation_version,
  });
}

function rowToIntent(row) {
  return deepFreeze({
    ...(row.manual_request_digest != null ? { manualRequestDigest: row.manual_request_digest } : {}),
    runId: row.run_id,
    intentVersion: row.intent_version,
    tenantScope: row.tenant_scope,
    employeeId: row.employee_id,
    scheduleId: row.schedule_id,
    activationVersion: row.activation_version,
    activationSnapshotId: row.activation_snapshot_id,
    activationSnapshotDigest: row.activation_snapshot_digest,
    scheduleVersion: row.schedule_version,
    schedulePolicyDigest: row.schedule_policy_digest,
    executionContractDigest: row.execution_contract_digest,
    scheduledFor: row.scheduled_for,
    expectedTriggerId: row.expected_trigger_id,
    expectedExecutionTaskId: row.expected_execution_task_id,
    executionTaskId: row.execution_task_id,
    intentState: row.intent_state,
    overlapOutcome: row.overlap_outcome,
    scannerFencingToken: row.scanner_fencing_token,
    observedTaskStatus: row.observed_task_status,
    lastErrorCode: row.last_error_code,
    preparedAt: row.prepared_at,
    submittedAt: row.submitted_at,
    reconciledAt: row.reconciled_at,
    terminalAt: row.terminal_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function normalizeRunResultReceiptCandidate(value, { employeeId, scheduleId }) {
  const outcome = enumValue(value.outcome, RUN_RESULT_OUTCOMES, "schedule_control_run_result_outcome_invalid");
  const receiptEffectState = enumValue(
    value.receiptEffectState,
    RUN_RECEIPT_EFFECT_STATES,
    "schedule_control_run_result_effect_state_invalid",
  );
  const resultEvidenceDigest = value.resultEvidenceDigest === null
    ? null
    : digest(value.resultEvidenceDigest, "resultEvidenceDigest");
  const validOutcome = outcome === "parsed_result"
    ? resultEvidenceDigest !== null
    : outcome === "unknown"
      ? receiptEffectState === "reconcile_required" && resultEvidenceDigest === null
      : outcome === "no_result_safe"
        ? receiptEffectState === "settled" && resultEvidenceDigest === null
        : resultEvidenceDigest === null;
  if (!validOutcome) throw controlError("schedule_control_run_result_evidence_invalid");
  const lease = normalizeDualRunLeaseIdentity(value);
  const body = {
    contractVersion: "schedule-run-result-receipt.v1",
    receiptVersion: 1,
    tenantScope: token(value.tenantScope, "tenantScope"),
    runId: token(value.runId, "runId"),
    employeeId: token(employeeId, "employeeId"),
    scheduleId: token(scheduleId, "scheduleId"),
    baseIntentVersion: positiveInteger(value.expectedIntentVersion, "expectedIntentVersion"),
    baseExecutionVersion: positiveInteger(value.expectedExecutionVersion, "expectedExecutionVersion"),
    executionTaskId: token(value.executionTaskId, "executionTaskId"),
    activationSnapshotId: token(value.activationSnapshotId, "activationSnapshotId"),
    activationSnapshotDigest: digest(value.activationSnapshotDigest, "activationSnapshotDigest"),
    leaseId: lease.leaseId,
    ownerDigest: lease.ownerDigest,
    fencingToken: lease.fencingToken,
    taskLeaseId: lease.taskLeaseId,
    taskOwnerDigest: lease.taskOwnerDigest,
    taskFencingToken: lease.taskFencingToken,
    leaseBindingDigest: digestCanonical({
      contractVersion: "schedule-run-dual-lease-binding.v1",
      leaseId: lease.leaseId,
      ownerDigest: lease.ownerDigest,
      fencingToken: lease.fencingToken,
      taskLeaseId: lease.taskLeaseId,
      taskOwnerDigest: lease.taskOwnerDigest,
      taskFencingToken: lease.taskFencingToken,
    }),
    operationReceiptEvidenceDigest: digest(
      value.operationReceiptEvidenceDigest,
      "operationReceiptEvidenceDigest",
    ),
    receiptEffectState,
    outcome,
    resultEvidenceDigest,
  };
  return deepFreeze({
    ...body,
    resultReceiptDigest: digestCanonical(body),
    recordedAt: canonicalTimestamp(value.recordedAt, "recordedAt"),
  });
}

function requireResultProcessingOutcomeResolution(value) {
  requireExactObject(
    value,
    INTERNAL_PROCESSING_OUTCOME_FIELDS,
    "schedule_control_run_result_processing_outcome_invalid",
  );
  if (value.contractVersion !== "schedule-result-processing-outcome-internal-evidence.v1" ||
    value.evidenceBoundary !== "internal_only") {
    throw controlError("schedule_control_run_result_processing_outcome_invalid");
  }
  requireExactObject(
    value.binding,
    INTERNAL_PROCESSING_BINDING_FIELDS,
    "schedule_control_run_result_processing_outcome_invalid",
  );
  requireExactObject(
    value.outcome,
    INTERNAL_PROCESSING_EVIDENCE_FIELDS,
    "schedule_control_run_result_processing_outcome_invalid",
  );
  if (value.binding.contractVersion !== "schedule-result-processing-outcome-binding.v1" ||
    value.outcome.contractVersion !== "schedule-result-processing-outcome-evidence.v1") {
    throw controlError("schedule_control_run_result_processing_outcome_invalid");
  }
  const state = enumValue(
    value.outcome.state,
    new Set(["parsed_result", "parse_failed", "unknown"]),
    "schedule_control_run_result_processing_outcome_invalid",
  );
  const resultEvidenceDigest = value.outcome.resultEvidenceDigest === null
    ? null
    : digest(value.outcome.resultEvidenceDigest, "resultEvidenceDigest");
  const safeFailureCode = value.outcome.safeFailureCode === null
    ? null
    : token(value.outcome.safeFailureCode, "safeFailureCode");
  const outcomeShapeValid = state === "parsed_result"
    ? resultEvidenceDigest !== null && safeFailureCode === null
    : resultEvidenceDigest === null && safeFailureCode !== null;
  if (!outcomeShapeValid) {
    throw controlError("schedule_control_run_result_processing_outcome_invalid");
  }
  return deepFreeze({
    contractVersion: value.contractVersion,
    evidenceBoundary: value.evidenceBoundary,
    binding: {
      contractVersion: value.binding.contractVersion,
      tenantScope: token(value.binding.tenantScope, "binding.tenantScope"),
      employeeId: token(value.binding.employeeId, "binding.employeeId"),
      scheduleId: token(value.binding.scheduleId, "binding.scheduleId"),
      runId: token(value.binding.runId, "binding.runId"),
      canonicalTaskId: token(value.binding.canonicalTaskId, "binding.canonicalTaskId"),
      triggerId: token(value.binding.triggerId, "binding.triggerId"),
      scheduledFor: canonicalTimestamp(value.binding.scheduledFor, "binding.scheduledFor"),
      activationVersion: positiveInteger(value.binding.activationVersion, "binding.activationVersion"),
      activationSnapshotId: token(value.binding.activationSnapshotId, "binding.activationSnapshotId"),
      activationSnapshotDigest: digest(value.binding.activationSnapshotDigest, "binding.activationSnapshotDigest"),
      processingAuthorityDigest: digest(value.binding.processingAuthorityDigest, "binding.processingAuthorityDigest"),
      resultContractDigest: digest(value.binding.resultContractDigest, "binding.resultContractDigest"),
      alertContractDigest: digest(value.binding.alertContractDigest, "binding.alertContractDigest"),
      retentionDefinitionDigest: digest(
        value.binding.retentionDefinitionDigest,
        "binding.retentionDefinitionDigest",
      ),
      ingestRef: token(value.binding.ingestRef, "binding.ingestRef"),
      ingestEvidenceDigest: digest(value.binding.ingestEvidenceDigest, "binding.ingestEvidenceDigest"),
      providerAttemptEvidenceDigest: digest(
        value.binding.providerAttemptEvidenceDigest,
        "binding.providerAttemptEvidenceDigest",
      ),
      runLeaseBindingDigest: digest(value.binding.runLeaseBindingDigest, "binding.runLeaseBindingDigest"),
    },
    outcome: {
      contractVersion: value.outcome.contractVersion,
      state,
      processingEvidenceDigest: digest(
        value.outcome.processingEvidenceDigest,
        "outcome.processingEvidenceDigest",
      ),
      resultEvidenceDigest,
      safeFailureCode,
      processedAt: canonicalTimestamp(value.outcome.processedAt, "outcome.processedAt"),
    },
  });
}

function sameRunResultReceiptCandidate(stored, candidate) {
  const { recordedAt: storedRecordedAt, ...storedCanonical } = stored;
  const { recordedAt: candidateRecordedAt, ...candidateCanonical } = candidate;
  return Boolean(storedRecordedAt && candidateRecordedAt && isDeepStrictEqual(storedCanonical, candidateCanonical));
}

function projectScheduleRunTerminalEvidence({ receipt, canonicalTaskStatus } = {}) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
    throw controlError("schedule_control_run_terminal_evidence_invalid");
  }
  const outcome = enumValue(receipt.outcome, RUN_RESULT_OUTCOMES, "schedule_control_run_terminal_evidence_invalid");
  const effectState = enumValue(
    receipt.receiptEffectState,
    RUN_RECEIPT_EFFECT_STATES,
    "schedule_control_run_terminal_evidence_invalid",
  );
  const taskStatus = enumValue(
    canonicalTaskStatus,
    TERMINAL_TASK_STATUSES,
    "schedule_control_task_status_invalid",
  );
  const allowedStatus = (outcome === "parsed_result" && effectState === "settled" && taskStatus === "completed") ||
    (outcome === "parsed_result" && effectState === "reconcile_required" && taskStatus === "blocked") ||
    (outcome === "parse_failed" && effectState === "settled" && taskStatus === "failed") ||
    (outcome === "parse_failed" && effectState === "reconcile_required" && taskStatus === "blocked") ||
    (outcome === "no_result_safe" && effectState === "settled" && taskStatus === "blocked") ||
    (outcome === "unknown" && effectState === "reconcile_required" &&
      (taskStatus === "blocked" || taskStatus === "timed_out"));
  if (!allowedStatus) throw controlError("schedule_control_run_result_terminal_status_conflict");
  const body = {
    contractVersion: SCHEDULE_RUN_TERMINAL_EVIDENCE_CONTRACT_VERSION,
    tenantScope: token(receipt.tenantScope, "receipt.tenantScope"),
    runId: token(receipt.runId, "receipt.runId"),
    executionTaskId: token(receipt.executionTaskId, "receipt.executionTaskId"),
    activationSnapshotId: token(receipt.activationSnapshotId, "receipt.activationSnapshotId"),
    activationSnapshotDigest: digest(receipt.activationSnapshotDigest, "receipt.activationSnapshotDigest"),
    resultReceiptDigest: digest(receipt.resultReceiptDigest, "receipt.resultReceiptDigest"),
    outcome,
    receiptEffectState: effectState,
    resultEvidenceDigest: receipt.resultEvidenceDigest === null
      ? null
      : digest(receipt.resultEvidenceDigest, "receipt.resultEvidenceDigest"),
    operationReceiptEvidenceDigest: digest(
      receipt.operationReceiptEvidenceDigest,
      "receipt.operationReceiptEvidenceDigest",
    ),
    canonicalTaskStatus: taskStatus,
  };
  return deepFreeze({ ...body, terminalEvidenceDigest: digestCanonical(body) });
}

function rowToRunResultReceipt(row, intent) {
  let receipt;
  try {
    receipt = normalizeRunResultReceiptCandidate({
      tenantScope: row.tenant_scope,
      runId: row.run_id,
      expectedIntentVersion: row.base_intent_version,
      expectedExecutionVersion: row.base_execution_version,
      executionTaskId: row.execution_task_id,
      activationSnapshotId: row.activation_snapshot_id,
      activationSnapshotDigest: row.activation_snapshot_digest,
      leaseId: row.lease_id,
      ownerDigest: row.owner_digest,
      fencingToken: row.fencing_token,
      taskLeaseId: row.task_lease_id,
      taskOwnerDigest: row.task_owner_digest,
      taskFencingToken: row.task_fencing_token,
      operationReceiptEvidenceDigest: row.operation_receipt_evidence_digest,
      receiptEffectState: row.receipt_effect_state,
      outcome: row.outcome,
      resultEvidenceDigest: row.result_evidence_digest,
      recordedAt: row.recorded_at,
    }, {
      employeeId: row.employee_id,
      scheduleId: row.schedule_id,
    });
  } catch {
    throw controlError("schedule_control_run_result_receipt_corrupt");
  }
  if (!intent || row.employee_id !== intent.employee_id || row.schedule_id !== intent.schedule_id ||
    row.execution_task_id !== intent.execution_task_id ||
    row.activation_snapshot_id !== intent.activation_snapshot_id ||
    row.activation_snapshot_digest !== intent.activation_snapshot_digest ||
    row.receipt_version !== 1 || row.lease_binding_digest !== receipt.leaseBindingDigest ||
    row.result_receipt_digest !== receipt.resultReceiptDigest) {
    throw controlError("schedule_control_run_result_receipt_corrupt");
  }
  return receipt;
}

function rowToRunExecution(row) {
  if (!row || !RUN_EXECUTION_STATES.has(row.execution_state)) {
    throw controlError("schedule_control_run_execution_invalid");
  }
  const resultReceiptRequirement = enumValue(
    row.result_receipt_requirement,
    RUN_RESULT_RECEIPT_REQUIREMENTS,
    "schedule_control_run_result_receipt_requirement_invalid",
  );
  let resultReceiptDigest = null;
  let canonicalTerminalEvidenceDigest = null;
  try {
    resultReceiptDigest = row.result_receipt_digest === null
      ? null
      : digest(row.result_receipt_digest, "resultReceiptDigest");
    canonicalTerminalEvidenceDigest = row.canonical_terminal_evidence_digest === null
      ? null
      : digest(row.canonical_terminal_evidence_digest, "canonicalTerminalEvidenceDigest");
  } catch {
    throw controlError("schedule_control_run_execution_invalid");
  }
  if (resultReceiptDigest !== null && canonicalTerminalEvidenceDigest === null) {
    throw controlError("schedule_control_run_execution_invalid");
  }
  return deepFreeze({
    runId: row.run_id,
    executionVersion: row.execution_version,
    tenantScope: row.tenant_scope,
    employeeId: row.employee_id,
    scheduleId: row.schedule_id,
    executionTaskId: row.execution_task_id,
    activationVersion: row.activation_version,
    windowStart: row.window_start,
    windowEnd: row.window_end,
    executionState: row.execution_state,
    executionPhase: row.execution_phase,
    admissionOutcome: row.admission_outcome,
    leaseId: row.lease_id,
    ownerDigest: row.owner_digest,
    fencingToken: row.fencing_token,
    leaseExpiresAt: row.lease_expires_at,
    taskLeaseId: row.task_lease_id,
    taskOwnerDigest: row.task_owner_digest,
    taskFencingToken: row.task_fencing_token,
    taskLeaseExpiresAt: row.task_lease_expires_at,
    observedTaskStatus: row.observed_task_status,
    lastErrorCode: row.last_error_code,
    canonicalTaskRevision: row.canonical_task_revision,
    canonicalTaskStatus: row.canonical_task_status,
    effectState: row.effect_state,
    effectEvidenceDigest: row.effect_evidence_digest,
    resultReceiptRequirement,
    resultReceiptDigest,
    canonicalTerminalEvidenceDigest,
    claimedAt: row.claimed_at,
    reconcileBlockedAt: row.reconcile_blocked_at,
    releasedAt: row.released_at,
    finalizedAt: row.finalized_at,
    updatedAt: row.updated_at,
  });
}

function rowToCancelOutbox(row) {
  return deepFreeze({
    cancelId: row.cancel_id,
    outboxVersion: row.outbox_version,
    tenantScope: row.tenant_scope,
    employeeId: row.employee_id,
    scheduleId: row.schedule_id,
    runId: row.run_id,
    executionTaskId: row.execution_task_id,
    emergencyStopVersion: row.emergency_stop_version,
    activationVersion: row.activation_version,
    expectedTriggerId: row.expected_trigger_id,
    reasonCode: row.reason_code,
    state: row.outbox_state,
    dispatchState: row.outbox_state,
    reconcileState: row.reconcile_state,
    canonicalTaskRevision: row.canonical_task_revision,
    canonicalTaskStatus: row.canonical_task_status,
    effectState: row.effect_state,
    effectEvidenceDigest: row.effect_evidence_digest,
    createdAt: row.created_at,
    dispatchedAt: row.dispatched_at,
    reconciledAt: row.reconciled_at,
    updatedAt: row.updated_at,
  });
}

function rowToControlEvent(row) {
  return deepFreeze({
    eventId: row.event_id,
    tenantScope: row.tenant_scope,
    employeeId: row.employee_id,
    scheduleId: row.schedule_id,
    controlVersion: row.control_version,
    eventType: row.event_type,
    reasonCode: row.reason_code,
    safeReason: row.safe_reason,
    actor: {
      principalId: row.actor_principal_id,
      displayName: row.actor_display_name,
      nameStatus: row.actor_name_status,
      identitySource: row.actor_identity_source,
      resolvedAt: row.actor_resolved_at,
    },
    eventAt: row.event_at,
  });
}

function deterministicIntentIds(identity, scheduledFor, manualRequestDigest) {
  const slotDigest = scheduleTriggerSlotDigest({ ...identity, scheduledFor, manualRequestDigest });
  return {
    runId: `schedule_run_${slotDigest}`,
    triggerId: `schedule_trigger_${slotDigest}`,
    executionTaskId: `task_${slotDigest}`,
  };
}

function requireCurrentScannerLease(control, lease, now) {
  if (control.activation_state !== "active" || control.emergency_stop_active === 1 ||
    control.scanner_lease_id !== lease.leaseId || control.scanner_owner_digest !== lease.ownerDigest ||
    control.scanner_fencing_token !== lease.fencingToken || !control.scanner_lease_expires_at ||
    control.scanner_lease_expires_at <= now) {
    throw controlError("schedule_control_scanner_fenced");
  }
}

function normalizeIdentity({ tenantScope, employeeId, scheduleId }) {
  return {
    tenantScope: token(tenantScope, "tenantScope"),
    employeeId: token(employeeId, "employeeId"),
    scheduleId: token(scheduleId, "scheduleId"),
  };
}

function normalizeLeaseIdentity({ leaseId, ownerDigest, fencingToken }) {
  return {
    leaseId: token(leaseId, "leaseId"),
    ownerDigest: digest(ownerDigest, "ownerDigest"),
    fencingToken: positiveInteger(fencingToken, "fencingToken"),
  };
}

function normalizeRunLeaseIdentity({ leaseId, ownerDigest, fencingToken, taskFencingToken }) {
  return {
    leaseId: token(leaseId, "leaseId"),
    ownerDigest: digest(ownerDigest, "ownerDigest"),
    fencingToken: positiveInteger(fencingToken, "fencingToken"),
    taskFencingToken: positiveInteger(taskFencingToken, "taskFencingToken"),
  };
}

function normalizeDualRunLeaseIdentity({
  leaseId,
  ownerDigest,
  fencingToken,
  taskLeaseId,
  taskOwnerDigest,
  taskFencingToken,
}) {
  return {
    ...normalizeRunLeaseIdentity({ leaseId, ownerDigest, fencingToken, taskFencingToken }),
    taskLeaseId: token(taskLeaseId, "taskLeaseId"),
    taskOwnerDigest: digest(taskOwnerDigest, "taskOwnerDigest"),
  };
}

function normalizeControlBinding({
  executionContractDigest,
  maxConcurrentRuns,
  overlapWindowMinutes,
  registrationVersion,
  schedulePolicyDigest,
  scheduleVersion,
}) {
  return {
    registrationVersion: positiveInteger(registrationVersion, "registrationVersion"),
    scheduleVersion: token(scheduleVersion, "scheduleVersion"),
    schedulePolicyDigest: digest(schedulePolicyDigest, "schedulePolicyDigest"),
    executionContractDigest: digest(executionContractDigest, "executionContractDigest"),
    maxConcurrentRuns: boundedInteger(maxConcurrentRuns, 1, 100, "maxConcurrentRuns"),
    overlapWindowMinutes: boundedInteger(overlapWindowMinutes, 0, 1440, "overlapWindowMinutes"),
  };
}

function requireSameControlBinding(control, binding) {
  if (!controlBindingMatches(control, binding)) throw controlError("schedule_control_registration_changed");
}

function controlBindingMatches(control, binding) {
  return control.registration_version === binding.registrationVersion &&
    control.schedule_version === binding.scheduleVersion &&
    control.schedule_policy_digest === binding.schedulePolicyDigest &&
    control.execution_contract_digest === binding.executionContractDigest &&
    control.max_concurrent_runs === binding.maxConcurrentRuns &&
    control.overlap_window_minutes === binding.overlapWindowMinutes;
}

function normalizeControlAudit({ actor, safeReason }) {
  if (!actor || typeof actor !== "object" || Array.isArray(actor)) {
    throw controlError("schedule_control_actor_invalid");
  }
  const nameStatus = enumValue(actor.nameStatus, new Set(["verified", "unresolved"]), "schedule_control_actor_invalid");
  const resolvedAt = actor.resolvedAt === null || actor.resolvedAt === undefined
    ? null
    : canonicalTimestamp(actor.resolvedAt, "actor.resolvedAt");
  return {
    actorPrincipalId: token(actor.principalId, "actor.principalId", 160),
    actorDisplayName: safeLine(actor.displayName, "actor.displayName", 120),
    actorNameStatus: nameStatus,
    actorIdentitySource: token(actor.identitySource, "actor.identitySource", 120),
    actorResolvedAt: resolvedAt,
    safeReason: safeLine(safeReason, "safeReason", 300),
  };
}

function requireCancelCanonicalEvidence({ effectState, taskRevision, taskStatus }) {
  if (taskStatus === "pre_canceled") {
    if (taskRevision !== 0 || effectState !== "safe_terminal") {
      throw controlError("schedule_control_cancel_terminal_evidence_invalid");
    }
    return;
  }
  if (taskRevision < 1) throw controlError("schedule_control_cancel_terminal_evidence_invalid");
}

function isCancellationTerminalStatus(value) {
  return value === "pre_canceled" || TERMINAL_TASK_STATUSES.has(value);
}


export {
  SCHEDULE_CONTROL_REPOSITORY_CONTRACT_VERSION,
  SCHEDULE_RUN_TERMINAL_EVIDENCE_CONTRACT_VERSION,
  createSqliteScheduleControlRepository,
  projectScheduleRunTerminalEvidence,
};
