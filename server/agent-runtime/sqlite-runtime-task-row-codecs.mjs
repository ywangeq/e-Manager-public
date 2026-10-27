import { executionTaskError, normalizedExecutionTaskNow } from "./runtime-task-contract-v1.mjs";
import { normalizeAgentRuntimeEvidence } from "./runtime-task-evidence-contract-v1.mjs";
import {
  canonicalRuntimeSafeActivityId,
  normalizeRuntimeSafeActivitySnapshot,
  RUNTIME_SAFE_ACTIVITY_SNAPSHOT_CONTRACT_VERSION,
  runtimeSafeActivityDisplayName,
} from "./runtime-safe-activity-contract-v1.mjs";
import { normalizeArtifactRef } from "./artifact-ref-contract-v1.mjs";
import { normalizeProviderRuntimeDiagnostic } from "./provider-errors.mjs";
import { DEFAULT_PROVIDER_DIAGNOSTIC_JSON } from "./sqlite-runtime-task-schema-sql.mjs";
function runtimeActivityRowsToSnapshot(rows, taskId) {
  return normalizeRuntimeSafeActivitySnapshot({
    contractVersion: RUNTIME_SAFE_ACTIVITY_SNAPSHOT_CONTRACT_VERSION,
    taskId,
    activities: rows.map((row) => ({
      activityId: row.activity_id,
      sequence: row.sequence,
      kind: row.kind,
      subjectId: row.subject_id,
      displayName: row.display_name,
      actionCode: row.action_code,
      ...(row.operation_code ? { operationCode: row.operation_code } : {}),
      status: row.status,
    })),
  }, { expectedTaskId: taskId });
}

function legacyRuntimeSafeActivitySnapshot({ taskId, toolCalls = [] } = {}) {
  return normalizeRuntimeSafeActivitySnapshot({
    contractVersion: RUNTIME_SAFE_ACTIVITY_SNAPSHOT_CONTRACT_VERSION,
    taskId,
    activities: toolCalls.map((call) => ({
      activityId: canonicalRuntimeSafeActivityId(taskId, call.sequence),
      sequence: call.sequence,
      kind: "tool",
      subjectId: "declared-tool",
      displayName: runtimeSafeActivityDisplayName("tool.execute"),
      actionCode: "tool.execute",
      status: call.status === "running" ? "started" : call.status,
    })),
  }, { expectedTaskId: taskId });
}

function emptyRuntimeActivitySnapshot(taskId) {
  return normalizeRuntimeSafeActivitySnapshot({
    contractVersion: RUNTIME_SAFE_ACTIVITY_SNAPSHOT_CONTRACT_VERSION,
    taskId,
    activities: [],
  }, { expectedTaskId: taskId });
}

function rowToTask(
  row,
  runtimeEvidenceRow = null,
  runtimeActivityState = null,
  runtimeProvenanceState = null,
  runtimeEfficiencyState = null,
) {
  const activitySnapshot = runtimeActivityState?.activitySnapshot ||
    (runtimeEvidenceRow ? emptyRuntimeActivitySnapshot(row.task_id) : null);
  if (runtimeEfficiencyState && !runtimeEfficiencyMatchesTaskActivityPrefix({
    activitySnapshot: activitySnapshot || emptyRuntimeActivitySnapshot(row.task_id),
    row,
    sourceSnapshot: runtimeEfficiencyState.sourceSnapshot,
  })) {
    throw executionTaskError(
      "runtime_tool_efficiency_task_activity_conflict",
      "Tool efficiency source does not match canonical task and activity authority",
    );
  }
  return Object.freeze({
    taskId: row.task_id,
    contractVersion: row.contract_version,
    revision: row.revision,
    tenantScope: row.tenant_scope,
    actorIssuer: row.actor_issuer,
    actorSubjectDigest: row.actor_subject_digest,
    employeeId: row.employee_id,
    employeeVersion: row.employee_version,
    sessionId: row.session_id,
    sourceSystemId: row.source_system_id,
    channelId: row.channel_id,
    taskType: row.task_type,
    submissionScope: row.submission_scope,
    idempotencyKey: row.idempotency_key,
    inputDigest: row.input_digest,
    executionInputRef: Object.freeze({
      kind: row.execution_input_kind,
      refId: row.execution_input_ref_id,
    }),
    workspaceRef: row.workspace_ref,
    priority: row.priority,
    status: row.status,
    waitReasonCode: row.wait_reason_code,
    latestEventSeq: row.last_event_seq,
    eventsPrunedThroughSeq: row.events_pruned_through_seq,
    enqueueSeq: row.enqueue_seq,
    queueOrder: row.queue_order,
    availableAt: row.available_at,
    attemptCount: row.attempt_count,
    recoveryCount: row.recovery_count,
    maxRecoveries: row.max_recoveries,
    executionDeadlineAt: row.execution_deadline_at,
    providerTimeoutPolicy: Object.freeze({
      contractVersion: "provider-timeout-policy.v1",
      policyVersion: row.timeout_policy_version,
      connectMs: row.timeout_connect_ms,
      firstSemanticOutputMs: row.timeout_first_output_ms,
      streamIdleMs: row.timeout_stream_idle_ms,
      requestTotalMs: row.timeout_request_total_ms,
      taskExecutionTotalMs: row.timeout_task_total_ms,
    }),
    createdAt: row.created_at,
    queuedAt: row.queued_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    updatedAt: row.updated_at,
    lastErrorCode: row.last_error_code,
    resultSummary: row.result_summary,
    terminalEvidenceDigest: row.terminal_evidence_digest,
    runtimeEvidence: runtimeEvidenceRow ? rowToRuntimeEvidence(runtimeEvidenceRow, activitySnapshot) : null,
    activitySnapshot,
    activityUpdatedAt: runtimeActivityState?.updatedAt || "",
    provenanceSource: runtimeProvenanceState?.sourceSnapshot || null,
    provenanceRecordedAt: runtimeProvenanceState?.recordedAt || "",
    toolEfficiencySource: runtimeEfficiencyState?.sourceSnapshot || null,
    toolEfficiencyUpdatedAt: runtimeEfficiencyState?.updatedAt || "",
    lease: row.lease_id ? Object.freeze({
      leaseId: row.lease_id,
      workerIdDigest: row.worker_id_digest,
      fencingToken: row.fencing_token,
      claimedAt: row.claimed_at,
      heartbeatAt: row.heartbeat_at,
      expiresAt: row.lease_expires_at,
    }) : null,
    fencingToken: row.fencing_token,
  });
}

function runtimeEfficiencyMatchesTaskActivityPrefix({ activitySnapshot, row, sourceSnapshot }) {
  const terminalActivities = activitySnapshot.activities.filter((activity) =>
    ["blocked", "completed", "failed", "rejected", "target_rejected"].includes(activity.status));
  if (sourceSnapshot.taskId !== row.task_id || sourceSnapshot.calls.length > terminalActivities.length) return false;
  if (sourceSnapshot.calls.some((call, index) =>
    call.activityId !== terminalActivities[index]?.activityId ||
    call.sequence !== terminalActivities[index]?.sequence)) return false;
  const stoppedByPersistedBreaker = sourceSnapshot.breaker.status === "triggered" &&
    row.status === "blocked" && row.last_error_code === "agent_tool_loop_no_progress";
  const externallyInterrupted = ["canceled", "timed_out", "lost"].includes(row.status);
  // Interrupted legacy continuations may have a trailing activity after the stop.
  // Retain that evidence; only the authenticated canonical prefix may stop the task.
  if (TERMINAL_TASK_STATUSES.has(row.status) && !stoppedByPersistedBreaker && !externallyInterrupted &&
    sourceSnapshot.calls.length !== terminalActivities.length) return false;
  if (sourceSnapshot.breaker.status !== "triggered") return true;
  if (!TERMINAL_TASK_STATUSES.has(row.status)) return true;
  return stoppedByPersistedBreaker || externallyInterrupted;
}

function rowToRuntimeEvidence(row, canonicalActivitySnapshot = null) {
  let activityPayload;
  try {
    activityPayload = JSON.parse(row.tool_calls_json);
  } catch {
    throw executionTaskError(
      "runtime_evidence_integrity_invalid",
      "runtime evidence Tool-call projection is not valid JSON",
    );
  }
  const providerDiagnostic = parseProviderDiagnosticJson(row.provider_diagnostic_json);
  let requestMetrics = [];
  if (row.request_metrics_json !== undefined) {
    try {
      requestMetrics = JSON.parse(row.request_metrics_json || "[]");
    } catch {
      throw executionTaskError(
        "runtime_evidence_integrity_invalid",
        "runtime evidence request metrics projection is not valid JSON",
      );
    }
  }
  const safeActivityFormat = Boolean(canonicalActivitySnapshot) ||
    activityPayload?.contractVersion === RUNTIME_SAFE_ACTIVITY_SNAPSHOT_CONTRACT_VERSION;
  const activitySnapshot = canonicalActivitySnapshot || (safeActivityFormat ? activityPayload : null);
  const normalized = normalizeAgentRuntimeEvidence({
    contractVersion: row.contract_version,
    status: row.status,
    realModelRequested: row.real_model_requested === 1,
    provider: row.provider,
    model: row.model,
    reasoningEffort: row.reasoning_effort,
    adapter: row.adapter,
    requestCount: row.request_count,
    toolCallCount: row.tool_call_count,
    ...(safeActivityFormat ? { activitySnapshot } : { toolCalls: activityPayload }),
    usage: {
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      totalTokens: row.total_tokens,
    },
    blockedReason: row.blocked_reason,
    providerDiagnostic,
    ...(row.request_metrics_json !== undefined ? { requestMetrics } : {}),
  }, { expectedTaskId: row.task_id });
  return Object.freeze({ ...normalized, updatedAt: normalizedExecutionTaskNow(row.updated_at) });
}

function providerDiagnosticJson(value) {
  return JSON.stringify(normalizeProviderRuntimeDiagnostic(value, {
    fallbackCategory: "none",
    fallbackReasonCode: "none",
    retryable: false,
  }));
}

function parseProviderDiagnosticJson(value) {
  try {
    return normalizeProviderRuntimeDiagnostic(JSON.parse(value || DEFAULT_PROVIDER_DIAGNOSTIC_JSON), {
      fallbackCategory: "none",
      fallbackReasonCode: "none",
      retryable: false,
    });
  } catch {
    throw executionTaskError(
      "runtime_evidence_integrity_invalid",
      "runtime evidence Provider diagnostic projection is not valid JSON",
    );
  }
}

function rowToTaskEvent(row) {
  const data = row.event_type === "task.state_changed"
    ? {
        status: row.status,
        waitReasonCode: row.wait_reason_code,
        lastErrorCode: row.last_error_code,
        attemptCount: row.attempt_count,
        recoveryCount: row.recovery_count,
        code: row.presentation_code,
      }
    : row.event_type === "task.progress"
      ? { stage: row.progress_stage, status: row.progress_status, code: row.presentation_code }
      : row.event_type === "task.artifact_available"
        ? { artifactId: row.artifact_id }
        : { resultKind: row.result_kind };
  return Object.freeze({
    contractVersion: row.contract_version,
    taskId: row.task_id,
    seq: row.seq,
    taskRevision: row.task_revision,
    eventType: row.event_type,
    occurredAt: row.occurred_at,
    data: Object.freeze(data),
  });
}

function rowToArtifactRef(row) {
  return normalizeArtifactRef({
    artifactId: row.artifact_id,
    contractVersion: row.contract_version,
    taskId: row.task_id,
    employeeId: row.employee_id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    visibilityScope: row.visibility_scope,
  });
}

const TERMINAL_TASK_STATUSES = new Set([
  "blocked",
  "canceled",
  "completed",
  "failed",
  "lost",
  "rejected",
  "timed_out",
]);

export { runtimeActivityRowsToSnapshot, legacyRuntimeSafeActivitySnapshot, emptyRuntimeActivitySnapshot, rowToTask, runtimeEfficiencyMatchesTaskActivityPrefix, rowToRuntimeEvidence, providerDiagnosticJson, parseProviderDiagnosticJson, rowToTaskEvent, rowToArtifactRef, TERMINAL_TASK_STATUSES };
