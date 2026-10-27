import { executionTaskError } from "./runtime-task-contract-v1.mjs";
import { isDeepStrictEqual } from "node:util";
import { assertRuntimeSafeActivitySnapshotProgress } from "./runtime-safe-activity-contract-v1.mjs";

export function assertRuntimeEvidenceProgress(existing, next) {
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

export function assertInitialRuntimeEvidence(evidence) {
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
