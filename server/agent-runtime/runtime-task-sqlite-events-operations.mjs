import { requiredExecutionTaskToken, executionTaskError, normalizedExecutionTaskNow, requiredExecutionTaskDigest } from "./runtime-task-contract-v1.mjs";
import { normalizeTaskEventAfterSeq, normalizeTaskEventAppend, TASK_EVENT_CONTRACT_VERSION } from "./task-event-contract-v1.mjs";
import { boundedPositiveInteger, normalizeLeaseIdentity, taskEventOwnershipDigest } from "./runtime-task-sqlite-common-support.mjs";
import { TERMINAL_TASK_STATUSES, rowToTaskEvent } from "./sqlite-runtime-task-row-codecs.mjs";
import { taskEventKeyDigest, rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createRuntimeTaskSqliteEvents({ readByTaskId, database }) {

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

  return { listEvents, hasResultAvailable, appendProgressWithLease, appendResultAvailableWithLease, appendEventWithLease, appendStateEventInTransaction, appendTaskEventInTransaction };
}
