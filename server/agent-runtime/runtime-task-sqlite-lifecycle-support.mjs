import { boundedPositiveInteger } from "./runtime-task-sqlite-common-support.mjs";
import { executionTaskError, requiredExecutionTaskToken } from "./runtime-task-contract-v1.mjs";

export const DEFAULT_LEASE_DURATION_MS = 30_000;

export function employeeLeaseLimit(limits, employeeId) {
  if (!limits.resolveEmployee) return limits.employee;
  try {
    return boundedPositiveInteger(limits.resolveEmployee(employeeId), "maxEmployeeLeases", 1, Number.MAX_SAFE_INTEGER);
  } catch {
    return limits.employee;
  }
}

export function isSameImmutableSubmission(task, submission) {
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

export function normalizeScheduleCancellationIdentity(value) {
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

export function assertTaskMatchesScheduleCancellationIdentity(task, identity) {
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

export function assertScheduleCancellationFenceMatchesIdentity(fence, identity) {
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

export function assertSubmissionMatchesScheduleCancellationFence(submission, fence) {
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

export function countBy(rows, keyFor) {
  const counts = new Map();
  for (const row of rows) {
    const key = keyFor(row);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

export function actorKey(row) {
  return `${row.tenant_scope}\0${row.actor_issuer}\0${row.actor_subject_digest}`;
}

export function employeeKey(row) {
  return `${row.tenant_scope}\0${row.employee_id}`;
}

export function normalizeImportSummary(value) {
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

export function runtimeTaskListOrder(value) {
  if (value === "queue") return "enqueue_seq ASC";
  if (value === "recent") return "updated_at DESC, enqueue_seq DESC";
  throw executionTaskError("execution_task_list_order_invalid", "order must be queue or recent");
}
