import { normalizeReusableArtifactGrant } from "./reusable-artifact-grant-contract-v1.mjs";
import { normalizedExecutionTaskNow, executionTaskError, requiredExecutionTaskToken } from "./runtime-task-contract-v1.mjs";
import { rowToReusableArtifactGrantRecord, reusableArtifactActorIdentity, reusableArtifactGrantSelectSql } from "./runtime-task-sqlite-artifact-support.mjs";
import { rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteGrants({ database }) {

  function saveReusableArtifactGrant({ grant, now = new Date() } = {}) {
    const normalized = normalizeReusableArtifactGrant(grant);
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      const existing = readReusableArtifactGrantRow({
        tenantScope: normalized.tenantScope,
        actorIssuer: normalized.actorIssuer,
        actorSubjectDigest: normalized.actorSubjectDigest,
        grantId: normalized.grantId,
        includeExpired: true,
      });
      if (existing) {
        const record = rowToReusableArtifactGrantRecord(existing);
        if (record.grant.artifactId !== normalized.artifactId ||
          record.grant.sourceTaskId !== normalized.sourceTaskId || record.grant.scopeType !== normalized.scopeType) {
          throw executionTaskError("reusable_artifact_grant_conflict", "reusable Artifact grant identity conflicts with stored authority");
        }
        database.exec("COMMIT");
        return record;
      }
      const source = database.prepare(`
        SELECT artifact.*, task.status AS task_status, object.size_bytes AS object_size_bytes,
          lifecycle.state AS object_lifecycle_state, retirement.retired_at AS artifact_retired_at
        FROM execution_task_artifacts artifact
        INNER JOIN execution_tasks task
          ON task.tenant_scope = artifact.tenant_scope AND task.task_id = artifact.task_id
        INNER JOIN execution_artifact_objects object
          ON object.tenant_scope = artifact.tenant_scope AND object.sha256 = artifact.object_sha256
        INNER JOIN execution_artifact_object_lifecycle lifecycle
          ON lifecycle.tenant_scope = object.tenant_scope AND lifecycle.object_sha256 = object.sha256
        LEFT JOIN execution_artifact_ref_retirements retirement
          ON retirement.tenant_scope = artifact.tenant_scope AND retirement.artifact_id = artifact.artifact_id
        WHERE artifact.tenant_scope = ? AND artifact.task_id = ? AND artifact.artifact_id = ?
          AND task.actor_issuer = ? AND task.actor_subject_digest = ?
      `).get(
        normalized.tenantScope,
        normalized.sourceTaskId,
        normalized.artifactId,
        normalized.actorIssuer,
        normalized.actorSubjectDigest,
      );
      if (!source || source.task_status !== "completed" || source.expires_at <= nowIso ||
        source.artifact_retired_at || source.object_lifecycle_state !== "present" ||
        source.size_bytes !== source.object_size_bytes) {
        throw executionTaskError("reusable_artifact_source_unavailable", "reusable Artifact source is unavailable");
      }
      database.prepare(`
        INSERT INTO execution_reusable_artifact_grants (
          tenant_scope, grant_id, contract_version, actor_issuer, actor_subject_digest,
          scope_type, source_task_id, artifact_id, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        normalized.tenantScope,
        normalized.grantId,
        normalized.contractVersion,
        normalized.actorIssuer,
        normalized.actorSubjectDigest,
        normalized.scopeType,
        normalized.sourceTaskId,
        normalized.artifactId,
        normalized.createdAt,
        normalized.expiresAt,
      );
      const stored = readReusableArtifactGrantRow({
        tenantScope: normalized.tenantScope,
        actorIssuer: normalized.actorIssuer,
        actorSubjectDigest: normalized.actorSubjectDigest,
        grantId: normalized.grantId,
        includeExpired: true,
      });
      database.exec("COMMIT");
      return rowToReusableArtifactGrantRecord(stored);
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function listReusableArtifactGrants({
    tenantScope,
    actorIssuer,
    actorSubjectDigest,
    now = new Date(),
    limit = 50,
  } = {}) {
    const identity = reusableArtifactActorIdentity({ tenantScope, actorIssuer, actorSubjectDigest });
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 100));
    return database.prepare(`${reusableArtifactGrantSelectSql()}
      WHERE grant.tenant_scope = ? AND grant.actor_issuer = ? AND grant.actor_subject_digest = ?
        AND grant.expires_at > ? AND lifecycle.state = 'present'
      ORDER BY grant.created_at DESC, grant.grant_id ASC
      LIMIT ?
    `).all(
      identity.tenantScope,
      identity.actorIssuer,
      identity.actorSubjectDigest,
      normalizedExecutionTaskNow(now),
      safeLimit,
    ).map(rowToReusableArtifactGrantRecord);
  }

  function readReusableArtifactGrant({ tenantScope, actorIssuer, actorSubjectDigest, grantId, now = new Date() } = {}) {
    const identity = reusableArtifactActorIdentity({ tenantScope, actorIssuer, actorSubjectDigest });
    const row = readReusableArtifactGrantRow({
      ...identity,
      grantId: requiredExecutionTaskToken(grantId, "grantId", 160),
      now: normalizedExecutionTaskNow(now),
    });
    return row ? rowToReusableArtifactGrantRecord(row) : null;
  }

  function readReusableArtifactGrantRow({
    tenantScope,
    actorIssuer,
    actorSubjectDigest,
    grantId,
    now = "",
    includeExpired = false,
  }) {
    return database.prepare(`${reusableArtifactGrantSelectSql()}
      WHERE grant.tenant_scope = ? AND grant.actor_issuer = ? AND grant.actor_subject_digest = ?
        AND grant.grant_id = ? ${includeExpired ? "" : "AND grant.expires_at > ? AND lifecycle.state = 'present'"}
    `).get(
      tenantScope,
      actorIssuer,
      actorSubjectDigest,
      grantId,
      ...(!includeExpired ? [now] : []),
    ) || null;
  }

  return { saveReusableArtifactGrant, listReusableArtifactGrants, readReusableArtifactGrant, readReusableArtifactGrantRow };
}
