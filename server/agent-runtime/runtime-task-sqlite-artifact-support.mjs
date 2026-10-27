import { executionTaskError, requiredExecutionTaskToken, requiredExecutionTaskDigest, normalizedExecutionTaskNow } from "./runtime-task-contract-v1.mjs";
import { requiredNonNegativeInteger, boundedPositiveInteger } from "./runtime-task-sqlite-common-support.mjs";
import { normalizeReusableArtifactGrant } from "./reusable-artifact-grant-contract-v1.mjs";
import { rowToArtifactRef } from "./sqlite-runtime-task-row-codecs.mjs";

export const MAX_ARTIFACT_REFS_PER_TASK = 100;

export const MAX_ARTIFACT_BYTES_PER_TASK = 512 * 1024 * 1024;

export const MAX_ARTIFACT_OBJECT_BYTES_PER_TENANT = 10 * 1024 * 1024 * 1024;

export const ARTIFACT_CLEANUP_RESULT_CODES = new Set([
  "delete_pending",
  "deleted",
  "integrity_invalid",
  "object_missing",
  "object_state_invalid",
  "reference_changed",
]);

export function artifactObjectCleanupCandidateSelectSql() {
  return `
    SELECT object.tenant_scope, object.sha256 AS object_sha256, object.size_bytes,
      lifecycle.state, lifecycle.generation, lifecycle.attempt_count,
      lifecycle.last_result_code, lifecycle.cleanup_requested_at,
      lifecycle.updated_at, lifecycle.deleted_at,
      CASE WHEN EXISTS (
        SELECT 1 FROM execution_task_artifacts integrity_artifact
        WHERE integrity_artifact.tenant_scope = object.tenant_scope
          AND integrity_artifact.object_sha256 = object.sha256
          AND (
            integrity_artifact.sha256 <> object.sha256
            OR integrity_artifact.size_bytes <> object.size_bytes
          )
      ) THEN 0 ELSE 1 END AS integrity_valid
    FROM execution_artifact_objects object
    INNER JOIN execution_artifact_object_lifecycle lifecycle
      ON lifecycle.tenant_scope = object.tenant_scope AND lifecycle.object_sha256 = object.sha256
  `;
}

export function rowToArtifactObjectCleanupCandidate(row) {
  const state = String(row.state || "");
  if (!["present", "delete_pending", "deleted", "reconcile_required"].includes(state)) {
    throw executionTaskError("artifact_object_lifecycle_invalid", "artifact object lifecycle state is invalid");
  }
  return Object.freeze({
    tenantScope: requiredExecutionTaskToken(row.tenant_scope, "tenantScope", 160),
    objectSha256: requiredExecutionTaskDigest(row.object_sha256, "objectSha256"),
    sizeBytes: requiredPositiveArtifactSize(row.size_bytes),
    integrityValid: row.integrity_valid === 1,
    state,
    generation: requiredNonNegativeInteger(row.generation, "generation"),
    attemptCount: requiredNonNegativeInteger(row.attempt_count, "attemptCount"),
    lastResultCode: row.last_result_code || null,
    cleanupRequestedAt: row.cleanup_requested_at || null,
    updatedAt: normalizedExecutionTaskNow(row.updated_at),
    deletedAt: row.deleted_at || null,
  });
}

export function reusableArtifactGrantSelectSql() {
  return `
    SELECT
      grant.tenant_scope AS grant_tenant_scope,
      grant.grant_id,
      grant.contract_version AS grant_contract_version,
      grant.actor_issuer,
      grant.actor_subject_digest,
      grant.scope_type,
      grant.source_task_id,
      grant.artifact_id AS grant_artifact_id,
      grant.created_at AS grant_created_at,
      grant.expires_at AS grant_expires_at,
      artifact.contract_version AS artifact_contract_version,
      artifact.task_id AS artifact_task_id,
      artifact.employee_id AS artifact_employee_id,
      artifact.file_name AS artifact_file_name,
      artifact.mime_type AS artifact_mime_type,
      artifact.size_bytes AS artifact_size_bytes,
      artifact.sha256 AS artifact_sha256,
      artifact.object_sha256,
      artifact.created_at AS artifact_created_at,
      artifact.expires_at AS artifact_expires_at,
      artifact.visibility_scope AS artifact_visibility_scope,
      object.size_bytes AS object_size_bytes,
      lifecycle.state AS object_lifecycle_state
    FROM execution_reusable_artifact_grants grant
    INNER JOIN execution_task_artifacts artifact
      ON artifact.tenant_scope = grant.tenant_scope
      AND artifact.task_id = grant.source_task_id
      AND artifact.artifact_id = grant.artifact_id
    INNER JOIN execution_artifact_objects object
      ON object.tenant_scope = artifact.tenant_scope AND object.sha256 = artifact.object_sha256
    INNER JOIN execution_artifact_object_lifecycle lifecycle
      ON lifecycle.tenant_scope = object.tenant_scope AND lifecycle.object_sha256 = object.sha256
  `;
}

export function rowToReusableArtifactGrantRecord(row) {
  const grant = normalizeReusableArtifactGrant({
    contractVersion: row.grant_contract_version,
    tenantScope: row.grant_tenant_scope,
    grantId: row.grant_id,
    actorIssuer: row.actor_issuer,
    actorSubjectDigest: row.actor_subject_digest,
    scopeType: row.scope_type,
    sourceTaskId: row.source_task_id,
    artifactId: row.grant_artifact_id,
    createdAt: row.grant_created_at,
    expiresAt: row.grant_expires_at,
  });
  const artifact = rowToArtifactRef({
    artifact_id: row.grant_artifact_id,
    contract_version: row.artifact_contract_version,
    task_id: row.artifact_task_id,
    employee_id: row.artifact_employee_id,
    file_name: row.artifact_file_name,
    mime_type: row.artifact_mime_type,
    size_bytes: row.artifact_size_bytes,
    sha256: row.artifact_sha256,
    created_at: row.artifact_created_at,
    expires_at: row.artifact_expires_at,
    visibility_scope: row.artifact_visibility_scope,
  });
  return Object.freeze({
    artifact,
    grant,
    objectSha256: row.object_sha256,
    objectSizeBytes: row.object_size_bytes,
    objectState: row.object_lifecycle_state,
  });
}

export function reusableArtifactActorIdentity({ tenantScope, actorIssuer, actorSubjectDigest } = {}) {
  return Object.freeze({
    tenantScope: requiredExecutionTaskToken(tenantScope, "tenantScope", 160),
    actorIssuer: requiredExecutionTaskToken(actorIssuer, "actorIssuer", 160),
    actorSubjectDigest: requiredExecutionTaskDigest(actorSubjectDigest, "actorSubjectDigest"),
  });
}

export function sameArtifactPublication(existing, requested) {
  return existing.artifactId === requested.artifactId &&
    existing.contractVersion === requested.contractVersion &&
    existing.taskId === requested.taskId &&
    existing.employeeId === requested.employeeId &&
    existing.fileName === requested.fileName &&
    existing.mimeType === requested.mimeType &&
    existing.sizeBytes === requested.sizeBytes &&
    existing.sha256 === requested.sha256 &&
    existing.visibilityScope === requested.visibilityScope;
}

export function boundedArtifactCleanupLimit(value) {
  return boundedPositiveInteger(value, "artifact cleanup limit", 1, 500);
}

export function requiredPositiveArtifactSize(value) {
  const normalized = Number(value);
  if (!Number.isSafeInteger(normalized) || normalized <= 0) {
    throw executionTaskError("artifact_object_size_invalid", "artifact object size must be a positive integer");
  }
  return normalized;
}

export function artifactCleanupResultCode(value) {
  const normalized = String(value || "").trim();
  if (!ARTIFACT_CLEANUP_RESULT_CODES.has(normalized)) {
    throw executionTaskError("artifact_cleanup_result_code_invalid", "artifact cleanup result code is invalid");
  }
  return normalized;
}
