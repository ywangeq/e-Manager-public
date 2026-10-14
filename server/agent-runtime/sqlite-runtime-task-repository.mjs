import { createOpsTaskAnalyticsReader } from "./ops-task-analytics-reader.mjs";
import { createOpsModelRequestAnalyticsReader } from "./ops-model-request-analytics-reader.mjs";
import { createDeviceReadAttemptRepository } from "./device-read-attempt-repository.mjs";
import { createPersonalAutomationRepository } from "./personal-automation-repository.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { closeSqliteDatabase } from "../sqlite-lifecycle.mjs";
import { isDeepStrictEqual } from "node:util";
import { EXECUTION_TASK_REPOSITORY_CONTRACT_VERSION, executionTaskError, normalizeExecutionTaskSettlement, normalizeExecutionTaskSubmission, normalizedExecutionTaskNow, requiredExecutionTaskDigest, requiredExecutionTaskToken } from "./runtime-task-contract-v1.mjs";
import { normalizeTaskEventAfterSeq, normalizeTaskEventAppend, TASK_EVENT_CONTRACT_VERSION } from "./task-event-contract-v1.mjs";
import { normalizeOperationEffectOutcome, normalizeOperationReceiptRequest } from "./operation-receipt-contract-v1.mjs";
import { createProviderAttemptReceiptEvidence, normalizeProviderAttemptDescriptor, normalizeProviderAttemptReceipt } from "./provider-attempt-receipt-contract-v1.mjs";
import { createDesktopSandboxDispatchAttempt, normalizeDesktopSandboxDispatchAttempt, transitionDesktopSandboxDispatchAttempt } from "./desktop-sandbox-dispatch-attempt-v1.mjs";
import { normalizeAgentRuntimeEvidence } from "./runtime-task-evidence-contract-v1.mjs";
import { assertRuntimeSafeActivitySnapshotProgress, normalizeRuntimeSafeActivitySnapshot, RUNTIME_SAFE_ACTIVITY_SNAPSHOT_CONTRACT_VERSION } from "./runtime-safe-activity-contract-v1.mjs";
import { normalizeArtifactRef } from "./artifact-ref-contract-v1.mjs";
import { normalizeReusableArtifactGrant } from "./reusable-artifact-grant-contract-v1.mjs";
import { readRuntimeSafeProvenanceForTasks, readRuntimeSafeProvenanceState, writeRuntimeSafeProvenanceSource } from "./runtime-safe-provenance-sqlite-store.mjs";
import { readRuntimeToolEfficiencyForTasks, readRuntimeToolEfficiencyState, writeRuntimeToolEfficiencyMutation } from "./runtime-tool-efficiency-sqlite-store.mjs";
import { listCurrentUserRuntimeTaskRows, reorderCurrentUserRuntimeTaskRows } from "./current-user-runtime-task-queue-sqlite-store.mjs";
import { createOpsIncidentDiagnosisStore } from "./ops-incident-diagnosis-sqlite-store.mjs";
import { createGroupRepository } from "./group-repository-v1.mjs";
import { createWorkGoalBindingSchemaV26, validateWorkGoalBindingSchemaV26, createWorkGoalTaskBindingRepository } from "./work-goal-task-binding-repository.mjs";
import { initializeDatabase } from "./sqlite-runtime-task-schema.mjs";
import { runtimeActivityRowsToSnapshot, emptyRuntimeActivitySnapshot, rowToTask, runtimeEfficiencyMatchesTaskActivityPrefix, rowToRuntimeEvidence, providerDiagnosticJson, rowToTaskEvent, rowToArtifactRef, TERMINAL_TASK_STATUSES } from "./sqlite-runtime-task-row-codecs.mjs";
import { taskEventKeyDigest, rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";
const DEFAULT_LEASE_DURATION_MS = 30_000;
const MAX_ARTIFACT_REFS_PER_TASK = 100;
const MAX_ARTIFACT_BYTES_PER_TASK = 512 * 1024 * 1024;
const MAX_ARTIFACT_OBJECT_BYTES_PER_TENANT = 10 * 1024 * 1024 * 1024;
const ARTIFACT_CLEANUP_RESULT_CODES = new Set([
  "delete_pending",
  "deleted",
  "integrity_invalid",
  "object_missing",
  "object_state_invalid",
  "reference_changed",
]);
const PROVIDER_ATTEMPT_BEGIN_FIELDS = new Set([
  "contractVersion", "executionScopeId", "fencingToken", "inputDigest", "leaseId", "now",
  "providerBindingDigest", "providerRequestId", "purpose", "recoveryMode", "requestDigest",
  "taskId", "tenantScope", "workerIdDigest",
]);
const PROVIDER_ATTEMPT_COMMIT_FIELDS = new Set([
  ...PROVIDER_ATTEMPT_BEGIN_FIELDS, "ingestEvidenceDigest", "ingestRef", "safeResultCode", "status",
]);
const PROVIDER_ATTEMPT_READ_FIELDS = new Set([
  "executionScopeId", "purpose", "taskId", "tenantScope",
]);
const DESKTOP_SANDBOX_DISPATCH_ATTEMPT_CREATE_FIELDS = new Set([
  "attemptId", "deviceSessionDigest", "expiresAt", "fencingToken", "leaseId", "now", "operationDigest",
  "profileDigest", "taskId", "taskInputDigest", "tenantScope", "workerIdDigest", "workspaceInputDigest",
]);
const DESKTOP_SANDBOX_DISPATCH_ATTEMPT_TRANSITION_FIELDS = new Set([
  "attemptId", "deviceSessionDigest", "fencingToken", "leaseId", "nextStatus", "now", "taskId",
  "tenantScope", "workerIdDigest",
]);
const DESKTOP_SANDBOX_DISPATCH_ATTEMPT_READ_FIELDS = new Set([
  "attemptId", "taskId", "tenantScope",
]);
const DESKTOP_SANDBOX_DISPATCH_ATTEMPT_DEVICE_READ_FIELDS = new Set([
  "attemptId", "deviceSessionDigest", "now", "tenantScope",
]);
export function createSqliteExecutionTaskRepository({
  databasePath,
  efficiencyFingerprintKey = null,
  receiptEncryptionKey = null,
  personalAutomationSchemaPhase = "activate",
  workGoalContextSchemaPhase = "inactive",
  deviceReadSchemaPhase = "inactive",
} = {}) {
  if (!["prepare", "activate"].includes(personalAutomationSchemaPhase)) throw new TypeError("personal automation schema phase invalid");
  if (!["inactive", "prepare", "activate"].includes(workGoalContextSchemaPhase) ||
    (workGoalContextSchemaPhase !== "inactive" && personalAutomationSchemaPhase !== "activate")) throw new TypeError("work goal schema phase invalid");
  const safeDatabasePath = requiredDatabasePath(databasePath);
  if (safeDatabasePath !== ":memory:") fs.mkdirSync(path.dirname(safeDatabasePath), { recursive: true });
  const database = new DatabaseSync(safeDatabasePath);
  let schemaVersion, receiptCipher, opsIncidentDiagnosisStore, deviceReads;
  try {
    initializeDatabase(database, { efficiencyFingerprintKey, personalAutomationSchemaPhase });
    if (workGoalContextSchemaPhase !== "inactive") {
      database.exec("BEGIN IMMEDIATE");
      try {
        createWorkGoalBindingSchemaV26(database);
        const version = database.prepare("SELECT version FROM execution_task_schema WHERE singleton=1").get().version;
        validateWorkGoalBindingSchemaV26(database, { requireEmpty: version === 25 });
        if (workGoalContextSchemaPhase === "activate" && version === 25) {
          const migrated = database.prepare("UPDATE execution_task_schema SET version=26 WHERE singleton=1 AND version=25").run();
          if (migrated.changes !== 1) throw executionTaskError("execution_task_schema_migration_conflict", "goal binding migration conflict");
        }
        database.exec("COMMIT");
      } catch (error) { rollbackIfActive(database); throw error; }
    }
    schemaVersion = database.prepare("SELECT version FROM execution_task_schema WHERE singleton=1").get().version;
    receiptCipher = createReceiptCipher(receiptEncryptionKey);
    opsIncidentDiagnosisStore = createOpsIncidentDiagnosisStore({ database, executionTaskError });
    deviceReads = createDeviceReadAttemptRepository({ database, phase: deviceReadSchemaPhase,
      readTask: readByTaskId, ownsLiveLease, normalizeLeaseIdentity, rollbackIfActive });
  } catch (error) {
    if (database.isOpen !== false) {
      try { database.close(); } catch (cleanupError) {
        if (cleanupError.code !== "ERR_INVALID_STATE") throw new AggregateError([error, cleanupError], "execution_task_initialization_failed", { cause: error });
      }
    }
    throw error;
  }

  // Metadata activation is not execution activation. Until the shared Runtime
  // validates goal/budget context, bound tasks cannot enter the Worker queue.
  const goalBindingAdmissionSql = schemaVersion >= 26 ? `AND NOT EXISTS (
    SELECT 1 FROM work_goal_task_bindings b
    WHERE b.tenant_scope=execution_tasks.tenant_scope AND b.task_id=execution_tasks.task_id
  )` : "";

  function assertSubmissionCompatible(value, { now = new Date() } = {}) {
    const submission = normalizeExecutionTaskSubmission(value, { now });
    const existing = readBySubmissionKey(submission.tenantScope, submission.submissionScope, submission.idempotencyKey) ||
      readByTaskId(submission.taskId, submission.tenantScope);
    if (existing && !isSameImmutableSubmission(existing, submission)) {
      throw executionTaskError(
        "execution_task_idempotency_conflict",
        "the execution task identity already belongs to a different immutable submission",
      );
    }
    return existing;
  }

  function submitOrGet(...args) {
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = submitOrGetInTransaction(...args);
      database.exec("COMMIT");
      return result;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function submitOrGetInTransaction(value, { now = new Date() } = {}) {
    const submission = normalizeExecutionTaskSubmission(value, { now });
    const nowIso = normalizedExecutionTaskNow(now);
    try {
      const existing = readBySubmissionKey(
        submission.tenantScope,
        submission.submissionScope,
        submission.idempotencyKey,
      );
      if (existing) {
        if (!isSameImmutableSubmission(existing, submission)) {
          throw executionTaskError(
            "execution_task_idempotency_conflict",
            "the execution task submission key was already used for a different immutable submission",
          );
        }
        return Object.freeze({ created: false, task: existing });
      }
      const taskCancellationFence = readScheduleCancellationFence(
        submission.tenantScope,
        submission.taskId,
      );
      const submissionCancellationFence = readScheduleCancellationFenceBySubmissionKey(
        submission.tenantScope,
        submission.submissionScope,
        submission.idempotencyKey,
      );
      if (taskCancellationFence && submissionCancellationFence &&
        taskCancellationFence.task_id !== submissionCancellationFence.task_id) {
        throw executionTaskError(
          "execution_task_schedule_cancel_fence_conflict",
          "Schedule cancellation task and submission identities resolve to different fences",
        );
      }
      const cancellationFence = taskCancellationFence || submissionCancellationFence;
      if (cancellationFence) assertSubmissionMatchesScheduleCancellationFence(submission, cancellationFence);
      const fenced = Boolean(cancellationFence);
      database.prepare(`
        INSERT INTO execution_tasks (
          task_id, contract_version, revision,
          tenant_scope, actor_issuer, actor_subject_digest,
          employee_id, employee_version, session_id,
          source_system_id, channel_id, task_type,
          submission_scope, idempotency_key, input_digest,
          execution_input_kind, execution_input_ref_id, workspace_ref,
          priority, queue_order, status, wait_reason_code, available_at,
          attempt_count, recovery_count, max_recoveries,
          execution_deadline_at, timeout_policy_version,
          timeout_connect_ms, timeout_first_output_ms, timeout_stream_idle_ms,
          timeout_request_total_ms, timeout_task_total_ms, fencing_token,
          created_at, queued_at, finished_at, updated_at, last_error_code
        ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0,
          ?, ?, ?, 0, 0, ?, NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
      `).run(
        submission.taskId,
        submission.contractVersion,
        submission.tenantScope,
        submission.actorIssuer,
        submission.actorSubjectDigest,
        submission.employeeId,
        submission.employeeVersion,
        submission.sessionId,
        submission.sourceSystemId,
        submission.channelId,
        submission.taskType,
        submission.submissionScope,
        submission.idempotencyKey,
        submission.inputDigest,
        submission.executionInputRef.kind,
        submission.executionInputRef.refId,
        submission.workspaceRef,
        submission.priority,
        fenced ? "canceled" : "queued",
        fenced ? null : "awaiting_worker",
        submission.availableAt,
        submission.maxRecoveries,
        submission.providerTimeoutPolicy.policyVersion,
        submission.providerTimeoutPolicy.connectMs,
        submission.providerTimeoutPolicy.firstSemanticOutputMs,
        submission.providerTimeoutPolicy.streamIdleMs,
        submission.providerTimeoutPolicy.requestTotalMs,
        submission.providerTimeoutPolicy.taskExecutionTotalMs,
        submission.createdAt,
        submission.createdAt,
        fenced ? nowIso : null,
        fenced ? nowIso : submission.createdAt,
        fenced ? "schedule_task_cancellation_fenced" : null,
      );
      const queued = database.prepare(`
        UPDATE execution_tasks SET queue_order = enqueue_seq
        WHERE tenant_scope = ? AND task_id = ? AND queue_order = 0
      `).run(submission.tenantScope, submission.taskId);
      if (queued.changes !== 1) {
        throw executionTaskError(
          "runtime_task_queue_order_conflict",
          "execution task queue order could not bind to its canonical enqueue sequence",
        );
      }
      appendStateEventInTransaction(readByTaskId(submission.taskId, submission.tenantScope), {
        code: fenced ? "task_canceled" : "task_submitted",
      });
      const task = readByTaskId(submission.taskId, submission.tenantScope);
      return Object.freeze({ created: true, task });
    } catch (error) {
      if (String(error?.message || "").includes("execution_tasks.task_id")) {
        throw executionTaskError("execution_task_id_conflict", "execution taskId already exists");
      }
      throw error;
    }
  }

  function get(taskId, { tenantScope } = {}) {
    return readByTaskId(
      requiredExecutionTaskToken(taskId, "taskId", 128),
      requiredExecutionTaskToken(tenantScope, "tenantScope", 160),
    );
  }

  function list({ tenantScope, employeeId = null, employeeIds = null, status = null, order = "queue", limit = 100, offset = 0 } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    if (employeeId !== null && employeeIds !== null) throw executionTaskError("execution_task_employee_filter_conflict");
    const safeEmployeeIds = employeeIds === null
      ? employeeId === null ? null : [requiredExecutionTaskToken(employeeId, "employeeId", 160)]
      : Array.from(new Set((Array.isArray(employeeIds) ? employeeIds : []).map((value) =>
        requiredExecutionTaskToken(value, "employeeId", 160)
      )));
    if (safeEmployeeIds !== null && safeEmployeeIds.length === 0) throw executionTaskError("execution_task_employee_filter_empty");
    const safeStatus = status === null ? null : requiredExecutionTaskToken(status, "status", 40);
    const orderBy = runtimeTaskListOrder(order);
    const safeLimit = boundedPositiveInteger(limit, "limit", 1, 500);
    const safeOffset = boundedNonNegativeInteger(offset, "offset", 10_000);
    const employeeClause = safeEmployeeIds === null
      ? ""
      : `AND employee_id IN (${safeEmployeeIds.map(() => "?").join(", ")})`;
    const rows = database.prepare(`
      SELECT *
      FROM execution_tasks
      WHERE tenant_scope = ?
        ${employeeClause}
        AND (? IS NULL OR status = ?)
      ORDER BY ${orderBy}
      LIMIT ?
      OFFSET ?
    `).all(
      safeTenantScope,
      ...(safeEmployeeIds || []),
      safeStatus,
      safeStatus,
      safeLimit,
      safeOffset,
    );
    const evidenceByTask = readRuntimeEvidenceForTaskIds(
      safeTenantScope,
      rows.map((row) => row.task_id),
    );
    const activitiesByTask = readRuntimeActivitiesForTaskIds(
      safeTenantScope,
      rows.map((row) => row.task_id),
    );
    const provenanceByTask = readRuntimeSafeProvenanceForTasks(database, rows);
    const efficiencyByTask = readRuntimeToolEfficiencyForTasks(database, rows, {
      fingerprintKey: efficiencyFingerprintKey,
    });
    return rows.map((row) => rowToTask(
      row,
      evidenceByTask.get(row.task_id) || null,
      activitiesByTask.get(row.task_id) || null,
      provenanceByTask.get(row.task_id) || null,
      efficiencyByTask.get(row.task_id) || null,
    ));
  }

  function listByActor({
    tenantScope,
    actorIssuer,
    actorSubjectDigest,
    employeeIds = null,
    statuses = null,
    excludedTaskTypes = [],
    order = "queue",
    limit = 100,
  } = {}) {
    const rows = listCurrentUserRuntimeTaskRows(database, {
      tenantScope,
      actorIssuer,
      actorSubjectDigest,
      employeeIds,
      statuses,
      excludedTaskTypes,
      order,
      limit,
    });
    const evidenceByTask = readRuntimeEvidenceForTaskIds(tenantScope, rows.map((row) => row.task_id));
    const activitiesByTask = readRuntimeActivitiesForTaskIds(tenantScope, rows.map((row) => row.task_id));
    const provenanceByTask = readRuntimeSafeProvenanceForTasks(database, rows);
    const efficiencyByTask = readRuntimeToolEfficiencyForTasks(database, rows, {
      fingerprintKey: efficiencyFingerprintKey,
    });
    return rows.map((row) => rowToTask(
      row,
      evidenceByTask.get(row.task_id) || null,
      activitiesByTask.get(row.task_id) || null,
      provenanceByTask.get(row.task_id) || null,
      efficiencyByTask.get(row.task_id) || null,
    ));
  }

  function reorderQueuedByActor({
    tenantScope,
    actorIssuer,
    actorSubjectDigest,
    employeeId,
    employeeIds = null,
    expectedRevision,
    orderedTaskIds,
  } = {}) {
    const result = reorderCurrentUserRuntimeTaskRows(database, {
      tenantScope,
      actorIssuer,
      actorSubjectDigest,
      employeeId,
      employeeIds,
      expectedRevision,
      orderedTaskIds,
    });
    return Object.freeze({
      changed: result.changed,
      revision: result.revision,
      tasks: Object.freeze(result.rows.map((row) => rowToTask(row))),
    });
  }

  function summarizeUsageByEmployee({ tenantScope, employeeId = null } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeEmployeeId = employeeId === null
      ? null
      : requiredExecutionTaskToken(employeeId, "employeeId", 160);
    return database.prepare(`
      SELECT
        employee_id,
        COUNT(*) AS total_tasks,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_tasks,
        SUM(CASE WHEN status = 'completed' AND channel_id = 'trigger' THEN 1 ELSE 0 END) AS trigger_completed_tasks,
        SUM(CASE WHEN status = 'completed' AND channel_id <> 'trigger' THEN 1 ELSE 0 END) AS non_trigger_completed_tasks,
        MAX(updated_at) AS updated_at
      FROM execution_tasks
      WHERE tenant_scope = ?
        AND (? IS NULL OR employee_id = ?)
      GROUP BY employee_id
      ORDER BY employee_id ASC
    `).all(safeTenantScope, safeEmployeeId, safeEmployeeId).map((row) => Object.freeze({
      employeeId: row.employee_id,
      totalTasks: Number(row.total_tasks || 0),
      completedTasks: Number(row.completed_tasks || 0),
      triggerCompletedTasks: Number(row.trigger_completed_tasks || 0),
      nonTriggerCompletedTasks: Number(row.non_trigger_completed_tasks || 0),
      updatedAt: row.updated_at || "",
    }));
  }

  function peekNextQueued({ tenantScope, employeeId } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeEmployeeId = requiredExecutionTaskToken(employeeId, "employeeId", 160);
    const row = database.prepare(`
      SELECT *
      FROM execution_tasks
      WHERE tenant_scope = ? AND employee_id = ? AND status = 'queued'
        ${goalBindingAdmissionSql}
      ORDER BY queue_order ASC, enqueue_seq ASC
      LIMIT 1
    `).get(safeTenantScope, safeEmployeeId);
    return row ? rowToTask(row) : null;
  }

  function claimNext({
    tenantScope,
    workerIdDigest,
    employeeId = null,
    leaseDurationMs = DEFAULT_LEASE_DURATION_MS,
    maxGlobalLeases = Number.MAX_SAFE_INTEGER,
    maxActorLeases = Number.MAX_SAFE_INTEGER,
    maxEmployeeLeases = 1,
    resolveMaxEmployeeLeases = null,
    now = new Date(),
  } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeWorkerIdDigest = requiredExecutionTaskDigest(workerIdDigest, "workerIdDigest");
    const safeEmployeeId = employeeId === null
      ? null
      : requiredExecutionTaskToken(employeeId, "employeeId", 160);
    const safeLeaseDurationMs = boundedPositiveInteger(leaseDurationMs, "leaseDurationMs", 1, 86_400_000);
    const limits = {
      global: boundedPositiveInteger(maxGlobalLeases, "maxGlobalLeases", 1, Number.MAX_SAFE_INTEGER),
      actor: boundedPositiveInteger(maxActorLeases, "maxActorLeases", 1, Number.MAX_SAFE_INTEGER),
      employee: boundedPositiveInteger(maxEmployeeLeases, "maxEmployeeLeases", 1, Number.MAX_SAFE_INTEGER),
      resolveEmployee: typeof resolveMaxEmployeeLeases === "function" ? resolveMaxEmployeeLeases : null,
    };
    const nowIso = normalizedExecutionTaskNow(now);
    const leaseExpiresAt = new Date(new Date(nowIso).getTime() + safeLeaseDurationMs).toISOString();
    database.exec("BEGIN IMMEDIATE");
    try {
      reconcileExpiredLeasesInTransaction(nowIso, safeTenantScope);
      const queueProjection = refreshWaitReasonsInTransaction(nowIso, safeTenantScope, limits);
      if (queueProjection.activeCount >= limits.global) {
        database.exec("COMMIT");
        return null;
      }
      const candidates = database.prepare(`
        SELECT *
        FROM execution_tasks
        WHERE tenant_scope = ?
          AND status = 'queued'
          AND available_at <= ?
          AND (? IS NULL OR employee_id = ?)
          ${goalBindingAdmissionSql}
        ORDER BY queue_order ASC, enqueue_seq ASC
      `).all(safeTenantScope, nowIso, safeEmployeeId, safeEmployeeId);
      const candidate = candidates.find((row) => row.wait_reason_code === "awaiting_worker") || null;
      if (!candidate) {
        database.exec("COMMIT");
        return null;
      }
      const leaseId = `lease_${crypto.randomUUID()}`;
      const executionDeadlineAt = candidate.execution_deadline_at || new Date(
        new Date(nowIso).getTime() + Number(candidate.timeout_task_total_ms),
      ).toISOString();
      const result = database.prepare(`
        UPDATE execution_tasks
        SET status = 'running', wait_reason_code = NULL,
            revision = revision + 1, attempt_count = attempt_count + 1,
            fencing_token = fencing_token + 1,
            lease_id = ?, worker_id_digest = ?, claimed_at = ?, heartbeat_at = ?, lease_expires_at = ?,
            execution_deadline_at = COALESCE(execution_deadline_at, ?),
            started_at = COALESCE(started_at, ?), updated_at = ?
        WHERE task_id = ? AND status = 'queued'
          ${goalBindingAdmissionSql}
      `).run(
        leaseId,
        safeWorkerIdDigest,
        nowIso,
        nowIso,
        leaseExpiresAt,
        executionDeadlineAt,
        nowIso,
        nowIso,
        candidate.task_id,
      );
      if (result.changes !== 1) {
        throw executionTaskError("execution_task_claim_conflict", "execution task claim lost its atomic transition");
      }
      refreshWaitReasonsInTransaction(nowIso, safeTenantScope, limits);
      appendStateEventInTransaction(readByTaskId(candidate.task_id, safeTenantScope), {
        code: "worker_claimed",
      });
      const task = readByTaskId(candidate.task_id, safeTenantScope);
      database.exec("COMMIT");
      return task;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function renewLease({
    tenantScope,
    taskId,
    leaseId,
    workerIdDigest,
    fencingToken,
    leaseDurationMs = DEFAULT_LEASE_DURATION_MS,
    now = new Date(),
  } = {}) {
    const identity = normalizeLeaseIdentity({ tenantScope, taskId, leaseId, workerIdDigest, fencingToken });
    const safeLeaseDurationMs = boundedPositiveInteger(leaseDurationMs, "leaseDurationMs", 1, 86_400_000);
    const nowIso = normalizedExecutionTaskNow(now);
    const leaseExpiresAt = new Date(new Date(nowIso).getTime() + safeLeaseDurationMs).toISOString();
    database.exec("BEGIN IMMEDIATE");
    try {
      timeoutExpiredTaskInTransaction(nowIso, identity.tenantScope, identity.taskId);
      const result = database.prepare(`
        UPDATE execution_tasks
        SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ?, revision = revision + 1
        WHERE tenant_scope = ? AND task_id = ? AND status = 'running'
          AND lease_id = ? AND worker_id_digest = ? AND fencing_token = ?
          AND lease_expires_at > ?
      `).run(
        nowIso,
        leaseExpiresAt,
        nowIso,
        identity.tenantScope,
        identity.taskId,
        identity.leaseId,
        identity.workerIdDigest,
        identity.fencingToken,
        nowIso,
      );
      if (result.changes !== 1) {
        database.exec("COMMIT");
        return null;
      }
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      database.exec("COMMIT");
      return task;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function settleWithLease({
    tenantScope,
    taskId,
    leaseId,
    workerIdDigest,
    fencingToken,
    status,
    lastErrorCode = null,
    resultSummary = null,
    terminalEvidenceDigest = null,
    now = new Date(),
  } = {}) {
    const identity = normalizeLeaseIdentity({ tenantScope, taskId, leaseId, workerIdDigest, fencingToken });
    const settlement = normalizeExecutionTaskSettlement({
      status,
      lastErrorCode,
      resultSummary,
      terminalEvidenceDigest,
    });
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      if (settlement.status !== "timed_out") {
        timeoutExpiredTaskInTransaction(nowIso, identity.tenantScope, identity.taskId);
      }
      const result = database.prepare(`
        UPDATE execution_tasks
        SET status = ?, last_error_code = ?, result_summary = ?, terminal_evidence_digest = ?,
            finished_at = ?, updated_at = ?, revision = revision + 1,
            lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
            heartbeat_at = NULL, lease_expires_at = NULL
        WHERE tenant_scope = ? AND task_id = ? AND status = 'running'
          AND lease_id = ? AND worker_id_digest = ? AND fencing_token = ?
          AND lease_expires_at > ?
      `).run(
        settlement.status,
        settlement.lastErrorCode,
        settlement.resultSummary,
        settlement.terminalEvidenceDigest,
        nowIso,
        nowIso,
        identity.tenantScope,
        identity.taskId,
        identity.leaseId,
        identity.workerIdDigest,
        identity.fencingToken,
        nowIso,
      );
      if (result.changes !== 1) {
        if (settlement.status === "timed_out") {
          timeoutExpiredTaskInTransaction(nowIso, identity.tenantScope, identity.taskId);
        }
        database.exec("COMMIT");
        return null;
      }
      appendStateEventInTransaction(readByTaskId(identity.taskId, identity.tenantScope), {
        code: "worker_settled",
      });
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      database.exec("COMMIT");
      return task;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function releaseToWaitingWithLease({
    tenantScope,
    taskId,
    leaseId,
    workerIdDigest,
    fencingToken,
    waitReasonCode,
    lastErrorCode = null,
    resultSummary = null,
    now = new Date(),
  } = {}) {
    const identity = normalizeLeaseIdentity({ tenantScope, taskId, leaseId, workerIdDigest, fencingToken });
    const reason = requiredExecutionTaskToken(waitReasonCode, "waitReasonCode", 120);
    const safeErrorCode = lastErrorCode ? requiredExecutionTaskToken(lastErrorCode, "lastErrorCode", 120) : null;
    const safeResultSummary = normalizeImportSummary(resultSummary);
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = database.prepare(`
        UPDATE execution_tasks
        SET status = 'waiting', wait_reason_code = ?, last_error_code = ?, result_summary = ?,
            updated_at = ?, revision = revision + 1,
            lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
            heartbeat_at = NULL, lease_expires_at = NULL
        WHERE tenant_scope = ? AND task_id = ? AND status = 'running'
          AND lease_id = ? AND worker_id_digest = ? AND fencing_token = ?
          AND lease_expires_at > ?
      `).run(
        reason,
        safeErrorCode,
        safeResultSummary,
        nowIso,
        identity.tenantScope,
        identity.taskId,
        identity.leaseId,
        identity.workerIdDigest,
        identity.fencingToken,
        nowIso,
      );
      if (result.changes !== 1) {
        database.exec("COMMIT");
        return null;
      }
      appendStateEventInTransaction(readByTaskId(identity.taskId, identity.tenantScope), {
        code: "worker_waiting",
      });
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      database.exec("COMMIT");
      return task;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function markReady({ tenantScope, taskId, now = new Date() } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = database.prepare(`
        UPDATE execution_tasks
        SET status = 'queued', wait_reason_code = 'awaiting_worker', available_at = ?,
            updated_at = ?, revision = revision + 1
        WHERE tenant_scope = ? AND task_id = ? AND status = 'waiting'
      `).run(nowIso, nowIso, safeTenantScope, safeTaskId);
      if (result.changes !== 1) {
        database.exec("COMMIT");
        return null;
      }
      appendStateEventInTransaction(readByTaskId(safeTaskId, safeTenantScope), {
        code: "task_ready",
      });
      const task = readByTaskId(safeTaskId, safeTenantScope);
      database.exec("COMMIT");
      return task;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function reconcileExpiredLeases({ tenantScope, now = new Date() } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = reconcileExpiredLeasesInTransaction(nowIso, safeTenantScope);
      database.exec("COMMIT");
      return result;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function cancel(...args) {
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = cancelInTransaction(...args);
      database.exec("COMMIT");
      return result;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function cancelInTransaction({
    tenantScope,
    taskId,
    reasonCode = "operator_requested",
    now = new Date(),
  } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    const safeReasonCode = requiredExecutionTaskToken(reasonCode, "reasonCode", 120);
    const nowIso = normalizedExecutionTaskNow(now);
    try {
      timeoutExpiredTaskInTransaction(nowIso, safeTenantScope, safeTaskId);
      const current = readByTaskId(safeTaskId, safeTenantScope);
      if (!current) {
        return Object.freeze({ changed: false, reason: "not_found", task: null });
      }
      if (!["queued", "running", "waiting"].includes(current.status)) {
        return Object.freeze({ changed: false, reason: "not_cancelable", task: current });
      }
      const result = database.prepare(`
        UPDATE execution_tasks
        SET status = 'canceled', wait_reason_code = NULL,
            finished_at = ?, updated_at = ?, revision = revision + 1,
            last_error_code = ?, fencing_token = fencing_token + 1,
            lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
            heartbeat_at = NULL, lease_expires_at = NULL
        WHERE tenant_scope = ? AND task_id = ? AND status IN ('queued', 'running', 'waiting')
      `).run(nowIso, nowIso, safeReasonCode, safeTenantScope, safeTaskId);
      if (result.changes !== 1) {
        throw executionTaskError("execution_task_cancel_conflict", "execution task cancel lost its atomic transition");
      }
      appendStateEventInTransaction(readByTaskId(safeTaskId, safeTenantScope), {
        code: "task_canceled",
      });
      const task = readByTaskId(safeTaskId, safeTenantScope);
      return Object.freeze({ changed: true, reason: "canceled", task });
    } catch (error) {
      throw error;
    }
  }

  function cancelScheduledTaskOrFence({ expectedIdentity, stopGeneration, now = new Date() } = {}) {
    const identity = normalizeScheduleCancellationIdentity(expectedIdentity);
    const generation = boundedPositiveInteger(stopGeneration, "stopGeneration", 1, Number.MAX_SAFE_INTEGER);
    const nowIso = normalizedExecutionTaskNow(now);
    database.exec("BEGIN IMMEDIATE");
    try {
      timeoutExpiredTaskInTransaction(nowIso, identity.tenantScope, identity.taskId);
      const current = readByTaskId(identity.taskId, identity.tenantScope);
      if (current) {
        assertTaskMatchesScheduleCancellationIdentity(current, identity);
        if (!["queued", "running", "waiting"].includes(current.status)) {
          database.exec("COMMIT");
          return Object.freeze({
            changed: false,
            outcome: current.status,
            stopGeneration: generation,
            task: current,
          });
        }
        const canceled = database.prepare(`
          UPDATE execution_tasks
          SET status = 'canceled', wait_reason_code = NULL,
              finished_at = ?, updated_at = ?, revision = revision + 1,
              last_error_code = 'schedule_task_cancellation_fenced', fencing_token = fencing_token + 1,
              lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
              heartbeat_at = NULL, lease_expires_at = NULL
          WHERE tenant_scope = ? AND task_id = ? AND status IN ('queued', 'running', 'waiting')
        `).run(nowIso, nowIso, identity.tenantScope, identity.taskId);
        if (canceled.changes !== 1) {
          throw executionTaskError(
            "execution_task_schedule_cancel_conflict",
            "Schedule execution task cancellation lost its atomic transition",
          );
        }
        appendStateEventInTransaction(readByTaskId(identity.taskId, identity.tenantScope), {
          code: "task_canceled",
        });
        const task = readByTaskId(identity.taskId, identity.tenantScope);
        database.exec("COMMIT");
        return Object.freeze({ changed: true, outcome: "canceled", stopGeneration: generation, task });
      }

      const existingFence = readScheduleCancellationFence(identity.tenantScope, identity.taskId);
      if (existingFence) {
        assertScheduleCancellationFenceMatchesIdentity(existingFence, identity);
        if (existingFence.stop_generation > generation) {
          throw executionTaskError(
            "execution_task_schedule_cancel_generation_conflict",
            "Schedule cancellation stopGeneration cannot move backwards",
          );
        }
        if (existingFence.stop_generation === generation) {
          database.exec("COMMIT");
          return Object.freeze({ changed: false, outcome: "fenced", stopGeneration: generation, task: null });
        }
        const updated = database.prepare(`
          UPDATE execution_schedule_cancel_fences
          SET stop_generation = ?, updated_at = ?
          WHERE tenant_scope = ? AND task_id = ? AND stop_generation = ?
        `).run(
          generation,
          nowIso,
          identity.tenantScope,
          identity.taskId,
          existingFence.stop_generation,
        );
        if (updated.changes !== 1) {
          throw executionTaskError(
            "execution_task_schedule_cancel_conflict",
            "Schedule cancellation fence generation update lost its atomic transition",
          );
        }
        database.exec("COMMIT");
        return Object.freeze({ changed: true, outcome: "fenced", stopGeneration: generation, task: null });
      }

      const conflictingFence = database.prepare(`
        SELECT task_id
        FROM execution_schedule_cancel_fences
        WHERE tenant_scope = ? AND submission_scope = ? AND idempotency_key = ?
      `).get(identity.tenantScope, identity.submissionScope, identity.idempotencyKey);
      if (conflictingFence) {
        throw executionTaskError(
          "execution_task_schedule_cancel_fence_conflict",
          "Schedule cancellation submission identity is already fenced for another task",
        );
      }
      database.prepare(`
        INSERT INTO execution_schedule_cancel_fences (
          tenant_scope, task_id, employee_id, source_system_id, channel_id, task_type,
          submission_scope, idempotency_key, execution_input_kind, execution_input_ref_id,
          stop_generation, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        identity.tenantScope,
        identity.taskId,
        identity.employeeId,
        identity.sourceSystemId,
        identity.channelId,
        identity.taskType,
        identity.submissionScope,
        identity.idempotencyKey,
        identity.executionInputRef.kind,
        identity.executionInputRef.refId,
        generation,
        nowIso,
        nowIso,
      );
      database.exec("COMMIT");
      return Object.freeze({ changed: true, outcome: "fenced", stopGeneration: generation, task: null });
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function reconcileExpiredLeasesInTransaction(nowIso, tenantScope) {
    const deadlineExpired = database.prepare(`
      SELECT task_id
      FROM execution_tasks
      WHERE tenant_scope = ? AND status IN ('queued', 'running', 'waiting')
        AND execution_deadline_at IS NOT NULL AND execution_deadline_at <= ?
      ORDER BY enqueue_seq ASC
    `).all(tenantScope, nowIso);
    let timedOut = 0;
    for (const row of deadlineExpired) {
      if (timeoutExpiredTaskInTransaction(nowIso, tenantScope, row.task_id)) timedOut += 1;
    }
    const expired = database.prepare(`
      SELECT task_id, recovery_count, max_recoveries
      FROM execution_tasks
      WHERE tenant_scope = ? AND status = 'running' AND lease_expires_at <= ?
      ORDER BY enqueue_seq ASC
    `).all(tenantScope, nowIso);
    let requeued = 0;
    let lost = 0;
    for (const row of expired) {
      if (settleExpiredToolLoopBreakerInTransaction(nowIso, tenantScope, row.task_id)) continue;
      const canRecover = row.recovery_count < row.max_recoveries;
      const nextStatus = canRecover ? "queued" : "lost";
      const result = database.prepare(`
        UPDATE execution_tasks
        SET status = ?, wait_reason_code = ?, recovery_count = recovery_count + ?,
            last_error_code = ?, finished_at = ?, updated_at = ?, revision = revision + 1,
            lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
            heartbeat_at = NULL, lease_expires_at = NULL
        WHERE tenant_scope = ? AND task_id = ? AND status = 'running' AND lease_expires_at <= ?
      `).run(
        nextStatus,
        canRecover ? "awaiting_worker" : null,
        canRecover ? 1 : 0,
        canRecover ? "worker_lease_expired_requeued" : "worker_recovery_budget_exhausted",
        canRecover ? null : nowIso,
        nowIso,
        tenantScope,
        row.task_id,
        nowIso,
      );
      if (result.changes === 1) {
        appendStateEventInTransaction(readByTaskId(row.task_id, tenantScope), {
          code: canRecover ? "worker_lease_expired_requeued" : "worker_recovery_budget_exhausted",
        });
        if (canRecover) requeued += 1;
        else lost += 1;
      }
    }
    return Object.freeze({ examined: expired.length + deadlineExpired.length, requeued, lost, timedOut });
  }

  function settleExpiredToolLoopBreakerInTransaction(nowIso, tenantScope, taskId) {
    const row = database.prepare(`
      SELECT * FROM execution_tasks
      WHERE tenant_scope = ? AND task_id = ? AND status = 'running' AND lease_expires_at <= ?
    `).get(tenantScope, taskId, nowIso);
    if (!row) return false;
    const activitySnapshot = readRuntimeActivityState(tenantScope, taskId)?.activitySnapshot ||
      emptyRuntimeActivitySnapshot(taskId);
    const efficiencyState = readRuntimeToolEfficiencyState(database, row, {
      fingerprintKey: efficiencyFingerprintKey,
    });
    const sourceSnapshot = efficiencyState?.sourceSnapshot;
    const terminalActivities = activitySnapshot.activities.filter((activity) =>
      ["blocked", "completed", "failed", "rejected", "target_rejected"].includes(activity.status));
    const lastActivity = terminalActivities.at(-1);
    if (sourceSnapshot?.breaker?.status !== "triggered" ||
      sourceSnapshot.calls.length !== terminalActivities.length ||
      sourceSnapshot.breaker.activityId !== lastActivity?.activityId ||
      sourceSnapshot.breaker.sequence !== lastActivity?.sequence ||
      !runtimeEfficiencyMatchesTaskActivityPrefix({ activitySnapshot, row, sourceSnapshot })) return false;
    const result = database.prepare(`
      UPDATE execution_tasks
      SET status = 'blocked', wait_reason_code = NULL,
          last_error_code = 'agent_tool_loop_no_progress',
          result_summary = 'Agent turn was blocked by runtime policy.',
          finished_at = ?, updated_at = ?, revision = revision + 1,
          lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
          heartbeat_at = NULL, lease_expires_at = NULL
      WHERE tenant_scope = ? AND task_id = ? AND status = 'running' AND lease_expires_at <= ?
    `).run(nowIso, nowIso, tenantScope, taskId, nowIso);
    if (result.changes !== 1) return false;
    appendStateEventInTransaction(readByTaskId(taskId, tenantScope), { code: "worker_settled" });
    return true;
  }

  function timeoutExpiredTaskInTransaction(nowIso, tenantScope, taskId) {
    const result = database.prepare(`
      UPDATE execution_tasks
      SET status = 'timed_out', wait_reason_code = NULL,
          last_error_code = 'task_execution_timeout', result_summary = 'Execution stopped at a governed timeout boundary.',
          finished_at = ?, updated_at = ?, revision = revision + 1, fencing_token = fencing_token + 1,
          lease_id = NULL, worker_id_digest = NULL, claimed_at = NULL,
          heartbeat_at = NULL, lease_expires_at = NULL
      WHERE tenant_scope = ? AND task_id = ? AND status IN ('queued', 'running', 'waiting')
        AND execution_deadline_at IS NOT NULL AND execution_deadline_at <= ?
    `).run(nowIso, nowIso, tenantScope, taskId, nowIso);
    if (result.changes !== 1) return false;
    appendStateEventInTransaction(readByTaskId(taskId, tenantScope), { code: "worker_settled" });
    return true;
  }

  function refreshWaitReasonsInTransaction(nowIso, tenantScope, limits) {
    const activeRows = database.prepare(`
      SELECT tenant_scope, employee_id, actor_issuer, actor_subject_digest
      FROM execution_tasks
      WHERE tenant_scope = ? AND status = 'running' AND lease_expires_at > ?
    `).all(tenantScope, nowIso);
    const queuedRows = database.prepare(`
      SELECT task_id, tenant_scope, employee_id, actor_issuer, actor_subject_digest, wait_reason_code
      FROM execution_tasks
      WHERE tenant_scope = ? AND status = 'queued' AND available_at <= ?
        ${goalBindingAdmissionSql}
      ORDER BY queue_order ASC, enqueue_seq ASC
    `).all(tenantScope, nowIso);
    const employeeCounts = countBy(activeRows, employeeKey);
    const actorCounts = countBy(activeRows, actorKey);
    const blockedEmployees = new Set();
    const updateReason = database.prepare(`
      UPDATE execution_tasks
      SET wait_reason_code = ?, updated_at = ?, revision = revision + 1
      WHERE task_id = ? AND status = 'queued' AND wait_reason_code IS NOT ?
    `);
    for (const row of queuedRows) {
      let reason = "awaiting_worker";
      const safeEmployeeKey = employeeKey(row);
      if (activeRows.length >= limits.global) {
        reason = "global_capacity";
      } else if (blockedEmployees.has(safeEmployeeKey)) {
        reason = "employee_fifo";
      } else if ((employeeCounts.get(safeEmployeeKey) || 0) >= employeeLeaseLimit(limits, row.employee_id)) {
        reason = "employee_capacity";
        blockedEmployees.add(safeEmployeeKey);
      } else if ((actorCounts.get(actorKey(row)) || 0) >= limits.actor) {
        reason = "actor_capacity";
        blockedEmployees.add(safeEmployeeKey);
      }
      if (row.wait_reason_code !== reason) {
        const changedReason = updateReason.run(reason, nowIso, row.task_id, reason);
        if (changedReason.changes === 1) {
          appendStateEventInTransaction(readByTaskId(row.task_id, tenantScope), { code: "queue_wait_reason_changed" });
        }
      }
    }
    return Object.freeze({ activeCount: activeRows.length });
  }

  function listEvents({ tenantScope, taskId, afterSeq = 0, limit = 100 } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    const safeAfterSeq = normalizeTaskEventAfterSeq(afterSeq);
    const safeLimit = boundedPositiveInteger(limit, "limit", 1, 200);
    const task = readByTaskId(safeTaskId, safeTenantScope);
    if (!task) throw executionTaskError("execution_task_not_found", "execution task was not found");
    if (safeAfterSeq > task.latestEventSeq) {
      throw executionTaskError("task_event_cursor_ahead", "afterSeq is ahead of the latest task event");
    }
    if (safeAfterSeq < task.eventsPrunedThroughSeq) {
      return Object.freeze({
        events: Object.freeze([]),
        nextAfterSeq: safeAfterSeq,
        latestSeq: task.latestEventSeq,
        minAvailableSeq: task.eventsPrunedThroughSeq + 1,
        terminal: TERMINAL_TASK_STATUSES.has(task.status),
        hasMore: false,
        resetRequired: true,
      });
    }
    const rows = database.prepare(`
      SELECT *
      FROM execution_task_events
      WHERE tenant_scope = ? AND task_id = ? AND seq > ?
      ORDER BY seq ASC
      LIMIT ?
    `).all(safeTenantScope, safeTaskId, safeAfterSeq, safeLimit + 1);
    const hasMore = rows.length > safeLimit;
    const events = rows.slice(0, safeLimit).map(rowToTaskEvent);
    return Object.freeze({
      events: Object.freeze(events),
      nextAfterSeq: events.at(-1)?.seq ?? safeAfterSeq,
      latestSeq: task.latestEventSeq,
      minAvailableSeq: task.eventsPrunedThroughSeq + 1,
      terminal: TERMINAL_TASK_STATUSES.has(task.status),
      hasMore,
      resetRequired: false,
    });
  }

  function hasResultAvailable({ tenantScope, taskId } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    return Boolean(database.prepare(`
      SELECT 1
      FROM execution_task_events
      WHERE tenant_scope = ? AND task_id = ? AND event_type = 'task.result_available'
      LIMIT 1
    `).get(safeTenantScope, safeTaskId));
  }

  function appendProgressWithLease({
    tenantScope,
    taskId,
    leaseId,
    workerIdDigest,
    fencingToken,
    eventKey,
    stage,
    status,
    code,
    now = new Date(),
  } = {}) {
    return appendEventWithLease({
      identity: normalizeLeaseIdentity({ tenantScope, taskId, leaseId, workerIdDigest, fencingToken }),
      eventKey,
      eventType: "task.progress",
      data: { stage, status, code },
      now,
    });
  }

  function appendResultAvailableWithLease({
    tenantScope,
    taskId,
    leaseId,
    workerIdDigest,
    fencingToken,
    now = new Date(),
  } = {}) {
    return appendEventWithLease({
      identity: normalizeLeaseIdentity({ tenantScope, taskId, leaseId, workerIdDigest, fencingToken }),
      eventKey: "conversation_history",
      eventType: "task.result_available",
      data: { resultKind: "conversation_history" },
      now,
    });
  }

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

  function readArtifactRow(tenantScope, artifactId) {
    return database.prepare(`
      SELECT * FROM execution_task_artifacts WHERE tenant_scope = ? AND artifact_id = ?
    `).get(tenantScope, artifactId);
  }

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

  function appendEventWithLease({ identity, eventKey, eventType, data, now }) {
    const occurredAt = normalizedExecutionTaskNow(now);
    const safeEventKey = requiredExecutionTaskToken(eventKey, "eventKey", 160);
    const eventKeyDigest = taskEventKeyDigest(eventType === "task.result_available"
      ? ["result", safeEventKey]
      : ["progress", identity.fencingToken, safeEventKey]);
    const ownerDigest = taskEventOwnershipDigest(identity);
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      const liveOwnership = Boolean(task && task.status === "running" &&
        task.lease?.leaseId === identity.leaseId &&
        task.lease?.workerIdDigest === identity.workerIdDigest &&
        task.fencingToken === identity.fencingToken &&
        task.lease.expiresAt > occurredAt);
      const existing = database.prepare(`
        SELECT * FROM execution_task_events
        WHERE tenant_scope = ? AND task_id = ? AND event_key = ?
      `).get(identity.tenantScope, identity.taskId, eventKeyDigest);
      if (existing && (existing.ownership_digest === ownerDigest || liveOwnership)) {
        const normalized = normalizeTaskEventAppend({
          tenantScope: identity.tenantScope,
          taskId: identity.taskId,
          eventType,
          data,
          occurredAt,
        });
        const existingEvent = rowToTaskEvent(existing);
        if (existingEvent.eventType !== normalized.eventType ||
          JSON.stringify(existingEvent.data) !== JSON.stringify(normalized.data)) {
          throw executionTaskError("task_event_idempotency_conflict", "task event key conflicts with existing event data");
        }
        database.exec("COMMIT");
        return existingEvent;
      }
      if (!liveOwnership) {
        database.exec("COMMIT");
        return null;
      }
      const event = appendTaskEventInTransaction(task, {
        eventKeyDigest,
        eventType,
        data,
        occurredAt,
        ownershipDigest: ownerDigest,
      });
      database.exec("COMMIT");
      return event;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function appendStateEventInTransaction(task, { code = null } = {}) {
    return appendTaskEventInTransaction(task, {
      eventKeyDigest: taskEventKeyDigest(["state", task.revision, code || task.status]),
      eventType: "task.state_changed",
      data: {
        status: task.status,
        waitReasonCode: task.waitReasonCode,
        lastErrorCode: task.lastErrorCode,
        attemptCount: task.attemptCount,
        recoveryCount: task.recoveryCount,
        code,
      },
    });
  }

  function appendTaskEventInTransaction(task, {
    eventKeyDigest,
    eventType,
    data,
    occurredAt = null,
    ownershipDigest = null,
  } = {}) {
    const safeEventKeyDigest = requiredExecutionTaskDigest(eventKeyDigest, "eventKeyDigest");
    const event = normalizeTaskEventAppend({
      tenantScope: task?.tenantScope,
      taskId: task?.taskId,
      eventType,
      data,
      occurredAt: occurredAt || task?.updatedAt,
    });
    const existing = database.prepare(`
      SELECT * FROM execution_task_events
      WHERE tenant_scope = ? AND task_id = ? AND event_key = ?
    `).get(event.tenantScope, event.taskId, safeEventKeyDigest);
    if (existing) {
      const existingEvent = rowToTaskEvent(existing);
      if (existingEvent.eventType === event.eventType &&
        JSON.stringify(existingEvent.data) === JSON.stringify(event.data)) {
        return existingEvent;
      }
      throw executionTaskError("task_event_idempotency_conflict", "task event key conflicts with existing event data");
    }
    const nextSeq = Number(task.latestEventSeq || 0) + 1;
    const advanced = database.prepare(`
      UPDATE execution_tasks
      SET last_event_seq = ?
      WHERE tenant_scope = ? AND task_id = ? AND last_event_seq = ?
    `).run(nextSeq, event.tenantScope, event.taskId, task.latestEventSeq || 0);
    if (advanced.changes !== 1) {
      throw executionTaskError("task_event_sequence_conflict", "task event sequence lost its atomic transition");
    }
    database.prepare(`
      INSERT INTO execution_task_events (
        tenant_scope, task_id, seq, event_key, ownership_digest, contract_version, event_type, occurred_at,
        task_revision, status, wait_reason_code, last_error_code,
        attempt_count, recovery_count, progress_stage, progress_status,
        presentation_code, result_kind, artifact_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.tenantScope,
      event.taskId,
      nextSeq,
      safeEventKeyDigest,
      ownershipDigest,
      TASK_EVENT_CONTRACT_VERSION,
      event.eventType,
      event.occurredAt,
      task.revision,
      event.eventType === "task.state_changed" ? event.data.status : null,
      event.data.waitReasonCode || null,
      event.data.lastErrorCode || null,
      event.data.attemptCount ?? null,
      event.data.recoveryCount ?? null,
      event.data.stage || null,
      event.data.status && event.eventType === "task.progress" ? event.data.status : null,
      event.data.code || null,
      event.data.resultKind || null,
      event.data.artifactId || null,
    );
    return rowToTaskEvent(database.prepare(`
      SELECT * FROM execution_task_events
      WHERE tenant_scope = ? AND task_id = ? AND seq = ?
    `).get(event.tenantScope, event.taskId, nextSeq));
  }

  function readByTaskId(taskId, tenantScope) {
    const row = database.prepare(`
      SELECT * FROM execution_tasks WHERE tenant_scope = ? AND task_id = ?
    `).get(tenantScope, taskId);
    return row ? rowToTask(
      row,
      readRuntimeEvidenceRow(tenantScope, taskId),
      readRuntimeActivityState(tenantScope, taskId),
      readRuntimeSafeProvenanceState(database, row),
      readRuntimeToolEfficiencyState(database, row, { fingerprintKey: efficiencyFingerprintKey }),
    ) : null;
  }

  function readBySubmissionKey(tenantScope, submissionScope, idempotencyKey) {
    const row = database.prepare(`
      SELECT * FROM execution_tasks
      WHERE tenant_scope = ? AND submission_scope = ? AND idempotency_key = ?
    `).get(tenantScope, submissionScope, idempotencyKey);
    return row ? rowToTask(
      row,
      readRuntimeEvidenceRow(tenantScope, row.task_id),
      readRuntimeActivityState(tenantScope, row.task_id),
      readRuntimeSafeProvenanceState(database, row),
      readRuntimeToolEfficiencyState(database, row, { fingerprintKey: efficiencyFingerprintKey }),
    ) : null;
  }

  function recordRuntimeEvidenceWithLease(value = {}) {
    const identity = normalizeLeaseIdentity(value);
    const evidence = normalizeAgentRuntimeEvidence(value.evidence, { expectedTaskId: identity.taskId });
    if (!evidence.activitySnapshot) {
      throw executionTaskError(
        "runtime_evidence_legacy_write_forbidden",
        "new runtime evidence must use the canonical safe activity snapshot",
      );
    }
    if (evidence.activitySnapshot.activities.length !== evidence.toolCallCount ||
      (evidence.toolCallCount > 0 &&
        evidence.activitySnapshot.activities.at(-1)?.sequence !== evidence.toolCallCount)) {
      throw executionTaskError(
        "runtime_evidence_activity_count_invalid",
        "new runtime evidence must include every canonical activity sequence",
      );
    }
    const nowIso = normalizedExecutionTaskNow(value.now || new Date());
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      const existingRow = readRuntimeEvidenceRow(identity.tenantScope, identity.taskId);
      const existingActivitySnapshot = readRuntimeActivityState(
        identity.tenantScope,
        identity.taskId,
      )?.activitySnapshot || emptyRuntimeActivitySnapshot(identity.taskId);
      if (existingRow) {
        assertRuntimeEvidenceProgress(
          rowToRuntimeEvidence(existingRow, existingActivitySnapshot),
          evidence,
        );
      } else if (existingActivitySnapshot?.activities.length) {
        assertRuntimeSafeActivitySnapshotProgress(existingActivitySnapshot, evidence.activitySnapshot);
      } else {
        assertInitialRuntimeEvidence(evidence);
      }
      writeRuntimeActivitySnapshot({
        identity,
        existingSnapshot: existingActivitySnapshot,
        nextSnapshot: evidence.activitySnapshot,
        nowIso,
      });
      database.prepare(`
        INSERT INTO execution_task_runtime_evidence (
          tenant_scope, task_id, contract_version, status, real_model_requested,
          provider, model, reasoning_effort, adapter, request_count, tool_call_count,
          tool_calls_json, input_tokens, output_tokens, total_tokens, blocked_reason,
          provider_diagnostic_json, request_metrics_json, updated_at
        ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_scope, task_id) DO UPDATE SET
          status = excluded.status,
          request_count = excluded.request_count,
          tool_call_count = excluded.tool_call_count,
          tool_calls_json = excluded.tool_calls_json,
          input_tokens = excluded.input_tokens,
          output_tokens = excluded.output_tokens,
          total_tokens = excluded.total_tokens,
          blocked_reason = excluded.blocked_reason,
          provider_diagnostic_json = excluded.provider_diagnostic_json,
          request_metrics_json = excluded.request_metrics_json,
          updated_at = excluded.updated_at
      `).run(
        identity.tenantScope,
        identity.taskId,
        evidence.contractVersion,
        evidence.status,
        evidence.provider,
        evidence.model,
        evidence.reasoningEffort,
        evidence.adapter,
        evidence.requestCount,
        evidence.toolCallCount,
        "[]",
        evidence.usage.inputTokens,
        evidence.usage.outputTokens,
        evidence.usage.totalTokens,
        evidence.blockedReason,
        providerDiagnosticJson(evidence.providerDiagnostic),
        JSON.stringify(evidence.requestMetrics || []),
        nowIso,
      );
      const stored = rowToRuntimeEvidence(
        readRuntimeEvidenceRow(identity.tenantScope, identity.taskId),
        readRuntimeActivityState(identity.tenantScope, identity.taskId)?.activitySnapshot ||
          emptyRuntimeActivitySnapshot(identity.taskId),
      );
      database.exec("COMMIT");
      return stored;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function recordRuntimeActivityWithLease(value = {}) {
    const identity = normalizeLeaseIdentity(value);
    const nextSnapshot = normalizeRuntimeSafeActivitySnapshot(value.activitySnapshot, {
      expectedTaskId: identity.taskId,
    });
    const nowIso = normalizedExecutionTaskNow(value.now || new Date());
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      const existingSnapshot = readRuntimeActivityState(
        identity.tenantScope,
        identity.taskId,
      )?.activitySnapshot || null;
      writeRuntimeActivitySnapshot({ identity, existingSnapshot, nextSnapshot, nowIso });
      const stored = readRuntimeActivityState(identity.tenantScope, identity.taskId)?.activitySnapshot;
      database.exec("COMMIT");
      return Object.freeze({ activitySnapshot: stored, updatedAt: nowIso });
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function recordRuntimeProvenanceWithLease(value = {}) {
    const identity = normalizeLeaseIdentity(value);
    const nowIso = normalizedExecutionTaskNow(value.now || new Date());
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      const stored = writeRuntimeSafeProvenanceSource(database, {
        nowIso,
        sourceSnapshot: value.sourceSnapshot,
        task,
      });
      database.exec("COMMIT");
      return stored;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function recordRuntimeEfficiencyWithLease(value = {}) {
    const identity = normalizeLeaseIdentity(value);
    const nowIso = normalizedExecutionTaskNow(value.now || new Date());
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      const stored = writeRuntimeToolEfficiencyMutation(database, {
        fingerprintKey: efficiencyFingerprintKey,
        mutation: value.mutation,
        nowIso,
        task,
      });
      database.exec("COMMIT");
      return stored;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function writeRuntimeActivitySnapshot({ identity, existingSnapshot = null, nextSnapshot, nowIso }) {
    const current = existingSnapshot || normalizeRuntimeSafeActivitySnapshot({
      contractVersion: RUNTIME_SAFE_ACTIVITY_SNAPSHOT_CONTRACT_VERSION,
      taskId: identity.taskId,
      activities: [],
    }, { expectedTaskId: identity.taskId });
    assertRuntimeSafeActivitySnapshotProgress(current, nextSnapshot);
    if (isDeepStrictEqual(current, nextSnapshot)) return;
    const nextActivity = nextSnapshot.activities.at(-1);
    const previousActivity = current.activities.at(-1);
    if (nextSnapshot.activities.length === current.activities.length + 1) {
      database.prepare(`
        INSERT INTO execution_task_runtime_activities (
          tenant_scope, task_id, activity_id, sequence, contract_version, kind,
          subject_id, display_name, action_code, operation_code, status, updated_at
        ) VALUES (?, ?, ?, ?, 'runtime-safe-activity.v1', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        identity.tenantScope,
        identity.taskId,
        nextActivity.activityId,
        nextActivity.sequence,
        nextActivity.kind,
        nextActivity.subjectId,
        nextActivity.displayName,
        nextActivity.actionCode,
        nextActivity.operationCode || null,
        nextActivity.status,
        nowIso,
      );
      return;
    }
    const changed = database.prepare(`
      UPDATE execution_task_runtime_activities
      SET operation_code = ?, status = ?, updated_at = ?
      WHERE tenant_scope = ? AND task_id = ? AND activity_id = ? AND sequence = ?
        AND status = 'started' AND kind = ? AND subject_id = ?
        AND display_name = ? AND action_code = ? AND operation_code IS NULL
    `).run(
      nextActivity.operationCode || null,
      nextActivity.status,
      nowIso,
      identity.tenantScope,
      identity.taskId,
      previousActivity.activityId,
      previousActivity.sequence,
      previousActivity.kind,
      previousActivity.subjectId,
      previousActivity.displayName,
      previousActivity.actionCode,
    );
    if (changed.changes !== 1) {
      throw executionTaskError(
        "runtime_safe_activity_progress_conflict",
        "runtime activity lifecycle transition lost its atomic update",
      );
    }
  }

  function readRuntimeEvidenceRow(tenantScope, taskId) {
    return database.prepare(`
      SELECT * FROM execution_task_runtime_evidence
      WHERE tenant_scope = ? AND task_id = ?
    `).get(tenantScope, taskId) || null;
  }

  function readRuntimeEvidenceForTaskIds(tenantScope, taskIds) {
    if (!taskIds.length) return new Map();
    const placeholders = taskIds.map(() => "?").join(",");
    const rows = database.prepare(`
      SELECT * FROM execution_task_runtime_evidence
      WHERE tenant_scope = ? AND task_id IN (${placeholders})
    `).all(tenantScope, ...taskIds);
    return new Map(rows.map((row) => [row.task_id, row]));
  }

  function readRuntimeActivityState(tenantScope, taskId) {
    const rows = database.prepare(`
      SELECT * FROM execution_task_runtime_activities
      WHERE tenant_scope = ? AND task_id = ?
      ORDER BY sequence ASC
    `).all(tenantScope, taskId);
    if (!rows.length) return null;
    return Object.freeze({
      activitySnapshot: runtimeActivityRowsToSnapshot(rows, taskId),
      updatedAt: normalizedExecutionTaskNow(rows.at(-1).updated_at),
    });
  }

  function readRuntimeActivitiesForTaskIds(tenantScope, taskIds) {
    if (!taskIds.length) return new Map();
    const placeholders = taskIds.map(() => "?").join(",");
    const rows = database.prepare(`
      SELECT * FROM execution_task_runtime_activities
      WHERE tenant_scope = ? AND task_id IN (${placeholders})
      ORDER BY task_id ASC, sequence ASC
    `).all(tenantScope, ...taskIds);
    const grouped = new Map();
    for (const row of rows) {
      const current = grouped.get(row.task_id) || [];
      current.push(row);
      grouped.set(row.task_id, current);
    }
    return new Map([...grouped].map(([taskId, taskRows]) => [taskId, Object.freeze({
      activitySnapshot: runtimeActivityRowsToSnapshot(taskRows, taskId),
      updatedAt: normalizedExecutionTaskNow(taskRows.at(-1).updated_at),
    })]));
  }

  function prepareOperationReceiptWithLease(value = {}) {
    const identity = normalizeLeaseIdentity(value);
    const descriptor = normalizeOperationReceiptDescriptor(value);
    const nowIso = normalizedExecutionTaskNow(value.now || new Date());
    const ownerDigest = operationReceiptOwnershipDigest(identity);
    const preparedPayload = null;
    const payloadDigest = operationReceiptPayloadDigest(preparedPayload);
    const ciphertext = receiptCipher.encrypt(preparedPayload, descriptorAad(identity, descriptor, {
      status: "prepared",
      safeResultCode: null,
      payloadDigest,
      ownershipDigest: ownerDigest,
      createdAt: nowIso,
      updatedAt: nowIso,
      finishedAt: null,
    }));
    database.exec("BEGIN IMMEDIATE");
    try {
      const existing = readOperationReceiptRow(identity.tenantScope, identity.taskId, descriptor.toolCallId);
      if (existing) {
        assertSameOperationReceipt(existing, descriptor);
        database.exec("COMMIT");
        return Object.freeze({ created: false, receipt: rowToOperationReceipt(existing, receiptCipher) });
      }
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      database.prepare(`
        INSERT INTO execution_operation_receipts (
          tenant_scope, task_id, tool_call_id, operation_digest, contract_version,
          effect_kind, adapter_id, action_code, target_scope_digest, authorization_digest,
          recovery_mode, status, fencing_token, ownership_digest, safe_result_code,
          payload_digest, receipt_ciphertext, created_at, updated_at, finished_at
        ) VALUES (?, ?, ?, ?, 'operation-receipt.v1', ?, ?, ?, ?, ?, ?, 'prepared', ?, ?, NULL, ?, ?, ?, ?, NULL)
      `).run(
        identity.tenantScope,
        identity.taskId,
        descriptor.toolCallId,
        descriptor.operationDigest,
        descriptor.effectKind,
        descriptor.adapterId,
        descriptor.actionCode,
        descriptor.targetScopeDigest,
        descriptor.authorizationDigest,
        descriptor.recoveryMode,
        identity.fencingToken,
        ownerDigest,
        payloadDigest,
        ciphertext,
        nowIso,
        nowIso,
      );
      const receipt = rowToOperationReceipt(
        readOperationReceiptRow(identity.tenantScope, identity.taskId, descriptor.toolCallId),
        receiptCipher,
      );
      database.exec("COMMIT");
      return Object.freeze({ created: true, receipt });
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function readOperationReceiptExact({ tenantScope, taskId, toolCallId, operationDigest } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    const safeToolCallId = requiredExecutionTaskToken(toolCallId, "toolCallId", 180);
    const safeOperationDigest = requiredExecutionTaskDigest(operationDigest, "operationDigest");
    const row = readOperationReceiptRow(safeTenantScope, safeTaskId, safeToolCallId);
    if (!row) return null;
    if (row.operation_digest !== safeOperationDigest) {
      throw executionTaskError("operation_receipt_conflict", "toolCallId is already bound to a different operation digest");
    }
    return rowToOperationReceipt(row, receiptCipher);
  }

  function commitOperationReceiptWithLease(value = {}) {
    const identity = normalizeLeaseIdentity(value);
    const toolCallId = requiredExecutionTaskToken(value.toolCallId, "toolCallId", 180);
    const operationDigest = requiredExecutionTaskDigest(value.operationDigest, "operationDigest");
    const outcome = normalizeOperationEffectOutcome({
      status: value.status,
      safeResultCode: value.safeResultCode,
      receiptPayload: value.receiptPayload,
    });
    const status = outcome.status;
    const safeResultCode = outcome.safeResultCode;
    const nowIso = normalizedExecutionTaskNow(value.now || new Date());
    const payload = outcome.receiptPayload;
    const payloadDigest = operationReceiptPayloadDigest(payload);
    database.exec("BEGIN IMMEDIATE");
    try {
      const existing = readOperationReceiptRow(identity.tenantScope, identity.taskId, toolCallId);
      if (!existing) {
        database.exec("COMMIT");
        return null;
      }
      if (existing.operation_digest !== operationDigest) {
        throw executionTaskError("operation_receipt_conflict", "toolCallId is already bound to a different operation digest");
      }
      const ownerDigest = operationReceiptOwnershipDigest(identity);
      if (existing.status !== "prepared") {
        if (existing.status !== status || existing.safe_result_code !== safeResultCode || existing.payload_digest !== payloadDigest) {
          throw executionTaskError("operation_receipt_idempotency_conflict", "terminal operation receipt conflicts with the committed result");
        }
        const receipt = rowToOperationReceipt(existing, receiptCipher);
        database.exec("COMMIT");
        return receipt;
      }
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      const ownsPrepared = existing.ownership_digest === ownerDigest;
      const ownsCurrentTask = ownsLiveLease(task, identity, nowIso);
      if (!ownsPrepared && !ownsCurrentTask) {
        database.exec("COMMIT");
        return null;
      }
      const descriptor = descriptorFromReceiptRow(existing);
      const ciphertext = receiptCipher.encrypt(payload, descriptorAad(identity, descriptor, {
        status,
        safeResultCode,
        payloadDigest,
        ownershipDigest: ownerDigest,
        createdAt: existing.created_at,
        updatedAt: nowIso,
        finishedAt: nowIso,
      }));
      const changed = database.prepare(`
        UPDATE execution_operation_receipts
        SET status = ?, fencing_token = ?, ownership_digest = ?, safe_result_code = ?,
            payload_digest = ?, receipt_ciphertext = ?, updated_at = ?, finished_at = ?
        WHERE tenant_scope = ? AND task_id = ? AND tool_call_id = ?
          AND operation_digest = ? AND status = 'prepared'
      `).run(
        status,
        identity.fencingToken,
        ownerDigest,
        safeResultCode,
        payloadDigest,
        ciphertext,
        nowIso,
        nowIso,
        identity.tenantScope,
        identity.taskId,
        toolCallId,
        operationDigest,
      );
      if (changed.changes !== 1) {
        throw executionTaskError("operation_receipt_transition_conflict", "operation receipt terminal transition lost its atomic update");
      }
      const receipt = rowToOperationReceipt(
        readOperationReceiptRow(identity.tenantScope, identity.taskId, toolCallId),
        receiptCipher,
      );
      database.exec("COMMIT");
      return receipt;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function markPreparedOperationUnknownWithLease(value = {}) {
    const identity = normalizeLeaseIdentity(value);
    const toolCallId = requiredExecutionTaskToken(value.toolCallId, "toolCallId", 180);
    const operationDigest = requiredExecutionTaskDigest(value.operationDigest, "operationDigest");
    const suppliedPayload = normalizeOperationEffectOutcome({
      status: "unknown",
      safeResultCode: value.safeResultCode || "external_effect_unknown",
      receiptPayload: value.receiptPayload ?? null,
    }).receiptPayload;
    const retainedPayload = suppliedPayload === null ? {} : typeof suppliedPayload === "object" && !Array.isArray(suppliedPayload)
      ? suppliedPayload : { outcomePayload: suppliedPayload };
    const unknownOutcome = normalizeOperationEffectOutcome({
      status: "unknown",
      safeResultCode: value.safeResultCode || "external_effect_unknown",
      receiptPayload: { ...retainedPayload, recovery: "manual_review_required" },
    });
    const safeResultCode = unknownOutcome.safeResultCode;
    const nowIso = normalizedExecutionTaskNow(value.now || new Date());
    database.exec("BEGIN IMMEDIATE");
    try {
      const existing = readOperationReceiptRow(identity.tenantScope, identity.taskId, toolCallId);
      if (!existing) {
        database.exec("COMMIT");
        return null;
      }
      if (existing.operation_digest !== operationDigest) {
        throw executionTaskError("operation_receipt_conflict", "toolCallId is already bound to a different operation digest");
      }
      if (existing.status !== "prepared") {
        const receipt = rowToOperationReceipt(existing, receiptCipher);
        database.exec("COMMIT");
        return receipt;
      }
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      const ownerDigest = operationReceiptOwnershipDigest(identity);
      if (existing.ownership_digest !== ownerDigest && !ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      const descriptor = descriptorFromReceiptRow(existing);
      const payload = unknownOutcome.receiptPayload;
      const payloadDigest = operationReceiptPayloadDigest(payload);
      const ciphertext = receiptCipher.encrypt(payload, descriptorAad(identity, descriptor, {
        status: "unknown",
        safeResultCode,
        payloadDigest,
        ownershipDigest: ownerDigest,
        createdAt: existing.created_at,
        updatedAt: nowIso,
        finishedAt: nowIso,
      }));
      const changed = database.prepare(`
        UPDATE execution_operation_receipts
        SET status = 'unknown', fencing_token = ?, ownership_digest = ?, safe_result_code = ?,
            payload_digest = ?, receipt_ciphertext = ?, updated_at = ?, finished_at = ?
        WHERE tenant_scope = ? AND task_id = ? AND tool_call_id = ?
          AND operation_digest = ? AND status = 'prepared'
      `).run(
        identity.fencingToken,
        ownerDigest,
        safeResultCode,
        payloadDigest,
        ciphertext,
        nowIso,
        nowIso,
        identity.tenantScope,
        identity.taskId,
        toolCallId,
        operationDigest,
      );
      if (changed.changes !== 1) {
        throw executionTaskError("operation_receipt_transition_conflict", "prepared receipt recovery lost its atomic update");
      }
      const receipt = rowToOperationReceipt(
        readOperationReceiptRow(identity.tenantScope, identity.taskId, toolCallId),
        receiptCipher,
      );
      database.exec("COMMIT");
      return receipt;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function readOperationReceiptRow(tenantScope, taskId, toolCallId) {
    return database.prepare(`
      SELECT * FROM execution_operation_receipts
      WHERE tenant_scope = ? AND task_id = ? AND tool_call_id = ?
    `).get(tenantScope, taskId, toolCallId) || null;
  }

  function readScheduleCancellationFence(tenantScope, taskId) {
    return database.prepare(`
      SELECT *
      FROM execution_schedule_cancel_fences
      WHERE tenant_scope = ? AND task_id = ?
    `).get(tenantScope, taskId) || null;
  }

  function readScheduleCancellationFenceBySubmissionKey(tenantScope, submissionScope, idempotencyKey) {
    return database.prepare(`
      SELECT *
      FROM execution_schedule_cancel_fences
      WHERE tenant_scope = ? AND submission_scope = ? AND idempotency_key = ?
    `).get(tenantScope, submissionScope, idempotencyKey) || null;
  }

  function summarizeOperationReceipts({ tenantScope, taskId } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    if (!readByTaskId(safeTaskId, safeTenantScope)) return null;
    const counts = database.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'prepared' THEN 1 ELSE 0 END) AS prepared,
        SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
        SUM(CASE WHEN status = 'definitive_failed' THEN 1 ELSE 0 END) AS definitive_failed,
        SUM(CASE WHEN status = 'unknown' THEN 1 ELSE 0 END) AS unknown_count
      FROM execution_operation_receipts
      WHERE tenant_scope = ? AND task_id = ?
    `).get(safeTenantScope, safeTaskId);
    const summary = {
      total: Number(counts?.total || 0),
      prepared: Number(counts?.prepared || 0),
      succeeded: Number(counts?.succeeded || 0),
      definitiveFailed: Number(counts?.definitive_failed || 0),
      unknown: Number(counts?.unknown_count || 0),
    };
    const effectState = summary.prepared > 0 || summary.unknown > 0
      ? "reconcile_required"
      : "settled";
    const evidenceDigest = taskEventKeyDigest([
      "execution-operation-receipt-summary.v1",
      safeTenantScope,
      safeTaskId,
      summary.total,
      summary.prepared,
      summary.succeeded,
      summary.definitiveFailed,
      summary.unknown,
      effectState,
    ]);
    return Object.freeze({ ...summary, effectState, evidenceDigest });
  }

  function listOperationReceiptExternalReferences({ tenantScope, taskId } = {}) {
    const safeTenantScope = requiredExecutionTaskToken(tenantScope, "tenantScope", 160);
    const safeTaskId = requiredExecutionTaskToken(taskId, "taskId", 128);
    if (!readByTaskId(safeTaskId, safeTenantScope)) return Object.freeze([]);
    const rows = database.prepare(`
      SELECT * FROM execution_operation_receipts
      WHERE tenant_scope = ? AND task_id = ? AND status = 'succeeded'
      ORDER BY created_at ASC, tool_call_id ASC
    `).all(safeTenantScope, safeTaskId);
    return Object.freeze(rows
      .map((row) => operationReceiptExternalReference(rowToOperationReceipt(row, receiptCipher)))
      .filter(Boolean));
  }

  function beginProviderAttemptWithLease(value = {}) {
    const { descriptor, identity, nowIso } = normalizeProviderAttemptMutation(
      value,
      PROVIDER_ATTEMPT_BEGIN_FIELDS,
    );
    const ownershipDigest = providerAttemptOwnershipDigest(identity);
    const evidence = createProviderAttemptReceiptEvidence({
      descriptor,
      status: "dispatch_prepared",
    });
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!task) {
        database.exec("COMMIT");
        return null;
      }
      requireProviderAttemptTaskBinding(task, descriptor);
      const existing = readProviderAttemptReceiptRow(identity.tenantScope, identity.taskId);
      if (existing) {
        assertSameProviderAttemptDescriptor(existing, descriptor);
        const receipt = rowToProviderAttemptReceipt(existing);
        database.exec("COMMIT");
        return Object.freeze({ created: false, receipt });
      }
      if (!ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      database.prepare(`
        INSERT INTO execution_provider_attempt_receipts (
          tenant_scope, task_id, execution_scope_id, purpose, provider_request_id,
          request_digest, provider_binding_digest, input_digest, recovery_mode,
          contract_version, attempt_number, status, fencing_token, ownership_digest,
          safe_result_code, ingest_ref, ingest_evidence_digest, attempt_evidence_digest,
          receipt_evidence_digest, created_at, updated_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'provider-attempt-receipt.v1', 1,
          'dispatch_prepared', ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, NULL)
      `).run(
        descriptor.tenantScope,
        descriptor.taskId,
        descriptor.executionScopeId,
        descriptor.purpose,
        descriptor.providerRequestId,
        descriptor.requestDigest,
        descriptor.providerBindingDigest,
        descriptor.inputDigest,
        descriptor.recoveryMode,
        identity.fencingToken,
        ownershipDigest,
        evidence.attemptEvidenceDigest,
        evidence.receiptEvidenceDigest,
        nowIso,
        nowIso,
      );
      const receipt = rowToProviderAttemptReceipt(
        readProviderAttemptReceiptRow(identity.tenantScope, identity.taskId),
      );
      database.exec("COMMIT");
      return Object.freeze({ created: true, receipt });
    } catch (error) {
      rollbackIfActive(database);
      if (String(error?.message || "").includes("execution_provider_attempt_receipts.tenant_scope")) {
        throw executionTaskError(
          "provider_attempt_request_conflict",
          "provider request identity is already bound to another canonical task",
        );
      }
      throw error;
    }
  }

  function commitProviderAttemptWithLease(value = {}) {
    const { descriptor, identity, nowIso } = normalizeProviderAttemptMutation(
      value,
      PROVIDER_ATTEMPT_COMMIT_FIELDS,
    );
    if (!new Set(["response_recorded", "definitive_failed", "unknown"]).has(value.status)) {
      throw executionTaskError("provider_attempt_status_invalid", "provider attempt terminal status is invalid");
    }
    const evidence = createProviderAttemptReceiptEvidence({
      descriptor,
      status: value.status,
      safeResultCode: value.safeResultCode,
      ingestRef: value.ingestRef,
      ingestEvidenceDigest: value.ingestEvidenceDigest,
    });
    const ownershipDigest = providerAttemptOwnershipDigest(identity);
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!task) {
        database.exec("COMMIT");
        return null;
      }
      requireProviderAttemptTaskBinding(task, descriptor);
      const existing = readProviderAttemptReceiptRow(identity.tenantScope, identity.taskId);
      if (!existing) {
        database.exec("COMMIT");
        return null;
      }
      assertSameProviderAttemptDescriptor(existing, descriptor);
      if (existing.status !== "dispatch_prepared") {
        const receipt = rowToProviderAttemptReceipt(existing);
        if (receipt.status !== evidence.status || receipt.safeResultCode !== evidence.safeResultCode ||
          receipt.ingestRef !== evidence.ingestRef ||
          receipt.ingestEvidenceDigest !== evidence.ingestEvidenceDigest ||
          receipt.attemptEvidenceDigest !== evidence.attemptEvidenceDigest ||
          receipt.receiptEvidenceDigest !== evidence.receiptEvidenceDigest) {
          throw executionTaskError(
            "provider_attempt_idempotency_conflict",
            "terminal provider attempt receipt conflicts with the committed evidence",
          );
        }
        database.exec("COMMIT");
        return receipt;
      }
      if (existing.ownership_digest !== ownershipDigest && !ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      const changed = database.prepare(`
        UPDATE execution_provider_attempt_receipts
        SET status = ?, fencing_token = ?, ownership_digest = ?, safe_result_code = ?,
            ingest_ref = ?, ingest_evidence_digest = ?, attempt_evidence_digest = ?,
            receipt_evidence_digest = ?, updated_at = ?, finished_at = ?
        WHERE tenant_scope = ? AND task_id = ? AND status = 'dispatch_prepared'
      `).run(
        evidence.status,
        identity.fencingToken,
        ownershipDigest,
        evidence.safeResultCode,
        evidence.ingestRef,
        evidence.ingestEvidenceDigest,
        evidence.attemptEvidenceDigest,
        evidence.receiptEvidenceDigest,
        nowIso,
        nowIso,
        identity.tenantScope,
        identity.taskId,
      );
      if (changed.changes !== 1) {
        throw executionTaskError(
          "provider_attempt_transition_conflict",
          "provider attempt terminal transition lost its atomic update",
        );
      }
      const receipt = rowToProviderAttemptReceipt(
        readProviderAttemptReceiptRow(identity.tenantScope, identity.taskId),
      );
      database.exec("COMMIT");
      return receipt;
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function readProviderAttemptReceiptExact(value = {}) {
    requireExactProviderAttemptObject(
      value,
      PROVIDER_ATTEMPT_READ_FIELDS,
      "provider_attempt_read_request_invalid",
    );
    const tenantScope = requiredExecutionTaskToken(value.tenantScope, "tenantScope", 160);
    const taskId = requiredExecutionTaskToken(value.taskId, "taskId", 128);
    const executionScopeId = requiredExecutionTaskToken(value.executionScopeId, "executionScopeId", 180);
    const purpose = requiredExecutionTaskToken(value.purpose, "purpose", 180);
    const row = readProviderAttemptReceiptRow(tenantScope, taskId);
    if (!row) return null;
    if (row.execution_scope_id !== executionScopeId || row.purpose !== purpose) {
      throw executionTaskError(
        "provider_attempt_receipt_conflict",
        "provider attempt receipt is bound to a different execution scope or purpose",
      );
    }
    const receipt = rowToProviderAttemptReceipt(row);
    const task = readByTaskId(taskId, tenantScope);
    if (!task) throw executionTaskError(
      "provider_attempt_receipt_integrity_invalid",
      "provider attempt receipt lost its canonical task",
    );
    requireProviderAttemptTaskBinding(task, receipt);
    return receipt;
  }

  function readProviderAttemptReceiptRow(tenantScope, taskId) {
    return database.prepare(`
      SELECT * FROM execution_provider_attempt_receipts
      WHERE tenant_scope = ? AND task_id = ?
    `).get(tenantScope, taskId) || null;
  }

  function createDesktopSandboxDispatchAttemptWithLease(value = {}) {
    const { attempt, identity, nowIso } = normalizeDesktopSandboxDispatchAttemptCreate(value);
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!task) {
        database.exec("COMMIT");
        return null;
      }
      requireDesktopSandboxDispatchAttemptTaskBinding(task, attempt);
      const existing = readDesktopSandboxDispatchAttemptRow(identity.tenantScope, attempt.attemptId);
      if (existing) {
        const stored = rowToDesktopSandboxDispatchAttempt(existing);
        assertSameDesktopSandboxDispatchAttempt(stored, attempt);
        database.exec("COMMIT");
        return Object.freeze({ created: false, attempt: stored });
      }
      if (!ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      database.prepare(`
        INSERT INTO execution_desktop_sandbox_dispatch_attempts (
          tenant_scope, task_id, attempt_id, contract_version, device_session_digest, profile_digest,
          operation_digest, task_input_digest, workspace_input_digest, attempt_lease_fence_digest, attempt_lease_fencing_token,
          status, transition_lease_fence_digest, transition_lease_fencing_token, state_evidence_digest,
          created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        attempt.tenantScope,
        attempt.taskId,
        attempt.attemptId,
        attempt.contractVersion,
        attempt.deviceSessionDigest,
        attempt.profileDigest,
        attempt.operationDigest,
        attempt.taskInputDigest,
        attempt.workspaceInputDigest,
        attempt.attemptLeaseFenceDigest,
        attempt.attemptLeaseFencingToken,
        attempt.status,
        attempt.transitionLeaseFenceDigest,
        attempt.transitionLeaseFencingToken,
        attempt.stateEvidenceDigest,
        attempt.createdAt,
        attempt.updatedAt,
        attempt.expiresAt,
      );
      const stored = rowToDesktopSandboxDispatchAttempt(
        readDesktopSandboxDispatchAttemptRow(identity.tenantScope, attempt.attemptId),
      );
      database.exec("COMMIT");
      return Object.freeze({ created: true, attempt: stored });
    } catch (error) {
      rollbackIfActive(database);
      if (String(error?.message || "").includes("execution_desktop_sandbox_dispatch_attempts.tenant_scope")) {
        throw executionTaskError(
          "desktop_sandbox_dispatch_attempt_operation_conflict",
          "canonical task operation already owns a different Desktop Sandbox dispatch attempt",
        );
      }
      throw error;
    }
  }

  function transitionDesktopSandboxDispatchAttemptWithLease(value = {}) {
    const { attemptId, deviceSessionDigest, identity, nextStatus, nowIso } =
      normalizeDesktopSandboxDispatchAttemptTransition(value);
    database.exec("BEGIN IMMEDIATE");
    try {
      const task = readByTaskId(identity.taskId, identity.tenantScope);
      if (!task) {
        database.exec("COMMIT");
        return null;
      }
      const row = readDesktopSandboxDispatchAttemptRow(identity.tenantScope, attemptId);
      if (!row) {
        database.exec("COMMIT");
        return null;
      }
      const stored = rowToDesktopSandboxDispatchAttempt(row);
      if (stored.taskId !== identity.taskId) {
        throw executionTaskError(
          "desktop_sandbox_dispatch_attempt_scope_conflict",
          "Desktop Sandbox dispatch attempt does not belong to the canonical task",
        );
      }
      requireDesktopSandboxDispatchAttemptTaskBinding(task, stored);
      const preparedClaim = stored.status === "prepared" && nextStatus === "running";
      if (!preparedClaim && !ownsLiveLease(task, identity, nowIso)) {
        database.exec("COMMIT");
        return null;
      }
      const next = transitionDesktopSandboxDispatchAttempt({
        attempt: stored,
        deviceSessionDigest,
        nextStatus,
        now: nowIso,
        taskIdentity: { taskId: identity.taskId, tenantScope: identity.tenantScope },
        taskOwnership: {
          fencingToken: identity.fencingToken,
          leaseId: identity.leaseId,
          workerIdDigest: identity.workerIdDigest,
        },
      });
      const changed = database.prepare(`
        UPDATE execution_desktop_sandbox_dispatch_attempts
        SET status = ?, transition_lease_fence_digest = ?, transition_lease_fencing_token = ?,
            state_evidence_digest = ?, updated_at = ?
        WHERE tenant_scope = ? AND attempt_id = ? AND state_evidence_digest = ?
      `).run(
        next.status,
        next.transitionLeaseFenceDigest,
        next.transitionLeaseFencingToken,
        next.stateEvidenceDigest,
        next.updatedAt,
        identity.tenantScope,
        attemptId,
        stored.stateEvidenceDigest,
      );
      if (changed.changes !== 1) {
        throw executionTaskError(
          "desktop_sandbox_dispatch_attempt_transition_conflict",
          "Desktop Sandbox dispatch transition lost its atomic update",
        );
      }
      database.exec("COMMIT");
      return rowToDesktopSandboxDispatchAttempt(
        readDesktopSandboxDispatchAttemptRow(identity.tenantScope, attemptId),
      );
    } catch (error) {
      rollbackIfActive(database);
      throw error;
    }
  }

  function readDesktopSandboxDispatchAttemptExact(value = {}) {
    requireExactDesktopSandboxDispatchAttemptObject(
      value,
      DESKTOP_SANDBOX_DISPATCH_ATTEMPT_READ_FIELDS,
      "desktop_sandbox_dispatch_attempt_read_request_invalid",
    );
    const tenantScope = requiredExecutionTaskToken(value.tenantScope, "tenantScope", 160);
    const taskId = requiredExecutionTaskToken(value.taskId, "taskId", 128);
    const attemptId = requiredExecutionTaskToken(value.attemptId, "attemptId", 180).toLowerCase();
    const row = readDesktopSandboxDispatchAttemptRow(tenantScope, attemptId);
    if (!row) return null;
    const attempt = rowToDesktopSandboxDispatchAttempt(row);
    if (attempt.taskId !== taskId) {
      throw executionTaskError(
        "desktop_sandbox_dispatch_attempt_scope_conflict",
        "Desktop Sandbox dispatch attempt does not belong to the canonical task",
      );
    }
    const task = readByTaskId(taskId, tenantScope);
    if (!task) {
      throw executionTaskError(
        "desktop_sandbox_dispatch_attempt_integrity_invalid",
        "Desktop Sandbox dispatch attempt lost its canonical task",
      );
    }
    requireDesktopSandboxDispatchAttemptTaskBinding(task, attempt);
    return attempt;
  }

  // This is a locator for the existing canonical attempt authority, not a
  // second dispatch queue. An omitted attempt id is permitted only when one
  // currently prepared attempt is uniquely bound to the authenticated Device.
  function readDesktopSandboxDispatchAttemptForDevice(value = {}) {
    requireExactDesktopSandboxDispatchAttemptObject(
      value,
      DESKTOP_SANDBOX_DISPATCH_ATTEMPT_DEVICE_READ_FIELDS,
      "desktop_sandbox_dispatch_attempt_device_read_request_invalid",
    );
    const tenantScope = requiredExecutionTaskToken(value.tenantScope, "tenantScope", 160);
    const deviceSessionDigest = requiredExecutionTaskDigest(value.deviceSessionDigest, "deviceSessionDigest");
    const nowIso = normalizedExecutionTaskNow(value.now);
    const attemptId = String(value.attemptId || "").trim().toLowerCase();
    if (attemptId && !/^sandbox_dispatch_[a-z0-9][a-z0-9._:-]{0,159}$/.test(attemptId)) {
      throw executionTaskError(
        "desktop_sandbox_dispatch_attempt_device_read_request_invalid",
        "Desktop Sandbox dispatch Device lookup attempt id is invalid",
      );
    }
    const rows = database.prepare(attemptId ? `
      SELECT * FROM execution_desktop_sandbox_dispatch_attempts
      WHERE tenant_scope = ? AND device_session_digest = ? AND attempt_id = ?
      LIMIT 2
    ` : `
      SELECT * FROM execution_desktop_sandbox_dispatch_attempts
      WHERE tenant_scope = ? AND device_session_digest = ? AND status = 'prepared' AND expires_at > ?
      ORDER BY created_at ASC, attempt_id ASC
      LIMIT 2
    `).all(
      tenantScope,
      deviceSessionDigest,
      ...(attemptId ? [attemptId] : [nowIso]),
    );
    if (rows.length !== 1) return null;
    const attempt = rowToDesktopSandboxDispatchAttempt(rows[0]);
    if (!attemptId && attempt.status !== "prepared") return null;
    const task = readByTaskId(attempt.taskId, tenantScope);
    if (!task) {
      throw executionTaskError(
        "desktop_sandbox_dispatch_attempt_integrity_invalid",
        "Desktop Sandbox dispatch attempt lost its canonical task",
      );
    }
    requireDesktopSandboxDispatchAttemptTaskBinding(task, attempt);
    const identity = {
      fencingToken: attempt.attemptLeaseFencingToken,
      leaseId: task.lease?.leaseId,
      taskId: attempt.taskId,
      tenantScope,
      workerIdDigest: task.lease?.workerIdDigest,
    };
    // A prepared claim is the local-execution handoff boundary. Do not add a
    // second live-worker-lease gate after the immutable attempt was prepared.
    if (attempt.status !== "prepared" && (!task.lease || !ownsLiveLease(task, identity, nowIso))) return null;
    return Object.freeze({ attempt, task });
  }

  function readDesktopSandboxDispatchAttemptRow(tenantScope, attemptId) {
    return database.prepare(`
      SELECT * FROM execution_desktop_sandbox_dispatch_attempts
      WHERE tenant_scope = ? AND attempt_id = ?
    `).get(tenantScope, attemptId) || null;
  }

  const personalAutomations = createPersonalAutomationRepository({ database, submitTaskInTransaction: submitOrGetInTransaction, readTask: readByTaskId, enabled: schemaVersion >= 24 });
  const groups = createGroupRepository({
    database,
    submitTaskInTransaction: submitOrGetInTransaction,
    cancelTaskInTransaction: cancelInTransaction,
    readTask: readByTaskId,
    readEffects: summarizeOperationReceipts,
    listArtifacts, readArtifactForDownload,
  });
  const workGoalBindings = schemaVersion >= 26 ? createWorkGoalTaskBindingRepository({
    database, groups, submitTaskInTransaction: submitOrGetInTransaction, readTask: readByTaskId,
    enabled: workGoalContextSchemaPhase === "activate",
  }) : null;

  return Object.freeze({
    deviceReads,
    groups,
    workGoalBindings,
    personalAutomations,
    adapterKind: "sqlite_durable",
    assertSubmissionCompatible,
    appendProgressWithLease,
    appendResultAvailableWithLease,
    beginProviderAttemptWithLease,
    createDesktopSandboxDispatchAttemptWithLease,
    beginArtifactObjectCleanup,
    canPublishArtifactWithLease,
    cancel,
    cancelScheduledTaskOrFence,
    claimNext,
    close: () => closeSqliteDatabase(database),
    contractVersion: EXECUTION_TASK_REPOSITORY_CONTRACT_VERSION,
    deploymentScope: "single_center",
    distributedCoordination: false,
    get,
    hasResultAvailable,
    list,
    listByActor,
    listArtifacts,
    listArtifactObjectCleanupCandidates,
    listReusableArtifactGrants,
    listEvents,
    listOpsIncidentArchive: opsIncidentDiagnosisStore.listArchive,
    listOpsTerminalCandidates: opsIncidentDiagnosisStore.listTerminalCandidates,
    listOperationReceiptExternalReferences,
    isArtifactObjectReferenced,
    markPreparedOperationUnknownWithLease,
    markArtifactObjectReconcileRequired,
    markReady,
    peekNextQueued,
    reconcileExpiredLeases,
    readOperationReceiptExact,
    readArtifactObjectCleanupCandidate,
    readArtifactForDownload,
    readReusableArtifactGrant,
    readProviderAttemptReceiptExact,
    readDesktopSandboxDispatchAttemptExact,
    readDesktopSandboxDispatchAttemptForDevice,
    recordRuntimeActivityWithLease,
    recordRuntimeEfficiencyWithLease,
    recordRuntimeEvidenceWithLease,
    recordRuntimeProvenanceWithLease,
    retireExpiredArtifactAuthorities,
    renewLease,
    reorderQueuedByActor,
    releaseToWaitingWithLease,
    schemaVersion,
    summarizeOpsRuntimeTaskAnalytics: createOpsTaskAnalyticsReader(database),
    summarizeOpsModelRequestAnalytics: createOpsModelRequestAnalyticsReader(database),
    summarizeOpsRuntimeTasks: opsIncidentDiagnosisStore.summarizeRuntimeTasks,
    summarizeOpsRuntimeTaskPerformance: opsIncidentDiagnosisStore.summarizeRuntimeTaskPerformance,
    backfillOpsIncidentDiagnoses: opsIncidentDiagnosisStore.backfillInitialDiagnoses,
    diagnoseOpsIncidentsWithRuntimeEvidence: opsIncidentDiagnosisStore.diagnoseWithRuntimeEvidence,
    createOpsIncidentDiagnosisRequest: opsIncidentDiagnosisStore.createDiagnosisRequest,
    getOpsIncidentDiagnosisRequest: opsIncidentDiagnosisStore.getDiagnosisRequest,
    getOpsIncidentHead: opsIncidentDiagnosisStore.getIncidentHead,
    completeOpsIncidentDiagnosisRequest: opsIncidentDiagnosisStore.completeDiagnosisRequest,
    appendOpsIncidentDiagnosis: opsIncidentDiagnosisStore.appendOperatorDiagnosis,
    taskEventContractVersion: TASK_EVENT_CONTRACT_VERSION,
    settleWithLease,
    finalizeArtifactObjectCleanup,
    submitOrGet,
    summarizeUsageByEmployee,
    summarizeOperationReceipts,
    prepareOperationReceiptWithLease,
    publishArtifactWithLease,
    saveReusableArtifactGrant,
    commitOperationReceiptWithLease,
    commitProviderAttemptWithLease,
    transitionDesktopSandboxDispatchAttemptWithLease,
  });
}

function employeeLeaseLimit(limits, employeeId) {
  if (!limits.resolveEmployee) return limits.employee;
  try {
    return boundedPositiveInteger(limits.resolveEmployee(employeeId), "maxEmployeeLeases", 1, Number.MAX_SAFE_INTEGER);
  } catch {
    return limits.employee;
  }
}

function assertRuntimeEvidenceProgress(existing, next) {
  for (const field of ["contractVersion", "provider", "model", "reasoningEffort", "adapter"]) {
    if (existing[field] !== next[field]) {
      throw executionTaskError(
        "runtime_evidence_identity_conflict",
        `runtime evidence changed immutable ${field}`,
      );
    }
  }
  const existingSafeActivityFormat = Boolean(existing.activitySnapshot);
  const nextSafeActivityFormat = Boolean(next.activitySnapshot);
  if (existingSafeActivityFormat !== nextSafeActivityFormat) {
    throw executionTaskError(
      "runtime_evidence_identity_conflict",
      "runtime evidence activity format cannot change within one task",
    );
  }
  if (next.requestCount < existing.requestCount || next.toolCallCount < existing.toolCallCount) {
    throw executionTaskError(
      "runtime_evidence_progress_conflict",
      "runtime evidence counts cannot move backwards",
    );
  }
  for (const field of ["inputTokens", "outputTokens", "totalTokens"]) {
    const previous = existing.usage[field];
    const current = next.usage[field];
    if (previous !== null && (current === null || current < previous)) {
      throw executionTaskError(
        "runtime_evidence_progress_conflict",
        `runtime evidence ${field} cannot move backwards`,
      );
    }
  }
  const existingMetrics = existing.requestMetrics || [];
  const nextMetrics = next.requestMetrics || [];
  const existingLastSequence = existingMetrics.at(-1)?.sequence || 0;
  const nextLastSequence = nextMetrics.at(-1)?.sequence || 0;
  if (nextLastSequence < existingLastSequence || nextLastSequence > next.requestCount) {
    throw executionTaskError(
      "runtime_evidence_progress_conflict",
      "runtime request metrics cannot move backwards or exceed the request count",
    );
  }
  const nextBySequence = new Map(nextMetrics.map((metric) => [metric.sequence, metric]));
  existingMetrics.forEach((metric) => {
    const current = nextBySequence.get(metric.sequence);
    const completedStartedMetric = metric.status === "started" && current &&
      ["received", "failed"].includes(current.status) &&
      ["sequence", "startedAt", "inputItemCount", "inputCharacterCount"].every((key) => metric[key] === current[key]);
    if (current && !isDeepStrictEqual(metric, current) && !completedStartedMetric) {
      throw executionTaskError(
        "runtime_evidence_progress_conflict",
        "runtime request metric identity cannot change",
      );
    }
  });
  if (existingSafeActivityFormat) {
    try {
      assertRuntimeSafeActivitySnapshotProgress(existing.activitySnapshot, next.activitySnapshot);
    } catch (error) {
      throw executionTaskError(
        error?.code || "runtime_evidence_activity_conflict",
        "runtime evidence safe activity identity or lifecycle changed",
      );
    }
    const appendedActivity = next.activitySnapshot.activities.length > existing.activitySnapshot.activities.length;
    const settledActivity = existing.activitySnapshot.activities.some((previous, index) =>
      previous.status === "started" && next.activitySnapshot.activities[index]?.status !== "started");
    if ((appendedActivity && next.status !== "tool_call_started") ||
      (settledActivity && next.status !== "tool_call_completed")) {
      throw executionTaskError(
        "runtime_safe_activity_progress_conflict",
        "runtime evidence status does not match the safe activity lifecycle transition",
      );
    }
    return;
  }
  if (next.toolCalls.length < existing.toolCalls.length) {
    throw executionTaskError(
      "runtime_evidence_progress_conflict",
      "runtime evidence Tool list cannot move backwards",
    );
  }
  existing.toolCalls.forEach((previous, index) => {
    const current = next.toolCalls[index];
    if (!current || previous.sequence !== current.sequence || previous.name !== current.name ||
      (previous.skillId && previous.skillId !== current.skillId) ||
      (previous.status !== "running" && previous.status !== current.status)) {
      throw executionTaskError(
        "runtime_evidence_tool_conflict",
        "runtime evidence Tool identity or terminal status changed",
      );
    }
  });
}

function assertInitialRuntimeEvidence(evidence) {
  if (!evidence.activitySnapshot?.activities.length) return;
  if (evidence.activitySnapshot.activities.length !== 1 ||
    evidence.activitySnapshot.activities[0].status !== "started" ||
    evidence.status !== "tool_call_started") {
    throw executionTaskError(
      "runtime_safe_activity_progress_conflict",
      "the first persisted safe activity must record one started invocation",
    );
  }
}

function artifactObjectCleanupCandidateSelectSql() {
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

function rowToArtifactObjectCleanupCandidate(row) {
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

function reusableArtifactGrantSelectSql() {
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

function rowToReusableArtifactGrantRecord(row) {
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

function reusableArtifactActorIdentity({ tenantScope, actorIssuer, actorSubjectDigest } = {}) {
  return Object.freeze({
    tenantScope: requiredExecutionTaskToken(tenantScope, "tenantScope", 160),
    actorIssuer: requiredExecutionTaskToken(actorIssuer, "actorIssuer", 160),
    actorSubjectDigest: requiredExecutionTaskDigest(actorSubjectDigest, "actorSubjectDigest"),
  });
}

function sameArtifactPublication(existing, requested) {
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

function rowToOperationReceipt(row, receiptCipher) {
  const descriptor = descriptorFromReceiptRow(row);
  const identity = {
    tenantScope: row.tenant_scope,
    taskId: row.task_id,
    fencingToken: row.fencing_token,
  };
  const payload = receiptCipher.decrypt(row.receipt_ciphertext, descriptorAad(identity, descriptor, {
    status: row.status,
    safeResultCode: row.safe_result_code,
    payloadDigest: row.payload_digest,
    ownershipDigest: row.ownership_digest,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  }));
  if (operationReceiptPayloadDigest(payload) !== row.payload_digest) {
    throw executionTaskError("operation_receipt_integrity_invalid", "operation receipt payload digest did not match its encrypted content");
  }
  return Object.freeze({
    contractVersion: row.contract_version,
    tenantScope: row.tenant_scope,
    taskId: row.task_id,
    toolCallId: row.tool_call_id,
    operationDigest: row.operation_digest,
    effectKind: row.effect_kind,
    adapterId: row.adapter_id,
    actionCode: row.action_code,
    targetScopeDigest: row.target_scope_digest,
    authorizationDigest: row.authorization_digest,
    recoveryMode: row.recovery_mode,
    status: row.status,
    fencingToken: row.fencing_token,
    safeResultCode: row.safe_result_code,
    payload,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  });
}

function operationReceiptExternalReference(receipt = {}) {
  if (receipt.status !== "succeeded" || receipt.safeResultCode !== "external_write_succeeded") return null;
  if (receipt.adapterId !== "feishu-approval-openapi" || receipt.actionCode !== "approval.instances.create") return null;
  const instanceCode = safeExternalReferenceValue(
    receipt.payload?.toolResult?.data?.instance_code ||
    receipt.payload?.toolResult?.data?.instanceCode ||
    receipt.payload?.data?.instance_code ||
    receipt.payload?.instance_code,
  );
  if (!instanceCode) return null;
  return Object.freeze({
    contractVersion: "runtime-task-external-reference.v1",
    type: "feishu_approval_instance",
    label: "飞书审批实例",
    sourceField: "toolResult.data.instance_code",
    value: instanceCode,
    targetSystem: "feishu_approval",
    actionCode: receipt.actionCode,
    createdAt: receipt.createdAt,
    finishedAt: receipt.finishedAt || "",
  });
}

function safeExternalReferenceValue(value) {
  const text = String(value || "").trim();
  if (!text || text.length > 200 || /[\u0000-\u001F\u007F]/.test(text)) return "";
  if (!/^[A-Za-z0-9_.:-]{6,200}$/.test(text)) return "";
  return text;
}

function rowToProviderAttemptReceipt(row) {
  if (!row) throw executionTaskError("provider_attempt_receipt_invalid", "provider attempt receipt is missing");
  try {
    return normalizeProviderAttemptReceipt({
      contractVersion: row.contract_version,
      tenantScope: row.tenant_scope,
      taskId: row.task_id,
      executionScopeId: row.execution_scope_id,
      purpose: row.purpose,
      providerRequestId: row.provider_request_id,
      requestDigest: row.request_digest,
      providerBindingDigest: row.provider_binding_digest,
      inputDigest: row.input_digest,
      recoveryMode: row.recovery_mode,
      attemptNumber: row.attempt_number,
      status: row.status,
      fencingToken: row.fencing_token,
      ownershipDigest: row.ownership_digest,
      safeResultCode: row.safe_result_code,
      ingestRef: row.ingest_ref,
      ingestEvidenceDigest: row.ingest_evidence_digest,
      attemptEvidenceDigest: row.attempt_evidence_digest,
      receiptEvidenceDigest: row.receipt_evidence_digest,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      finishedAt: row.finished_at,
    });
  } catch {
    throw executionTaskError(
      "provider_attempt_receipt_integrity_invalid",
      "provider attempt receipt failed its canonical integrity contract",
    );
  }
}

function normalizeProviderAttemptMutation(value, fields) {
  requireExactProviderAttemptObject(value, fields, "provider_attempt_request_invalid");
  const descriptor = normalizeProviderAttemptDescriptor({
    contractVersion: value.contractVersion,
    tenantScope: value.tenantScope,
    taskId: value.taskId,
    executionScopeId: value.executionScopeId,
    purpose: value.purpose,
    providerRequestId: value.providerRequestId,
    requestDigest: value.requestDigest,
    providerBindingDigest: value.providerBindingDigest,
    inputDigest: value.inputDigest,
    recoveryMode: value.recoveryMode,
  });
  return Object.freeze({
    descriptor,
    identity: normalizeLeaseIdentity(value),
    nowIso: normalizedExecutionTaskNow(value.now),
  });
}

function requireExactProviderAttemptObject(value, fields, code) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw executionTaskError(code, "provider attempt request must be a plain exact object");
  }
  const keys = Object.keys(value);
  if (keys.length !== fields.size || keys.some((key) => !fields.has(key))) {
    throw executionTaskError(code, "provider attempt request contains unknown or missing fields");
  }
}

function normalizeDesktopSandboxDispatchAttemptCreate(value) {
  requireExactDesktopSandboxDispatchAttemptObject(
    value,
    DESKTOP_SANDBOX_DISPATCH_ATTEMPT_CREATE_FIELDS,
    "desktop_sandbox_dispatch_attempt_request_invalid",
  );
  const identity = normalizeLeaseIdentity(value);
  const nowIso = normalizedExecutionTaskNow(value.now);
  return Object.freeze({
    attempt: createDesktopSandboxDispatchAttempt({
      attemptId: value.attemptId,
      deviceSessionDigest: value.deviceSessionDigest,
      expiresAt: value.expiresAt,
      taskInputDigest: value.taskInputDigest,
      workspaceInputDigest: value.workspaceInputDigest,
      now: nowIso,
      operationDigest: value.operationDigest,
      profileDigest: value.profileDigest,
      taskIdentity: { taskId: identity.taskId, tenantScope: identity.tenantScope },
      taskOwnership: {
        fencingToken: identity.fencingToken,
        leaseId: identity.leaseId,
        workerIdDigest: identity.workerIdDigest,
      },
    }),
    identity,
    nowIso,
  });
}

function normalizeDesktopSandboxDispatchAttemptTransition(value) {
  requireExactDesktopSandboxDispatchAttemptObject(
    value,
    DESKTOP_SANDBOX_DISPATCH_ATTEMPT_TRANSITION_FIELDS,
    "desktop_sandbox_dispatch_attempt_transition_request_invalid",
  );
  return Object.freeze({
    attemptId: requiredExecutionTaskToken(value.attemptId, "attemptId", 180).toLowerCase(),
    deviceSessionDigest: requiredExecutionTaskDigest(value.deviceSessionDigest, "deviceSessionDigest"),
    identity: normalizeLeaseIdentity(value),
    nextStatus: String(value.nextStatus || "").trim(),
    nowIso: normalizedExecutionTaskNow(value.now),
  });
}

function requireExactDesktopSandboxDispatchAttemptObject(value, fields, code) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw executionTaskError(code, "Desktop Sandbox dispatch attempt request must be a plain exact object");
  }
  const keys = Object.keys(value);
  if (keys.length !== fields.size || keys.some((key) => !fields.has(key))) {
    throw executionTaskError(code, "Desktop Sandbox dispatch attempt request contains unknown or missing fields");
  }
}

function rowToDesktopSandboxDispatchAttempt(row) {
  if (!row) throw executionTaskError("desktop_sandbox_dispatch_attempt_integrity_invalid");
  try {
    return normalizeDesktopSandboxDispatchAttempt({
      attemptLeaseFenceDigest: row.attempt_lease_fence_digest,
      attemptLeaseFencingToken: row.attempt_lease_fencing_token,
      attemptId: row.attempt_id,
      contractVersion: row.contract_version,
      createdAt: row.created_at,
      deviceSessionDigest: row.device_session_digest,
      expiresAt: row.expires_at,
      taskInputDigest: row.task_input_digest,
      workspaceInputDigest: row.workspace_input_digest,
      operationDigest: row.operation_digest,
      profileDigest: row.profile_digest,
      stateEvidenceDigest: row.state_evidence_digest,
      status: row.status,
      taskId: row.task_id,
      tenantScope: row.tenant_scope,
      transitionLeaseFenceDigest: row.transition_lease_fence_digest,
      transitionLeaseFencingToken: row.transition_lease_fencing_token,
      updatedAt: row.updated_at,
    });
  } catch {
    throw executionTaskError(
      "desktop_sandbox_dispatch_attempt_integrity_invalid",
      "Desktop Sandbox dispatch attempt failed its canonical integrity contract",
    );
  }
}

function requireDesktopSandboxDispatchAttemptTaskBinding(task, attempt) {
  if (task.tenantScope !== attempt.tenantScope || task.taskId !== attempt.taskId ||
    task.inputDigest !== attempt.taskInputDigest) {
    throw executionTaskError(
      "desktop_sandbox_dispatch_attempt_task_binding_mismatch",
      "Desktop Sandbox dispatch attempt does not match the canonical task input authority",
    );
  }
}

function assertSameDesktopSandboxDispatchAttempt(stored, attempt) {
  const immutableFields = [
    "attemptLeaseFenceDigest", "attemptLeaseFencingToken", "attemptId", "contractVersion", "createdAt",
    "deviceSessionDigest", "expiresAt", "operationDigest", "profileDigest", "taskId", "taskInputDigest", "tenantScope",
    "workspaceInputDigest",
  ];
  if (immutableFields.some((field) => stored[field] !== attempt[field])) {
    throw executionTaskError(
      "desktop_sandbox_dispatch_attempt_idempotency_conflict",
      "Desktop Sandbox dispatch attempt identity conflicts with its canonical state",
    );
  }
}

function assertSameProviderAttemptDescriptor(row, descriptor) {
  const fields = {
    contractVersion: row.contract_version,
    tenantScope: row.tenant_scope,
    taskId: row.task_id,
    executionScopeId: row.execution_scope_id,
    purpose: row.purpose,
    providerRequestId: row.provider_request_id,
    requestDigest: row.request_digest,
    providerBindingDigest: row.provider_binding_digest,
    inputDigest: row.input_digest,
    recoveryMode: row.recovery_mode,
  };
  let stored;
  try {
    stored = normalizeProviderAttemptDescriptor(fields);
  } catch {
    throw executionTaskError(
      "provider_attempt_receipt_integrity_invalid",
      "stored provider attempt descriptor is invalid",
    );
  }
  if (!isDeepStrictEqual(stored, descriptor)) {
    throw executionTaskError(
      "provider_attempt_receipt_conflict",
      "canonical task already owns a different Provider attempt descriptor",
    );
  }
}

function requireProviderAttemptTaskBinding(task, descriptor) {
  if (task.tenantScope !== descriptor.tenantScope || task.taskId !== descriptor.taskId ||
    task.inputDigest !== descriptor.inputDigest) {
    throw executionTaskError(
      "provider_attempt_task_binding_mismatch",
      "Provider attempt descriptor does not match the canonical task input authority",
    );
  }
}

function providerAttemptOwnershipDigest(identity) {
  return taskEventKeyDigest([
    "provider-attempt-owner.v1",
    identity.tenantScope,
    identity.taskId,
    identity.leaseId,
    identity.workerIdDigest,
    identity.fencingToken,
  ]);
}

function descriptorFromReceiptRow(row) {
  return Object.freeze({
    toolCallId: row.tool_call_id,
    operationDigest: row.operation_digest,
    effectKind: row.effect_kind,
    adapterId: row.adapter_id,
    actionCode: row.action_code,
    targetScopeDigest: row.target_scope_digest,
    authorizationDigest: row.authorization_digest,
    recoveryMode: row.recovery_mode,
  });
}

function normalizeOperationReceiptDescriptor(value = {}) {
  const normalized = normalizeOperationReceiptRequest({
    contractVersion: "operation-receipt.v1",
    tenantScope: value.tenantScope,
    taskId: value.taskId,
    toolCallId: value.toolCallId,
    operationDigest: value.operationDigest,
    effectKind: value.effectKind,
    adapterId: value.adapterId,
    actionCode: value.actionCode,
    targetScopeDigest: value.targetScopeDigest,
    authorizationDigest: value.authorizationDigest,
    recoveryMode: value.recoveryMode,
  });
  return Object.freeze({
    toolCallId: normalized.toolCallId,
    operationDigest: normalized.operationDigest,
    effectKind: normalized.effectKind,
    adapterId: normalized.adapterId,
    actionCode: normalized.actionCode,
    targetScopeDigest: normalized.targetScopeDigest,
    authorizationDigest: normalized.authorizationDigest,
    recoveryMode: normalized.recoveryMode,
  });
}

function assertSameOperationReceipt(row, descriptor) {
  const existing = descriptorFromReceiptRow(row);
  if (Object.keys(existing).some((key) => existing[key] !== descriptor[key])) {
    throw executionTaskError("operation_receipt_conflict", "toolCallId is already bound to different immutable operation receipt fields");
  }
}

function operationReceiptPayloadDigest(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function operationReceiptOwnershipDigest(identity) {
  return taskEventKeyDigest([
    "operation-receipt-owner.v1",
    identity.tenantScope,
    identity.taskId,
    identity.leaseId,
    identity.workerIdDigest,
    identity.fencingToken,
  ]);
}

function descriptorAad(identity, descriptor, receiptState = {}) {
  return [
    "operation-receipt.v1",
    identity.tenantScope,
    identity.taskId,
    descriptor.toolCallId,
    descriptor.operationDigest,
    descriptor.effectKind,
    descriptor.adapterId,
    descriptor.actionCode,
    descriptor.targetScopeDigest,
    descriptor.authorizationDigest,
    descriptor.recoveryMode,
    identity.fencingToken,
    receiptState.status,
    receiptState.safeResultCode || "",
    receiptState.payloadDigest,
    receiptState.ownershipDigest,
    receiptState.createdAt,
    receiptState.updatedAt,
    receiptState.finishedAt || "",
  ].join("\0");
}

function ownsLiveLease(task, identity, nowIso) {
  return Boolean(task && task.status === "running" &&
    task.lease?.leaseId === identity.leaseId &&
    task.lease?.workerIdDigest === identity.workerIdDigest &&
    task.fencingToken === identity.fencingToken &&
    task.lease.expiresAt > nowIso);
}

export function createReceiptCipher(value) {
  if (value === null || value === undefined) {
    return Object.freeze({
      decrypt: () => { throw executionTaskError("operation_receipt_encryption_unavailable", "operation receipt encryption key is unavailable"); },
      encrypt: () => { throw executionTaskError("operation_receipt_encryption_unavailable", "operation receipt encryption key is unavailable"); },
    });
  }
  const key = Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(value);
  if (key.length !== 32) throw new TypeError("receiptEncryptionKey must contain exactly 32 bytes");
  return Object.freeze({
    encrypt(payload, aad) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(aad, "utf8"));
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
      return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64")).join(".");
    },
    decrypt(envelope, aad) {
      try {
        const [iv, tag, ciphertext] = String(envelope || "").split(".").map((part) => Buffer.from(part, "base64"));
        if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length) throw new Error("invalid envelope");
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAAD(Buffer.from(aad, "utf8"));
        decipher.setAuthTag(tag);
        return JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8"));
      } catch {
        throw executionTaskError("operation_receipt_decryption_failed", "operation receipt could not be decrypted or authenticated");
      }
    },
  });
}

function isSameImmutableSubmission(task, submission) {
  return task.tenantScope === submission.tenantScope &&
    task.actorIssuer === submission.actorIssuer &&
    task.actorSubjectDigest === submission.actorSubjectDigest &&
    task.employeeId === submission.employeeId &&
    task.employeeVersion === submission.employeeVersion &&
    task.sessionId === submission.sessionId &&
    task.sourceSystemId === submission.sourceSystemId &&
    task.channelId === submission.channelId &&
    task.taskType === submission.taskType &&
    task.inputDigest === submission.inputDigest &&
    task.executionInputRef.kind === submission.executionInputRef.kind &&
    task.executionInputRef.refId === submission.executionInputRef.refId &&
    task.priority === submission.priority &&
    task.maxRecoveries === submission.maxRecoveries &&
    task.providerTimeoutPolicy.policyVersion === submission.providerTimeoutPolicy.policyVersion &&
    task.providerTimeoutPolicy.connectMs === submission.providerTimeoutPolicy.connectMs &&
    task.providerTimeoutPolicy.firstSemanticOutputMs === submission.providerTimeoutPolicy.firstSemanticOutputMs &&
    task.providerTimeoutPolicy.streamIdleMs === submission.providerTimeoutPolicy.streamIdleMs &&
    task.providerTimeoutPolicy.requestTotalMs === submission.providerTimeoutPolicy.requestTotalMs &&
    task.providerTimeoutPolicy.taskExecutionTotalMs === submission.providerTimeoutPolicy.taskExecutionTotalMs;
}

function normalizeScheduleCancellationIdentity(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw executionTaskError(
      "execution_task_schedule_cancel_identity_invalid",
      "expectedIdentity must be an exact Schedule task identity",
    );
  }
  const executionInputRef = value.executionInputRef;
  if (!executionInputRef || typeof executionInputRef !== "object" || Array.isArray(executionInputRef)) {
    throw executionTaskError(
      "execution_task_schedule_cancel_identity_invalid",
      "expectedIdentity.executionInputRef must be an object",
    );
  }
  const identity = Object.freeze({
    tenantScope: requiredExecutionTaskToken(value.tenantScope, "expectedIdentity.tenantScope", 160),
    taskId: requiredExecutionTaskToken(value.taskId, "expectedIdentity.taskId", 128),
    employeeId: requiredExecutionTaskToken(value.employeeId, "expectedIdentity.employeeId", 160),
    sourceSystemId: requiredExecutionTaskToken(value.sourceSystemId, "expectedIdentity.sourceSystemId", 120),
    channelId: requiredExecutionTaskToken(value.channelId, "expectedIdentity.channelId", 120),
    taskType: requiredExecutionTaskToken(value.taskType, "expectedIdentity.taskType", 120),
    submissionScope: requiredExecutionTaskToken(value.submissionScope, "expectedIdentity.submissionScope", 240),
    idempotencyKey: requiredExecutionTaskToken(value.idempotencyKey, "expectedIdentity.idempotencyKey", 240),
    executionInputRef: Object.freeze({
      kind: requiredExecutionTaskToken(executionInputRef.kind, "expectedIdentity.executionInputRef.kind", 40),
      refId: requiredExecutionTaskToken(executionInputRef.refId, "expectedIdentity.executionInputRef.refId", 240),
    }),
  });
  if (identity.sourceSystemId !== "digital-workforce-scheduler" || identity.channelId !== "schedule" ||
    identity.taskType !== "scheduled_employee_task" || identity.executionInputRef.kind !== "artifact_ref") {
    throw executionTaskError(
      "execution_task_schedule_cancel_identity_invalid",
      "expectedIdentity must identify a canonical Schedule execution task",
    );
  }
  return identity;
}

function assertTaskMatchesScheduleCancellationIdentity(task, identity) {
  if (task.tenantScope !== identity.tenantScope || task.taskId !== identity.taskId ||
    task.employeeId !== identity.employeeId || task.sourceSystemId !== identity.sourceSystemId ||
    task.channelId !== identity.channelId || task.taskType !== identity.taskType ||
    task.submissionScope !== identity.submissionScope || task.idempotencyKey !== identity.idempotencyKey ||
    task.executionInputRef.kind !== identity.executionInputRef.kind ||
    task.executionInputRef.refId !== identity.executionInputRef.refId) {
    throw executionTaskError(
      "execution_task_schedule_cancel_identity_conflict",
      "existing execution task does not match the exact Schedule cancellation identity",
    );
  }
}

function assertScheduleCancellationFenceMatchesIdentity(fence, identity) {
  if (fence.tenant_scope !== identity.tenantScope || fence.task_id !== identity.taskId ||
    fence.employee_id !== identity.employeeId || fence.source_system_id !== identity.sourceSystemId ||
    fence.channel_id !== identity.channelId || fence.task_type !== identity.taskType ||
    fence.submission_scope !== identity.submissionScope || fence.idempotency_key !== identity.idempotencyKey ||
    fence.execution_input_kind !== identity.executionInputRef.kind ||
    fence.execution_input_ref_id !== identity.executionInputRef.refId) {
    throw executionTaskError(
      "execution_task_schedule_cancel_fence_conflict",
      "existing Schedule cancellation fence does not match expectedIdentity",
    );
  }
}

function assertSubmissionMatchesScheduleCancellationFence(submission, fence) {
  assertScheduleCancellationFenceMatchesIdentity(fence, {
    tenantScope: submission.tenantScope,
    taskId: submission.taskId,
    employeeId: submission.employeeId,
    sourceSystemId: submission.sourceSystemId,
    channelId: submission.channelId,
    taskType: submission.taskType,
    submissionScope: submission.submissionScope,
    idempotencyKey: submission.idempotencyKey,
    executionInputRef: submission.executionInputRef,
  });
}

function normalizeLeaseIdentity({ tenantScope, taskId, leaseId, workerIdDigest, fencingToken }) {
  const safeFencingToken = Number(fencingToken);
  if (!Number.isSafeInteger(safeFencingToken) || safeFencingToken < 1) {
    throw executionTaskError("execution_task_fencing_token_invalid", "fencingToken must be a positive integer");
  }
  return Object.freeze({
    tenantScope: requiredExecutionTaskToken(tenantScope, "tenantScope", 160),
    taskId: requiredExecutionTaskToken(taskId, "taskId", 128),
    leaseId: requiredExecutionTaskToken(leaseId, "leaseId", 128),
    workerIdDigest: requiredExecutionTaskDigest(workerIdDigest, "workerIdDigest"),
    fencingToken: safeFencingToken,
  });
}

function countBy(rows, keyFor) {
  const counts = new Map();
  for (const row of rows) {
    const key = keyFor(row);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

function actorKey(row) {
  return `${row.tenant_scope}\0${row.actor_issuer}\0${row.actor_subject_digest}`;
}

function employeeKey(row) {
  return `${row.tenant_scope}\0${row.employee_id}`;
}

function requiredDatabasePath(value) {
  const databasePath = String(value || "").trim();
  if (!databasePath) throw new TypeError("execution task databasePath is required");
  return databasePath === ":memory:" ? databasePath : path.resolve(databasePath);
}

function normalizeImportSummary(value) {
  if (value === undefined || value === null || value === "") return null;
  const summary = String(value).trim();
  if (!summary || summary.length > 500 || /[\r\n\0]/.test(summary)) {
    throw executionTaskError(
      "execution_task_result_summary_invalid",
      "resultSummary must be a single-line audit-safe summary no longer than 500 characters",
    );
  }
  return summary;
}

function runtimeTaskListOrder(value) {
  if (value === "queue") return "enqueue_seq ASC";
  if (value === "recent") return "updated_at DESC, enqueue_seq DESC";
  throw executionTaskError("execution_task_list_order_invalid", "order must be queue or recent");
}

function boundedPositiveInteger(value, fieldName, min, max) {
  const normalized = Number(value);
  if (!Number.isSafeInteger(normalized) || normalized < min || normalized > max) {
    throw executionTaskError(
      "execution_task_integer_invalid",
      `${fieldName} must be an integer between ${min} and ${max}`,
    );
  }
  return normalized;
}

function boundedNonNegativeInteger(value, fieldName, max) {
  const normalized = Number(value);
  if (!Number.isSafeInteger(normalized) || normalized < 0 || normalized > max) {
    throw executionTaskError(
      "execution_task_integer_invalid",
      `${fieldName} must be an integer between 0 and ${max}`,
    );
  }
  return normalized;
}

function boundedArtifactCleanupLimit(value) {
  return boundedPositiveInteger(value, "artifact cleanup limit", 1, 500);
}

function requiredPositiveArtifactSize(value) {
  const normalized = Number(value);
  if (!Number.isSafeInteger(normalized) || normalized <= 0) {
    throw executionTaskError("artifact_object_size_invalid", "artifact object size must be a positive integer");
  }
  return normalized;
}

function requiredNonNegativeInteger(value, fieldName) {
  const normalized = Number(value);
  if (!Number.isSafeInteger(normalized) || normalized < 0) {
    throw executionTaskError("artifact_cleanup_integer_invalid", `${fieldName} must be a non-negative integer`);
  }
  return normalized;
}

function requiredPositiveInteger(value, fieldName) {
  const normalized = requiredNonNegativeInteger(value, fieldName);
  if (normalized === 0) {
    throw executionTaskError("artifact_cleanup_integer_invalid", `${fieldName} must be a positive integer`);
  }
  return normalized;
}

function artifactCleanupResultCode(value) {
  const normalized = String(value || "").trim();
  if (!ARTIFACT_CLEANUP_RESULT_CODES.has(normalized)) {
    throw executionTaskError("artifact_cleanup_result_code_invalid", "artifact cleanup result code is invalid");
  }
  return normalized;
}

function taskEventOwnershipDigest(identity) {
  return taskEventKeyDigest([
    "task-event-owner.v1",
    identity.tenantScope,
    identity.taskId,
    identity.leaseId,
    identity.workerIdDigest,
    identity.fencingToken,
  ]);
}
