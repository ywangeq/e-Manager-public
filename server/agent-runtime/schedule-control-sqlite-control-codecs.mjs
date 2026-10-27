import { deepFreeze, controlError, positiveInteger, token, digest, boundedInteger, enumValue, canonicalTimestamp, safeLine } from "./schedule-control-sqlite-helpers.mjs";
import { SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION, normalizeScheduleActivationSnapshot, SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V2, normalizeScheduleActivationSnapshotV2, SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3, normalizeScheduleActivationSnapshotV3 } from "./schedule-activation-snapshot.mjs";
import { controlBindingMatches } from "./schedule-control-sqlite-operation-support.mjs";

export function rowToControl(row) {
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

export function rowToActivationSnapshot(row) {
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

export function rowToControlEvent(row) {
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

export function normalizeControlBinding({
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

export function requireSameControlBinding(control, binding) {
  if (!controlBindingMatches(control, binding)) throw controlError("schedule_control_registration_changed");
}

export function normalizeControlAudit({ actor, safeReason }) {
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
