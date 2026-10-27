import { requiredExecutionTaskToken, requiredExecutionTaskDigest, normalizedExecutionTaskNow, executionTaskError } from "./runtime-task-contract-v1.mjs";
import { rowToArtifactRef } from "./sqlite-runtime-task-row-codecs.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteArtifactReads({ database, readByTaskId }) {

  function isArtifactObjectReferenced({ tenantScope, objectSha256, now = new Date() } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeObjectSha256 = requiredExecutionTaskDigest(objectSha256, "objectSha256");
    const nowIso = normalizedExecutionTaskNow(now);
    return Boolean(database.prepare(`
      SELECT 1
      FROM execution_task_artifacts artifact
      LEFT JOIN execution_artifact_ref_retirements retirement
        ON retirement.tenant_scope = artifact.tenant_scope AND retirement.artifact_id = artifact.artifact_id
      WHERE artifact.tenant_scope = ? AND artifact.object_sha256 = ?
        AND artifact.expires_at > ? AND retirement.artifact_id IS NULL
      UNION ALL
      SELECT 1
      FROM execution_reusable_artifact_grants grant
      INNER JOIN execution_task_artifacts artifact
        ON artifact.tenant_scope = grant.tenant_scope
        AND artifact.task_id = grant.source_task_id AND artifact.artifact_id = grant.artifact_id
      WHERE artifact.tenant_scope = ? AND artifact.object_sha256 = ? AND grant.expires_at > ?
      LIMIT 1
    `).get(
      safeTenantScope, safeObjectSha256, nowIso,
      safeTenantScope, safeObjectSha256, nowIso,
    ));
  }

  function listArtifacts({ tenantScope, taskId } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    if (!readByTaskId(safeTaskId, safeTenantScope)) {
      throw executionTaskError("execution_task_not_found", "execution task does not exist in this tenant");
    }
    return database.prepare(`
      SELECT * FROM execution_task_artifacts
      WHERE tenant_scope = ? AND task_id = ?
      ORDER BY created_at ASC, artifact_id ASC
    `).all(safeTenantScope, safeTaskId).map(rowToArtifactRef);
  }

  function readArtifactForDownload({
    tenantScope,
    taskId,
    artifactId,
    actorIssuer,
    actorSubjectDigest,
    employeeId,
  } = {}) {
    const row = database.prepare(`
      SELECT artifact.*, task.status AS task_status,
        task.channel_id AS task_channel_id, task.session_id AS task_session_id,
        retirement.retired_at AS artifact_retired_at,
        object.size_bytes AS object_size_bytes,
        lifecycle.state AS object_lifecycle_state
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
        AND task.actor_issuer = ? AND task.actor_subject_digest = ? AND task.employee_id = ?
    `).get(
      requiredExecutionTaskToken(tenantScope, "tenantScope", 160),
      requiredExecutionTaskToken(taskId, "taskId", 128),
      requiredExecutionTaskToken(artifactId, "artifactId", 160),
      requiredExecutionTaskToken(actorIssuer, "actorIssuer", 160),
      requiredExecutionTaskDigest(actorSubjectDigest, "actorSubjectDigest"),
      requiredExecutionTaskToken(employeeId, "employeeId", 160),
    );
    if (!row) return null;
    return Object.freeze({
      artifact: rowToArtifactRef(row),
      objectSha256: row.object_sha256,
      objectSizeBytes: row.object_size_bytes,
      objectState: row.object_lifecycle_state,
      retiredAt: row.artifact_retired_at,
      taskStatus: row.task_status,
      taskContext: Object.freeze({
        channelId: row.task_channel_id,
        sessionId: row.task_session_id,
      }),
    });
  }

  function readArtifactRow(tenantScope, artifactId) {
    return database.prepare(`
      SELECT * FROM execution_task_artifacts WHERE tenant_scope = ? AND artifact_id = ?
    `).get(tenantScope, artifactId);
  }

  return { isArtifactObjectReferenced, listArtifacts, readArtifactForDownload, readArtifactRow };
}
