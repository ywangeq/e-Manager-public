import { normalizeLeaseIdentity, taskEventOwnershipDigest, ownsLiveLease } from "./runtime-task-sqlite-common-support.mjs";
import { normalizeArtifactRef } from "./artifact-ref-contract-v1.mjs";
import { requiredExecutionTaskDigest, normalizedExecutionTaskNow, executionTaskError } from "./runtime-task-contract-v1.mjs";
import { taskEventKeyDigest, rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";
import { rowToArtifactRef, rowToTaskEvent } from "./sqlite-runtime-task-row-codecs.mjs";
import { sameArtifactPublication, MAX_ARTIFACT_REFS_PER_TASK, MAX_ARTIFACT_BYTES_PER_TASK, MAX_ARTIFACT_OBJECT_BYTES_PER_TENANT } from "./runtime-task-sqlite-artifact-support.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqlitePublication({ database, readByTaskId, readArtifactRow, appendTaskEventInTransaction }) {

  function publishArtifactWithLease({
    tenantScope,
    taskId,
    leaseId,
    workerIdDigest,
    fencingToken,
    artifact,
    objectCreated = false,
    objectSha256,
    now = new Date(),
  } = {}) {
    const identity = normalizeLeaseIdentity({ tenantScope, taskId, leaseId, workerIdDigest, fencingToken });
    const normalizedArtifact = normalizeArtifactRef(artifact);
    const safeObjectSha256 = requiredExecutionTaskDigest(objectSha256, "objectSha256");
    const nowIso = normalizedExecutionTaskNow(now);
    if (normalizedArtifact.taskId !== identity.taskId || normalizedArtifact.sha256 !== safeObjectSha256) {
      throw executionTaskError("artifact_task_binding_mismatch", "artifact ref does not match its task or object");
    }
    const eventKeyDigest = taskEventKeyDigest(["artifact", normalizedArtifact.artifactId]);
    const ownerDigest = taskEventOwnershipDigest(identity);
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      const liveOwnership = ownsLiveLease(task, identity, nowIso);
      const existingRow = readArtifactRow(identity.tenantScope, normalizedArtifact.artifactId);
      if (existingRow) {
        const stored = rowToArtifactRef(existingRow);
        const existingEventRow = database.prepare(`
          SELECT * FROM execution_task_events
          WHERE tenant_scope = ? AND task_id = ? AND event_key = ?
        `).get(identity.tenantScope, identity.taskId, eventKeyDigest);
        if (!sameArtifactPublication(stored, normalizedArtifact) ||
          existingRow.object_sha256 !== safeObjectSha256 || !existingEventRow ||
          (existingEventRow.ownership_digest !== ownerDigest && !liveOwnership)) {
          throw executionTaskError("artifact_publish_conflict", "artifact identity conflicts with its stored publication");
        }
        const event = rowToTaskEvent(existingEventRow);
        database.exec("COMMIT");
        return Object.freeze({ artifact: stored, event });
      }
      if (!liveOwnership) {
        database.exec("COMMIT");
        return null;
      }
      if (task.employeeId !== normalizedArtifact.employeeId) {
        throw executionTaskError("artifact_task_binding_mismatch", "artifact employee does not match its task");
      }
      const taskUsage = database.prepare(`
        SELECT COUNT(*) AS ref_count, COALESCE(SUM(size_bytes), 0) AS total_bytes
        FROM execution_task_artifacts WHERE tenant_scope = ? AND task_id = ?
      `).get(identity.tenantScope, identity.taskId);
      if (taskUsage.ref_count >= MAX_ARTIFACT_REFS_PER_TASK ||
        taskUsage.total_bytes + normalizedArtifact.sizeBytes > MAX_ARTIFACT_BYTES_PER_TASK) {
        throw executionTaskError("artifact_quota_exceeded", "task artifact quota exceeded");
      }
      const existingObject = database.prepare(`
        SELECT object.*, lifecycle.state AS lifecycle_state, lifecycle.generation AS lifecycle_generation
        FROM execution_artifact_objects object
        INNER JOIN execution_artifact_object_lifecycle lifecycle
          ON lifecycle.tenant_scope = object.tenant_scope AND lifecycle.object_sha256 = object.sha256
        WHERE object.tenant_scope = ? AND object.sha256 = ?
      `).get(identity.tenantScope, safeObjectSha256);
      if (existingObject?.lifecycle_state === "delete_pending") {
        throw executionTaskError("artifact_object_cleanup_in_progress", "artifact content object cleanup is in progress");
      }
      if (existingObject?.lifecycle_state === "deleted") {
        const tenantUsage = database.prepare(`
          SELECT COALESCE(SUM(object.size_bytes), 0) AS total_bytes
          FROM execution_artifact_objects object
          INNER JOIN execution_artifact_object_lifecycle lifecycle
            ON lifecycle.tenant_scope = object.tenant_scope AND lifecycle.object_sha256 = object.sha256
          WHERE object.tenant_scope = ? AND lifecycle.state <> 'deleted'
        `).get(identity.tenantScope);
        if (tenantUsage.total_bytes + normalizedArtifact.sizeBytes > MAX_ARTIFACT_OBJECT_BYTES_PER_TENANT) {
          throw executionTaskError("artifact_quota_exceeded", "tenant artifact object quota exceeded");
        }
      }
      if (!existingObject) {
        const tenantUsage = database.prepare(`
          SELECT COALESCE(SUM(object.size_bytes), 0) AS total_bytes
          FROM execution_artifact_objects object
          INNER JOIN execution_artifact_object_lifecycle lifecycle
            ON lifecycle.tenant_scope = object.tenant_scope AND lifecycle.object_sha256 = object.sha256
          WHERE object.tenant_scope = ? AND lifecycle.state <> 'deleted'
        `).get(identity.tenantScope);
        if (tenantUsage.total_bytes + normalizedArtifact.sizeBytes > MAX_ARTIFACT_OBJECT_BYTES_PER_TENANT) {
          throw executionTaskError("artifact_quota_exceeded", "tenant artifact object quota exceeded");
        }
      }
      database.prepare(`
        INSERT INTO execution_artifact_objects (tenant_scope, sha256, size_bytes, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(tenant_scope, sha256) DO NOTHING
      `).run(identity.tenantScope, safeObjectSha256, normalizedArtifact.sizeBytes, normalizedArtifact.createdAt);
      database.prepare(`
        INSERT INTO execution_artifact_object_lifecycle (
          tenant_scope, object_sha256, contract_version, state, generation, attempt_count,
          last_result_code, cleanup_requested_at, updated_at, deleted_at
        ) VALUES (?, ?, 'artifact-object-lifecycle.v1', 'present', 0, 0, NULL, NULL, ?, NULL)
        ON CONFLICT(tenant_scope, object_sha256) DO NOTHING
      `).run(identity.tenantScope, safeObjectSha256, nowIso);
      const objectRow = database.prepare(`
        SELECT object.*, lifecycle.state AS lifecycle_state, lifecycle.generation AS lifecycle_generation
        FROM execution_artifact_objects object
        INNER JOIN execution_artifact_object_lifecycle lifecycle
          ON lifecycle.tenant_scope = object.tenant_scope AND lifecycle.object_sha256 = object.sha256
        WHERE object.tenant_scope = ? AND object.sha256 = ?
      `).get(identity.tenantScope, safeObjectSha256);
      if (!objectRow || objectRow.size_bytes !== normalizedArtifact.sizeBytes) {
        throw executionTaskError("artifact_object_conflict", "artifact content object conflicts with stored metadata");
      }
      if (objectRow.lifecycle_state === "deleted" && objectCreated === true) {
        const reactivated = database.prepare(`
          UPDATE execution_artifact_object_lifecycle
          SET state = 'present', cleanup_requested_at = NULL, deleted_at = NULL,
            last_result_code = NULL, updated_at = ?
          WHERE tenant_scope = ? AND object_sha256 = ? AND generation = ?
            AND state = 'deleted'
        `).run(nowIso, identity.tenantScope, safeObjectSha256, objectRow.lifecycle_generation);
        if (reactivated.changes !== 1) {
          throw executionTaskError("artifact_object_conflict", "artifact content object lifecycle changed during publication");
        }
      } else if (objectRow.lifecycle_state !== "present") {
        throw executionTaskError("artifact_object_conflict", "artifact content object lifecycle is unavailable");
      }
      database.prepare(`
        INSERT INTO execution_task_artifacts (
          tenant_scope, task_id, artifact_id, contract_version, employee_id, file_name, mime_type,
          size_bytes, sha256, object_sha256, created_at, expires_at, visibility_scope
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        identity.tenantScope,
        normalizedArtifact.taskId,
        normalizedArtifact.artifactId,
        normalizedArtifact.contractVersion,
        normalizedArtifact.employeeId,
        normalizedArtifact.fileName,
        normalizedArtifact.mimeType,
        normalizedArtifact.sizeBytes,
        normalizedArtifact.sha256,
        safeObjectSha256,
        normalizedArtifact.createdAt,
        normalizedArtifact.expiresAt,
        normalizedArtifact.visibilityScope,
      );
      const event = appendTaskEventInTransaction(task, {
        eventKeyDigest,
        eventType: "task.artifact_available",
        data: { artifactId: normalizedArtifact.artifactId },
        occurredAt: nowIso,
        ownershipDigest: ownerDigest,
      });
      const stored = rowToArtifactRef(readArtifactRow(identity.tenantScope, normalizedArtifact.artifactId));
      database.exec("COMMIT");
      return Object.freeze({ artifact: stored, event });
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function canPublishArtifactWithLease({
    tenantScope,
    taskId,
    leaseId,
    workerIdDigest,
    fencingToken,
    now = new Date(),
  } = {}) {
    const identity = normalizeLeaseIdentity({ tenantScope, taskId, leaseId, workerIdDigest, fencingToken });
    const task = readByTaskId(identity.taskId, identity.tenantScope);
    return ownsLiveLease(task, identity, normalizedExecutionTaskNow(now)) ? task : null;
  }

  return { publishArtifactWithLease, canPublishArtifactWithLease };
}
