import { normalizedExecutionTaskNow, requiredExecutionTaskToken, requiredExecutionTaskDigest } from "./runtime-task-contract-v1.mjs";
import { boundedArtifactCleanupLimit, artifactObjectCleanupCandidateSelectSql, rowToArtifactObjectCleanupCandidate, requiredPositiveArtifactSize, artifactCleanupResultCode } from "./runtime-task-sqlite-artifact-support.mjs";
import { normalizeReusableArtifactGrant } from "./reusable-artifact-grant-contract-v1.mjs";
import { rowToArtifactRef } from "./sqlite-runtime-task-row-codecs.mjs";
import { rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";
import { requiredNonNegativeInteger, requiredPositiveInteger } from "./runtime-task-sqlite-common-support.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteArtifactRetention({ database }) {

  function retireExpiredArtifactAuthorities({ now = new Date(), limit = 100 } = {}) {
    const nowIso = normalizedExecutionTaskNow(now);
    const safeLimit = boundedArtifactCleanupLimit(limit);
    database.exec("BEGIN IMMEDIATE");
    try {
      const expiredGrants = database.prepare(`
        SELECT * FROM execution_reusable_artifact_grants
        WHERE expires_at <= ?
        ORDER BY expires_at ASC, tenant_scope ASC, grant_id ASC
        LIMIT ?
      `).all(nowIso, safeLimit);
      let grantsDeleted = 0;
      for (const row of expiredGrants) {
        normalizeReusableArtifactGrant({
          contractVersion: row.contract_version,
          tenantScope: row.tenant_scope,
          grantId: row.grant_id,
          actorIssuer: row.actor_issuer,
          actorSubjectDigest: row.actor_subject_digest,
          scopeType: row.scope_type,
          sourceTaskId: row.source_task_id,
          artifactId: row.artifact_id,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
        });
        grantsDeleted += database.prepare(`
          DELETE FROM execution_reusable_artifact_grants
          WHERE tenant_scope = ? AND grant_id = ? AND expires_at <= ?
        `).run(row.tenant_scope, row.grant_id, nowIso).changes;
      }
      const expiredArtifacts = database.prepare(`
        SELECT artifact.*, object.size_bytes AS object_size_bytes
        FROM execution_task_artifacts artifact
        INNER JOIN execution_artifact_objects object
          ON object.tenant_scope = artifact.tenant_scope AND object.sha256 = artifact.object_sha256
        LEFT JOIN execution_artifact_ref_retirements retirement
          ON retirement.tenant_scope = artifact.tenant_scope AND retirement.artifact_id = artifact.artifact_id
        WHERE artifact.expires_at <= ? AND retirement.artifact_id IS NULL
        ORDER BY artifact.expires_at ASC, artifact.tenant_scope ASC, artifact.artifact_id ASC
        LIMIT ?
      `).all(nowIso, safeLimit);
      let artifactsRetired = 0;
      let integrityBlocked = 0;
      for (const row of expiredArtifacts) {
        const artifact = rowToArtifactRef(row);
        if (artifact.sizeBytes !== row.object_size_bytes || artifact.sha256 !== row.object_sha256) {
          integrityBlocked += 1;
          continue;
        }
        artifactsRetired += database.prepare(`
          INSERT INTO execution_artifact_ref_retirements (
            tenant_scope, artifact_id, contract_version, retired_at, reason_code
          ) VALUES (?, ?, 'artifact-ref-retirement.v1', ?, 'ttl_expired')
          ON CONFLICT(tenant_scope, artifact_id) DO NOTHING
        `).run(row.tenant_scope, artifact.artifactId, nowIso).changes;
      }
      database.exec("COMMIT");
      return Object.freeze({ artifactsRetired, grantsDeleted, integrityBlocked });
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function listArtifactObjectCleanupCandidates({ limit = 100 } = {}) {
    return database.prepare(`${artifactObjectCleanupCandidateSelectSql()}
      WHERE lifecycle.state <> 'deleted'
        AND NOT EXISTS (
          SELECT 1 FROM execution_task_artifacts active_artifact
          LEFT JOIN execution_artifact_ref_retirements active_retirement
            ON active_retirement.tenant_scope = active_artifact.tenant_scope
            AND active_retirement.artifact_id = active_artifact.artifact_id
          WHERE active_artifact.tenant_scope = object.tenant_scope
            AND active_artifact.object_sha256 = object.sha256
            AND active_retirement.artifact_id IS NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM execution_reusable_artifact_grants active_grant
          INNER JOIN execution_task_artifacts grant_artifact
            ON grant_artifact.tenant_scope = active_grant.tenant_scope
            AND grant_artifact.task_id = active_grant.source_task_id
            AND grant_artifact.artifact_id = active_grant.artifact_id
          WHERE grant_artifact.tenant_scope = object.tenant_scope
            AND grant_artifact.object_sha256 = object.sha256
        )
      ORDER BY CASE lifecycle.state WHEN 'delete_pending' THEN 0 WHEN 'reconcile_required' THEN 1 ELSE 2 END,
        lifecycle.updated_at ASC, object.tenant_scope ASC, object.sha256 ASC
      LIMIT ?
    `).all(boundedArtifactCleanupLimit(limit)).map(rowToArtifactObjectCleanupCandidate);
  }

  function readArtifactObjectCleanupCandidate({ tenantScope, objectSha256 } = {}) {
    const row = database.prepare(`${artifactObjectCleanupCandidateSelectSql()}
      WHERE object.tenant_scope = ? AND object.sha256 = ?
        AND lifecycle.state <> 'deleted'
        AND NOT EXISTS (
          SELECT 1 FROM execution_task_artifacts active_artifact
          LEFT JOIN execution_artifact_ref_retirements active_retirement
            ON active_retirement.tenant_scope = active_artifact.tenant_scope
            AND active_retirement.artifact_id = active_artifact.artifact_id
          WHERE active_artifact.tenant_scope = object.tenant_scope
            AND active_artifact.object_sha256 = object.sha256
            AND active_retirement.artifact_id IS NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM execution_reusable_artifact_grants active_grant
          INNER JOIN execution_task_artifacts grant_artifact
            ON grant_artifact.tenant_scope = active_grant.tenant_scope
            AND grant_artifact.task_id = active_grant.source_task_id
            AND grant_artifact.artifact_id = active_grant.artifact_id
          WHERE grant_artifact.tenant_scope = object.tenant_scope
            AND grant_artifact.object_sha256 = object.sha256
        )
    `).get(
      requiredExecutionTaskToken(tenantScope, "tenantScope", 160),
      requiredExecutionTaskDigest(objectSha256, "objectSha256"),
    );
    return row ? rowToArtifactObjectCleanupCandidate(row) : null;
  }

  function beginArtifactObjectCleanup({
    tenantScope,
    objectSha256,
    expectedSizeBytes,
    now = new Date(),
  } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeObjectSha256 = requiredExecutionTaskDigest(objectSha256, "objectSha256");
    const safeExpectedSizeBytes = requiredPositiveArtifactSize(expectedSizeBytes);
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      const candidate = readArtifactObjectCleanupCandidate({
        tenantScope: safeTenantScope,
        objectSha256: safeObjectSha256,
      });
      if (!candidate || !candidate.integrityValid || candidate.sizeBytes !== safeExpectedSizeBytes ||
        !["present", "reconcile_required"].includes(candidate.state)) {
        database.exec("COMMIT");
        return null;
      }
      const nextGeneration = candidate.generation + 1;
      const updated = database.prepare(`
        UPDATE execution_artifact_object_lifecycle
        SET state = 'delete_pending', generation = ?, attempt_count = attempt_count + 1,
          last_result_code = 'delete_pending', cleanup_requested_at = ?, updated_at = ?, deleted_at = NULL
        WHERE tenant_scope = ? AND object_sha256 = ? AND generation = ?
          AND state IN ('present', 'reconcile_required')
      `).run(
        nextGeneration,
        nowIso,
        nowIso,
        safeTenantScope,
        safeObjectSha256,
        candidate.generation,
      );
      if (updated.changes !== 1) {
        database.exec("COMMIT");
        return null;
      }
      database.exec("COMMIT");
      return Object.freeze({ ...candidate, state: "delete_pending", generation: nextGeneration });
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function markArtifactObjectReconcileRequired({
    tenantScope,
    objectSha256,
    generation = null,
    resultCode,
    now = new Date(),
  } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeObjectSha256 = requiredExecutionTaskDigest(objectSha256, "objectSha256");
    const safeResultCode = artifactCleanupResultCode(resultCode);
    const nowIso = normalizedExecutionTaskNow(now);
    const safeGeneration = generation === null ? null : requiredNonNegativeInteger(generation, "generation");
    const result = database.prepare(`
      UPDATE execution_artifact_object_lifecycle
      SET state = 'reconcile_required', attempt_count = attempt_count + 1,
        last_result_code = ?, cleanup_requested_at = NULL, updated_at = ?, deleted_at = NULL
      WHERE tenant_scope = ? AND object_sha256 = ? AND state <> 'deleted'
        ${safeGeneration === null ? "" : "AND generation = ?"}
    `).run(
      safeResultCode,
      nowIso,
      safeTenantScope,
      safeObjectSha256,
      ...(safeGeneration === null ? [] : [safeGeneration]),
    );
    return result.changes === 1;
  }

  function finalizeArtifactObjectCleanup({
    tenantScope,
    objectSha256,
    generation,
    now = new Date(),
  } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeObjectSha256 = requiredExecutionTaskDigest(objectSha256, "objectSha256");
    const safeGeneration = requiredPositiveInteger(generation, "generation");
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      const candidate = readArtifactObjectCleanupCandidate({
        tenantScope: safeTenantScope,
        objectSha256: safeObjectSha256,
      });
      if (!candidate || candidate.state !== "delete_pending" || candidate.generation !== safeGeneration) {
        database.exec("COMMIT");
        return false;
      }
      const updated = database.prepare(`
        UPDATE execution_artifact_object_lifecycle
        SET state = 'deleted', last_result_code = 'deleted', updated_at = ?, deleted_at = ?
        WHERE tenant_scope = ? AND object_sha256 = ? AND state = 'delete_pending' AND generation = ?
      `).run(nowIso, nowIso, safeTenantScope, safeObjectSha256, safeGeneration);
      database.exec("COMMIT");
      return updated.changes === 1;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  return { retireExpiredArtifactAuthorities, listArtifactObjectCleanupCandidates, readArtifactObjectCleanupCandidate, beginArtifactObjectCleanup, markArtifactObjectReconcileRequired, finalizeArtifactObjectCleanup };
}
