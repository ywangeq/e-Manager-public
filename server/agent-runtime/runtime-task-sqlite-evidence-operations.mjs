import { normalizeLeaseIdentity, ownsLiveLease } from "./runtime-task-sqlite-common-support.mjs";
import { normalizeAgentRuntimeEvidence } from "./runtime-task-evidence-contract-v1.mjs";
import { executionTaskError, normalizedExecutionTaskNow } from "./runtime-task-contract-v1.mjs";
import { emptyRuntimeActivitySnapshot, rowToRuntimeEvidence, providerDiagnosticJson, runtimeActivityRowsToSnapshot } from "./sqlite-runtime-task-row-codecs.mjs";
import { assertRuntimeEvidenceProgress, assertInitialRuntimeEvidence } from "./runtime-task-sqlite-evidence-support.mjs";
import { assertRuntimeSafeActivitySnapshotProgress, normalizeRuntimeSafeActivitySnapshot, RUNTIME_SAFE_ACTIVITY_SNAPSHOT_CONTRACT_VERSION } from "./runtime-safe-activity-contract-v1.mjs";
import { rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";
import { writeRuntimeSafeProvenanceSource } from "./runtime-safe-provenance-sqlite-store.mjs";
import { writeRuntimeToolEfficiencyMutation } from "./runtime-tool-efficiency-sqlite-store.mjs";
import { isDeepStrictEqual } from "node:util";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteEvidence({ database, readByTaskId, efficiencyFingerprintKey }) {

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

  return { recordRuntimeEvidenceWithLease, recordRuntimeActivityWithLease, recordRuntimeProvenanceWithLease, recordRuntimeEfficiencyWithLease, writeRuntimeActivitySnapshot, readRuntimeEvidenceRow, readRuntimeEvidenceForTaskIds, readRuntimeActivityState, readRuntimeActivitiesForTaskIds };
}
