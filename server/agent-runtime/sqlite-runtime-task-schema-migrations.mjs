import {
  ensurePersonalAutomationSchema,
  validatePersonalAutomationSchema,
} from "./personal-automation-repository.mjs";
import { executionTaskError } from "./runtime-task-contract-v1.mjs";
import { normalizeTaskEventAppend, TASK_EVENT_CONTRACT_VERSION } from "./task-event-contract-v1.mjs";
import {
  createRuntimeSafeProvenanceSchemaV13,
  validateRuntimeSafeProvenanceSchemaV13,
} from "./runtime-safe-provenance-sqlite-store.mjs";
import {
  createRuntimeToolEfficiencySchemaV14,
  validateRuntimeToolEfficiencySchemaV14,
} from "./runtime-tool-efficiency-sqlite-store.mjs";
import {
  createRuntimeTaskQueueSchemaV15,
  validateRuntimeTaskQueueSchemaV15,
} from "./current-user-runtime-task-queue-sqlite-store.mjs";
import {
  createOpsIncidentDiagnosisSchemaV17,
  createOpsIncidentDiagnosisSchemaV18,
  createOpsIncidentDiagnosisSchemaV19,
  validateOpsIncidentDiagnosisSchemaV17,
  validateOpsIncidentDiagnosisSchemaV18,
  validateOpsIncidentDiagnosisSchemaV19,
} from "./ops-incident-diagnosis-sqlite-store.mjs";
import {
  createGroupSchemaV22,
  validateGroupSchemaV22,
  createGroupHistorySchemaV25,
  validateGroupHistorySchemaV25,
} from "./group-repository-v1.mjs";
import {
  PROVIDER_ATTEMPT_SCHEMA_SQL,
  DESKTOP_SANDBOX_DISPATCH_ATTEMPT_SCHEMA_V21_SQL,
  RUNTIME_EVIDENCE_SCHEMA_SQL,
  RUNTIME_ACTIVITY_SCHEMA_V12_SQL,
  ARTIFACT_SCHEMA_SQL,
  REUSABLE_ARTIFACT_GRANT_SCHEMA_SQL,
  ARTIFACT_RETENTION_SCHEMA_V11_SQL,
} from "./sqlite-runtime-task-schema-sql.mjs";
import {
  createExecutionTaskSchemaV2,
  createRuntimeRequestMetricsSchemaV23,
  addRuntimeEvidenceProviderDiagnosticColumn,
  createScheduleCancellationFenceSchemaV5,
  createOperationReceiptSchemaV3,
} from "./sqlite-runtime-task-schema-definitions.mjs";
import {
  validateDesktopSandboxDispatchAttemptSchemaV21,
  validateTaskEventSchemaV8MigrationSource,
  rebuildTaskEventSchemaV9,
  validateExecutionTaskSchemaV6,
  validateExecutionTaskSchemaV7,
  validateExecutionTaskSchemaV8,
  validateExecutionTaskSchemaV9,
  validateExecutionTaskSchemaV10,
  validateExecutionTaskSchemaV11,
  validateExecutionTaskSchemaV12,
  validateExecutionTaskSchemaV16,
  validateRuntimeRequestMetricsSchemaV23,
} from "./sqlite-runtime-task-schema-validation.mjs";
import { legacyRuntimeSafeActivitySnapshot, rowToRuntimeEvidence } from "./sqlite-runtime-task-row-codecs.mjs";
import { taskEventKeyDigest, rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";
function migrateExecutionTaskSchemaV1ToV2(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec(`
      ALTER TABLE execution_tasks
        ADD COLUMN last_event_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_event_seq >= 0);
      ALTER TABLE execution_tasks
        ADD COLUMN events_pruned_through_seq INTEGER NOT NULL DEFAULT 0 CHECK (events_pruned_through_seq >= 0);
    `);
    createExecutionTaskSchemaV2(database);
    const insertBackfill = database.prepare(`
      INSERT INTO execution_task_events (
        tenant_scope, task_id, seq, event_key, ownership_digest, contract_version, event_type, occurred_at,
        task_revision, status, wait_reason_code, last_error_code,
        attempt_count, recovery_count, presentation_code
      ) VALUES (?, ?, 1, ?, NULL, ?, 'task.state_changed', ?, ?, ?, ?, ?, ?, ?, 'c002_backfill')
    `);
    const markBackfilled = database.prepare(`
      UPDATE execution_tasks SET last_event_seq = 1
      WHERE tenant_scope = ? AND task_id = ? AND last_event_seq = 0
    `);
    const legacyTasks = database.prepare("SELECT * FROM execution_tasks ORDER BY enqueue_seq ASC").all();
    for (const row of legacyTasks) {
      const event = normalizeTaskEventAppend({
        tenantScope: row.tenant_scope,
        taskId: row.task_id,
        eventType: "task.state_changed",
        occurredAt: row.updated_at,
        data: {
          status: row.status,
          waitReasonCode: row.wait_reason_code,
          lastErrorCode: row.last_error_code,
          attemptCount: row.attempt_count,
          recoveryCount: row.recovery_count,
          code: "c002_backfill",
        },
      });
      insertBackfill.run(
        event.tenantScope,
        event.taskId,
        taskEventKeyDigest(["state", row.revision, "c002_backfill"]),
        TASK_EVENT_CONTRACT_VERSION,
        event.occurredAt,
        row.revision,
        event.data.status,
        event.data.waitReasonCode,
        event.data.lastErrorCode,
        event.data.attemptCount,
        event.data.recoveryCount,
      );
      if (markBackfilled.run(event.tenantScope, event.taskId).changes !== 1) {
        throw executionTaskError("task_event_backfill_conflict", "task event backfill lost its atomic transition");
      }
    }
    database.prepare(`
      UPDATE execution_task_schema SET version = ? WHERE singleton = 1 AND version = 1
    `).run(2);
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV2ToV3(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    createOperationReceiptSchemaV3(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 3 WHERE singleton = 1 AND version = 2
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError("execution_task_schema_migration_conflict", "execution task schema v2 to v3 migration lost its version transition");
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV3ToV4(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const existingColumns = new Set(database.prepare("PRAGMA table_info(execution_tasks)").all().map((column) => column.name));
    for (const [column, type] of [
      ["execution_deadline_at", "TEXT"],
      ["timeout_policy_version", "TEXT"],
      ["timeout_connect_ms", "INTEGER"],
      ["timeout_first_output_ms", "INTEGER"],
      ["timeout_stream_idle_ms", "INTEGER"],
      ["timeout_request_total_ms", "INTEGER"],
      ["timeout_task_total_ms", "INTEGER"],
    ]) {
      if (!existingColumns.has(column)) database.exec(`ALTER TABLE execution_tasks ADD COLUMN ${column} ${type}`);
    }
    const update = database.prepare(`
      UPDATE execution_tasks
      SET execution_deadline_at = ?, timeout_policy_version = ?,
          timeout_connect_ms = ?, timeout_first_output_ms = ?, timeout_stream_idle_ms = ?,
          timeout_request_total_ms = ?, timeout_task_total_ms = ?
      WHERE tenant_scope = ? AND task_id = ?
        AND timeout_policy_version IS NULL
    `);
    const rows = database.prepare(`
      SELECT tenant_scope, task_id, status, started_at
      FROM execution_tasks
      WHERE timeout_policy_version IS NULL
    `).all();
    for (const row of rows) {
      const startedAtMs = row.started_at ? Date.parse(row.started_at) : NaN;
      const executionDeadlineAt = ["queued", "running", "waiting"].includes(row.status) && Number.isFinite(startedAtMs)
        ? new Date(startedAtMs + 30 * 60 * 1000).toISOString()
        : null;
      const result = update.run(
        executionDeadlineAt,
        "provider-timeout-c005-backfill-v1",
        15_000,
        60_000,
        60_000,
        5 * 60_000,
        30 * 60_000,
        row.tenant_scope,
        row.task_id,
      );
      if (result.changes !== 1) {
        throw executionTaskError("execution_task_schema_migration_conflict", "execution task deadline backfill lost its row transition");
      }
    }
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 4 WHERE singleton = 1 AND version = 3
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError("execution_task_schema_migration_conflict", "execution task schema v3 to v4 migration lost its version transition");
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV4ToV5(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    createScheduleCancellationFenceSchemaV5(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 5 WHERE singleton = 1 AND version = 4
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v4 to v5 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV5ToV6(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec(`
      ALTER TABLE execution_tasks ADD COLUMN terminal_evidence_digest TEXT
        CHECK (
          terminal_evidence_digest IS NULL OR
          (length(terminal_evidence_digest) = 64 AND terminal_evidence_digest NOT GLOB '*[^a-f0-9]*')
        );
    `);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 6 WHERE singleton = 1 AND version = 5
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v5 to v6 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV6ToV7(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const preexisting = database.prepare(`
      SELECT type FROM sqlite_master WHERE name IN (
        'execution_provider_attempt_receipts',
        'execution_provider_attempt_receipts_status_idx'
      )
    `).all();
    if (preexisting.length !== 0) {
      throw executionTaskError(
        "execution_task_schema_unsupported",
        "unsafe preexisting execution task SQLite v7 Provider attempt schema",
      );
    }
    database.exec(PROVIDER_ATTEMPT_SCHEMA_SQL);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 7 WHERE singleton = 1 AND version = 6
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v6 to v7 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV7ToV8(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const preexisting = database.prepare(`
      SELECT type FROM sqlite_master WHERE name = 'execution_task_runtime_evidence'
    `).all();
    if (preexisting.length !== 0) {
      throw executionTaskError(
        "execution_task_schema_unsupported",
        "unsafe preexisting execution task SQLite v8 runtime evidence schema",
      );
    }
    database.exec(RUNTIME_EVIDENCE_SCHEMA_SQL);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 8 WHERE singleton = 1 AND version = 7
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v7 to v8 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV8ToV9(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    validateExecutionTaskSchemaV6(database);
    validateExecutionTaskSchemaV7(database);
    validateExecutionTaskSchemaV8(database);
    validateTaskEventSchemaV8MigrationSource(database);
    const preexisting = database.prepare(`
      SELECT type, name FROM sqlite_master WHERE name IN (
        'execution_artifact_objects', 'execution_task_artifacts', 'execution_task_events_v9'
      )
    `).all();
    if (preexisting.length !== 0) {
      throw executionTaskError(
        "execution_task_schema_unsupported",
        "unsafe preexisting execution task SQLite v9 artifact schema",
      );
    }
    database.exec(ARTIFACT_SCHEMA_SQL);
    rebuildTaskEventSchemaV9(database);
    validateExecutionTaskSchemaV9(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 9 WHERE singleton = 1 AND version = 8
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v8 to v9 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV9ToV10(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    validateExecutionTaskSchemaV9(database);
    const preexisting = database.prepare(`
      SELECT type, name FROM sqlite_master WHERE name IN (
        'execution_reusable_artifact_grants', 'execution_reusable_artifact_grants_actor_idx'
      )
    `).all();
    if (preexisting.length !== 0) {
      throw executionTaskError(
        "execution_task_schema_unsupported",
        "unsafe preexisting execution task SQLite v10 reusable Artifact grant schema",
      );
    }
    database.exec(REUSABLE_ARTIFACT_GRANT_SCHEMA_SQL);
    validateExecutionTaskSchemaV10(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 10 WHERE singleton = 1 AND version = 9
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v9 to v10 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV10ToV11(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    validateExecutionTaskSchemaV9(database);
    validateExecutionTaskSchemaV10(database);
    const preexisting = database.prepare(`
      SELECT type, name FROM sqlite_master WHERE name IN (
        'execution_artifact_ref_retirements',
        'execution_artifact_ref_retirements_time_idx',
        'execution_artifact_object_lifecycle',
        'execution_artifact_object_lifecycle_state_idx',
        'execution_task_artifacts_object_expiry_v11_idx',
        'execution_reusable_artifact_grants_expiry_v11_idx',
        'execution_reusable_artifact_grants_source_expiry_v11_idx'
      )
    `).all();
    if (preexisting.length !== 0) {
      throw executionTaskError(
        "execution_task_schema_unsupported",
        "unsafe preexisting execution task SQLite v11 Artifact retention schema",
      );
    }
    database.exec(ARTIFACT_RETENTION_SCHEMA_V11_SQL);
    database.prepare(`
      INSERT INTO execution_artifact_object_lifecycle (
        tenant_scope, object_sha256, contract_version, state, generation, attempt_count,
        last_result_code, cleanup_requested_at, updated_at, deleted_at
      )
      SELECT tenant_scope, sha256, 'artifact-object-lifecycle.v1', 'present', 0, 0,
        NULL, NULL, created_at, NULL
      FROM execution_artifact_objects
    `).run();
    validateExecutionTaskSchemaV11(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 11 WHERE singleton = 1 AND version = 10
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v10 to v11 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV11ToV12(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    validateExecutionTaskSchemaV8(database);
    validateExecutionTaskSchemaV11(database);
    const preexisting = database.prepare(`
      SELECT type, name FROM sqlite_master WHERE name IN (
        'execution_task_runtime_activities',
        'execution_task_runtime_activities_order_idx'
      )
    `).all();
    if (preexisting.length !== 0) {
      throw executionTaskError(
        "execution_task_schema_unsupported",
        "unsafe preexisting execution task SQLite v12 runtime activity schema",
      );
    }
    database.exec(RUNTIME_ACTIVITY_SCHEMA_V12_SQL);
    const insertActivity = database.prepare(`
      INSERT INTO execution_task_runtime_activities (
        tenant_scope, task_id, activity_id, sequence, contract_version, kind,
        subject_id, display_name, action_code, operation_code, status, updated_at
      ) VALUES (?, ?, ?, ?, 'runtime-safe-activity.v1', ?, ?, ?, ?, ?, ?, ?)
    `);
    const rows = database.prepare(`
      SELECT * FROM execution_task_runtime_evidence
      ORDER BY tenant_scope, task_id
    `).all();
    for (const row of rows) {
      const evidence = rowToRuntimeEvidence(row);
      const snapshot = evidence.activitySnapshot || legacyRuntimeSafeActivitySnapshot({
        taskId: row.task_id,
        toolCalls: evidence.toolCalls,
      });
      for (const activity of snapshot.activities) {
        insertActivity.run(
          row.tenant_scope,
          row.task_id,
          activity.activityId,
          activity.sequence,
          activity.kind,
          activity.subjectId,
          activity.displayName,
          activity.actionCode,
          activity.operationCode || null,
          activity.status,
          row.updated_at,
        );
      }
    }
    database.prepare("UPDATE execution_task_runtime_evidence SET tool_calls_json = '[]'").run();
    validateExecutionTaskSchemaV12(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 12 WHERE singleton = 1 AND version = 11
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v11 to v12 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV12ToV13(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    validateExecutionTaskSchemaV12(database);
    const preexisting = database.prepare(`
      SELECT type, name FROM sqlite_master
      WHERE name = 'execution_task_runtime_provenance'
    `).all();
    if (preexisting.length !== 0) {
      throw executionTaskError(
        "execution_task_schema_unsupported",
        "unsafe preexisting execution task SQLite v13 Runtime provenance schema",
      );
    }
    createRuntimeSafeProvenanceSchemaV13(database);
    validateRuntimeSafeProvenanceSchemaV13(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 13 WHERE singleton = 1 AND version = 12
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v12 to v13 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV13ToV14(database, { efficiencyFingerprintKey = null } = {}) {
  database.exec("BEGIN IMMEDIATE");
  try {
    validateExecutionTaskSchemaV12(database);
    validateRuntimeSafeProvenanceSchemaV13(database);
    const preexisting = database.prepare(`
      SELECT type, name FROM sqlite_master
      WHERE name = 'execution_task_runtime_tool_efficiency'
    `).all();
    if (preexisting.length !== 0) {
      throw executionTaskError(
        "execution_task_schema_unsupported",
        "unsafe preexisting execution task SQLite v14 Tool efficiency schema",
      );
    }
    createRuntimeToolEfficiencySchemaV14(database);
    validateRuntimeToolEfficiencySchemaV14(database, { fingerprintKey: efficiencyFingerprintKey });
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 14 WHERE singleton = 1 AND version = 13
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v13 to v14 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV14ToV15(database, { efficiencyFingerprintKey = null } = {}) {
  database.exec("BEGIN IMMEDIATE");
  try {
    validateExecutionTaskSchemaV12(database);
    validateRuntimeSafeProvenanceSchemaV13(database);
    validateRuntimeToolEfficiencySchemaV14(database, { fingerprintKey: efficiencyFingerprintKey });
    const columns = database.prepare("PRAGMA table_info(execution_tasks)").all();
    const preexistingIndex = database.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'execution_tasks_queue_order_idx'
    `).get();
    if (columns.some((column) => column.name === "queue_order") || preexistingIndex) {
      throw executionTaskError(
        "execution_task_schema_unsupported",
        "unsafe preexisting execution task SQLite v15 queue authority",
      );
    }
    createRuntimeTaskQueueSchemaV15(database);
    validateRuntimeTaskQueueSchemaV15(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 15 WHERE singleton = 1 AND version = 14
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v14 to v15 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV15ToV16(database, { efficiencyFingerprintKey = null } = {}) {
  database.exec("BEGIN IMMEDIATE");
  try {
    validateExecutionTaskSchemaV12(database);
    validateRuntimeSafeProvenanceSchemaV13(database);
    validateRuntimeToolEfficiencySchemaV14(database, { fingerprintKey: efficiencyFingerprintKey });
    validateRuntimeTaskQueueSchemaV15(database);
    const columns = database.prepare("PRAGMA table_info(execution_task_runtime_evidence)").all();
    if (columns.some((column) => column.name === "provider_diagnostic_json")) {
      throw executionTaskError(
        "execution_task_schema_unsupported",
        "unsafe preexisting execution task SQLite v16 Provider diagnostic schema",
      );
    }
    addRuntimeEvidenceProviderDiagnosticColumn(database);
    validateExecutionTaskSchemaV16(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 16 WHERE singleton = 1 AND version = 15
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v15 to v16 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV16ToV17(database, { efficiencyFingerprintKey = null } = {}) {
  database.exec("BEGIN IMMEDIATE");
  try {
    validateExecutionTaskSchemaV16(database);
    createOpsIncidentDiagnosisSchemaV17(database);
    validateOpsIncidentDiagnosisSchemaV17(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 17 WHERE singleton = 1 AND version = 16
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v16 to v17 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV17ToV18(database, { efficiencyFingerprintKey = null } = {}) {
  database.exec("BEGIN IMMEDIATE");
  try {
    validateOpsIncidentDiagnosisSchemaV17(database);
    createOpsIncidentDiagnosisSchemaV18(database);
    validateOpsIncidentDiagnosisSchemaV18(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 18 WHERE singleton = 1 AND version = 17
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v17 to v18 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV18ToV19(database, { efficiencyFingerprintKey = null } = {}) {
  database.exec("BEGIN IMMEDIATE");
  try {
    validateOpsIncidentDiagnosisSchemaV18(database);
    createOpsIncidentDiagnosisSchemaV19(database);
    validateOpsIncidentDiagnosisSchemaV19(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 19 WHERE singleton = 1 AND version = 18
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v18 to v19 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV19ToV20(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    validateOpsIncidentDiagnosisSchemaV19(database);
    database.exec(DESKTOP_SANDBOX_DISPATCH_ATTEMPT_SCHEMA_V21_SQL);
    validateDesktopSandboxDispatchAttemptSchemaV21(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 20 WHERE singleton = 1 AND version = 19
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v19 to v20 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV20ToV21(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const count = Number(database.prepare(`
      SELECT COUNT(*) AS count FROM execution_desktop_sandbox_dispatch_attempts
    `).get()?.count || 0);
    if (count !== 0) {
      throw executionTaskError(
        "desktop_sandbox_dispatch_attempt_migration_blocked",
        "v20 Desktop Sandbox dispatch attempts require explicit reconciliation before migration",
      );
    }
    database.exec("DROP TABLE execution_desktop_sandbox_dispatch_attempts");
    database.exec(DESKTOP_SANDBOX_DISPATCH_ATTEMPT_SCHEMA_V21_SQL);
    validateDesktopSandboxDispatchAttemptSchemaV21(database);
    const updated = database.prepare(`
      UPDATE execution_task_schema SET version = 21 WHERE singleton = 1 AND version = 20
    `).run();
    if (updated.changes !== 1) {
      throw executionTaskError(
        "execution_task_schema_migration_conflict",
        "execution task schema v20 to v21 migration lost its version transition",
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV22ToV23(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    createRuntimeRequestMetricsSchemaV23(database);
    validateRuntimeRequestMetricsSchemaV23(database);
    const result = database.prepare("UPDATE execution_task_schema SET version=23 WHERE singleton=1 AND version=22").run();
    if (result.changes !== 1) throw executionTaskError("execution_task_schema_migration_conflict", "runtime request metrics migration conflict");
    database.exec("COMMIT");
  } catch (error) { rollbackIfActive(database); database.close(); throw error; }
}
function migrateExecutionTaskSchemaV21ToV22(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    createGroupSchemaV22(database);
    validateGroupSchemaV22(database);
    const result = database.prepare("UPDATE execution_task_schema SET version=22 WHERE singleton=1 AND version=21").run();
    if (result.changes !== 1) throw executionTaskError("execution_task_schema_migration_conflict", "Group metadata migration conflict");
    database.exec("COMMIT");
  } catch (error) {
    rollbackIfActive(database);
    database.close();
    throw error;
  }
}

function migrateExecutionTaskSchemaV23ToV24(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    ensurePersonalAutomationSchema(database);
    validatePersonalAutomationSchema(database);
    const result = database.prepare("UPDATE execution_task_schema SET version=24 WHERE singleton=1 AND version=23").run();
    if (result.changes !== 1) throw executionTaskError("execution_task_schema_migration_conflict", "personal automation migration conflict");
    database.exec("COMMIT");
  } catch (error) { rollbackIfActive(database); database.close(); throw error; }
}

function migrateExecutionTaskSchemaV24ToV25(database) {
  database.exec("BEGIN IMMEDIATE");
  try {
    createGroupHistorySchemaV25(database);
    validateGroupHistorySchemaV25(database);
    const result = database.prepare("UPDATE execution_task_schema SET version=25 WHERE singleton=1 AND version=24").run();
    if (result.changes !== 1) throw executionTaskError("execution_task_schema_migration_conflict", "group history migration conflict");
    database.exec("COMMIT");
  } catch (error) { rollbackIfActive(database); database.close(); throw error; }
}

export { migrateExecutionTaskSchemaV1ToV2, migrateExecutionTaskSchemaV2ToV3, migrateExecutionTaskSchemaV3ToV4, migrateExecutionTaskSchemaV4ToV5, migrateExecutionTaskSchemaV5ToV6, migrateExecutionTaskSchemaV6ToV7, migrateExecutionTaskSchemaV7ToV8, migrateExecutionTaskSchemaV8ToV9, migrateExecutionTaskSchemaV9ToV10, migrateExecutionTaskSchemaV10ToV11, migrateExecutionTaskSchemaV11ToV12, migrateExecutionTaskSchemaV12ToV13, migrateExecutionTaskSchemaV13ToV14, migrateExecutionTaskSchemaV14ToV15, migrateExecutionTaskSchemaV15ToV16, migrateExecutionTaskSchemaV16ToV17, migrateExecutionTaskSchemaV17ToV18, migrateExecutionTaskSchemaV18ToV19, migrateExecutionTaskSchemaV19ToV20, migrateExecutionTaskSchemaV20ToV21, migrateExecutionTaskSchemaV22ToV23, migrateExecutionTaskSchemaV21ToV22, migrateExecutionTaskSchemaV23ToV24, migrateExecutionTaskSchemaV24ToV25 };
