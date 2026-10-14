import { createRuntimeSafeProvenanceSchemaV13 } from "./runtime-safe-provenance-sqlite-store.mjs";
import { createRuntimeToolEfficiencySchemaV14 } from "./runtime-tool-efficiency-sqlite-store.mjs";
import { createRuntimeTaskQueueSchemaV15 } from "./current-user-runtime-task-queue-sqlite-store.mjs";
import {
  createOpsIncidentDiagnosisSchemaV17,
  createOpsIncidentDiagnosisSchemaV18,
  createOpsIncidentDiagnosisSchemaV19,
} from "./ops-incident-diagnosis-sqlite-store.mjs";
import {
  PROVIDER_ATTEMPT_SCHEMA_SQL,
  DESKTOP_SANDBOX_DISPATCH_ATTEMPT_SCHEMA_V21_SQL,
  RUNTIME_EVIDENCE_SCHEMA_SQL,
  RUNTIME_EVIDENCE_PROVIDER_DIAGNOSTIC_COLUMN_SQL,
  RUNTIME_EVIDENCE_REQUEST_METRICS_COLUMN_SQL,
  RUNTIME_ACTIVITY_SCHEMA_V12_SQL,
  ARTIFACT_SCHEMA_SQL,
  REUSABLE_ARTIFACT_GRANT_SCHEMA_SQL,
  ARTIFACT_RETENTION_SCHEMA_V11_SQL,
  TASK_EVENT_SCHEMA_V8_SQL,
} from "./sqlite-runtime-task-schema-sql.mjs";
import { rebuildTaskEventSchemaV9 } from "./sqlite-runtime-task-schema-validation.mjs";
function createExecutionTaskSchemaV2(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS execution_tasks (
      enqueue_seq INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL UNIQUE,
      contract_version TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      tenant_scope TEXT NOT NULL,
      actor_issuer TEXT NOT NULL,
      actor_subject_digest TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      employee_version TEXT,
      session_id TEXT,
      source_system_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      task_type TEXT NOT NULL,
      submission_scope TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      input_digest TEXT NOT NULL,
      execution_input_kind TEXT NOT NULL,
      execution_input_ref_id TEXT NOT NULL,
      workspace_ref TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      wait_reason_code TEXT,
      available_at TEXT NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      recovery_count INTEGER NOT NULL DEFAULT 0,
      max_recoveries INTEGER NOT NULL,
      execution_deadline_at TEXT,
      timeout_policy_version TEXT NOT NULL,
      timeout_connect_ms INTEGER NOT NULL CHECK (timeout_connect_ms > 0),
      timeout_first_output_ms INTEGER NOT NULL CHECK (timeout_first_output_ms > 0),
      timeout_stream_idle_ms INTEGER NOT NULL CHECK (timeout_stream_idle_ms > 0),
      timeout_request_total_ms INTEGER NOT NULL CHECK (timeout_request_total_ms > 0),
      timeout_task_total_ms INTEGER NOT NULL CHECK (timeout_task_total_ms > 0),
      created_at TEXT NOT NULL,
      queued_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT,
      updated_at TEXT NOT NULL,
      last_error_code TEXT,
      result_summary TEXT,
      lease_id TEXT,
      worker_id_digest TEXT,
      fencing_token INTEGER NOT NULL DEFAULT 0,
      claimed_at TEXT,
      heartbeat_at TEXT,
      lease_expires_at TEXT,
      last_event_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_event_seq >= 0),
      events_pruned_through_seq INTEGER NOT NULL DEFAULT 0 CHECK (events_pruned_through_seq >= 0),
      UNIQUE(tenant_scope, submission_scope, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS execution_tasks_runnable_idx
      ON execution_tasks(status, available_at, priority DESC, enqueue_seq ASC);
    CREATE INDEX IF NOT EXISTS execution_tasks_employee_idx
      ON execution_tasks(employee_id, status, enqueue_seq ASC);
    CREATE INDEX IF NOT EXISTS execution_tasks_actor_idx
      ON execution_tasks(actor_issuer, actor_subject_digest, status);
    CREATE INDEX IF NOT EXISTS execution_tasks_lease_idx
      ON execution_tasks(status, lease_expires_at);
    CREATE UNIQUE INDEX IF NOT EXISTS execution_tasks_tenant_task_idx
      ON execution_tasks(tenant_scope, task_id);
    ${TASK_EVENT_SCHEMA_V8_SQL}
  `);
}

function createExecutionTaskSchemaV3(database) {
  createExecutionTaskSchemaV2(database);
  createOperationReceiptSchemaV3(database);
}

function createExecutionTaskSchemaV4(database) {
  createExecutionTaskSchemaV3(database);
}

function createExecutionTaskSchemaV5(database) {
  createExecutionTaskSchemaV4(database);
  createScheduleCancellationFenceSchemaV5(database);
}

function createExecutionTaskSchemaV6(database) {
  createExecutionTaskSchemaV5(database);
  database.exec(`
    ALTER TABLE execution_tasks ADD COLUMN terminal_evidence_digest TEXT
      CHECK (
        terminal_evidence_digest IS NULL OR
        (length(terminal_evidence_digest) = 64 AND terminal_evidence_digest NOT GLOB '*[^a-f0-9]*')
      );
  `);
}

function createExecutionTaskSchemaV7(database) {
  createExecutionTaskSchemaV6(database);
  database.exec(PROVIDER_ATTEMPT_SCHEMA_SQL);
}

function createExecutionTaskSchemaV8(database) {
  createExecutionTaskSchemaV7(database);
  database.exec(RUNTIME_EVIDENCE_SCHEMA_SQL);
}

function createExecutionTaskSchemaV9(database) {
  createExecutionTaskSchemaV8(database);
  database.exec(ARTIFACT_SCHEMA_SQL);
  rebuildTaskEventSchemaV9(database);
}

function createExecutionTaskSchemaV10(database) {
  createExecutionTaskSchemaV9(database);
  database.exec(REUSABLE_ARTIFACT_GRANT_SCHEMA_SQL);
}

function createExecutionTaskSchemaV11(database) {
  createExecutionTaskSchemaV10(database);
  database.exec(ARTIFACT_RETENTION_SCHEMA_V11_SQL);
}

function createExecutionTaskSchemaV12(database) {
  createExecutionTaskSchemaV11(database);
  database.exec(RUNTIME_ACTIVITY_SCHEMA_V12_SQL);
}

function createExecutionTaskSchemaV13(database) {
  createExecutionTaskSchemaV12(database);
  createRuntimeSafeProvenanceSchemaV13(database);
}

function createExecutionTaskSchemaV14(database) {
  createExecutionTaskSchemaV13(database);
  createRuntimeToolEfficiencySchemaV14(database);
}

function createExecutionTaskSchemaV15(database) {
  createExecutionTaskSchemaV14(database);
  createRuntimeTaskQueueSchemaV15(database);
}

function createExecutionTaskSchemaV16(database) {
  createExecutionTaskSchemaV15(database);
  addRuntimeEvidenceProviderDiagnosticColumn(database);
}

function createExecutionTaskSchemaV17(database) {
  createExecutionTaskSchemaV16(database);
  createOpsIncidentDiagnosisSchemaV17(database);
}

function createExecutionTaskSchemaV18(database) {
  createExecutionTaskSchemaV17(database);
  createOpsIncidentDiagnosisSchemaV18(database);
}

function createExecutionTaskSchemaV19(database) {
  createExecutionTaskSchemaV18(database);
  createOpsIncidentDiagnosisSchemaV19(database);
}

function createExecutionTaskSchemaV21(database) {
  createExecutionTaskSchemaV19(database);
  database.exec(DESKTOP_SANDBOX_DISPATCH_ATTEMPT_SCHEMA_V21_SQL);
}

function createRuntimeRequestMetricsSchemaV23(database) {
  const column = database.prepare("PRAGMA table_info(execution_task_runtime_evidence)").all()
    .find((item) => item.name === "request_metrics_json");
  if (!column) database.exec(`ALTER TABLE execution_task_runtime_evidence ADD COLUMN ${RUNTIME_EVIDENCE_REQUEST_METRICS_COLUMN_SQL}`);
}

function addRuntimeEvidenceProviderDiagnosticColumn(database) {
  database.exec(`
    ALTER TABLE execution_task_runtime_evidence
      ADD COLUMN ${RUNTIME_EVIDENCE_PROVIDER_DIAGNOSTIC_COLUMN_SQL};
  `);
}

function createScheduleCancellationFenceSchemaV5(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS execution_schedule_cancel_fences (
      tenant_scope TEXT NOT NULL,
      task_id TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      source_system_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      task_type TEXT NOT NULL,
      submission_scope TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      execution_input_kind TEXT NOT NULL,
      execution_input_ref_id TEXT NOT NULL,
      stop_generation INTEGER NOT NULL CHECK (stop_generation > 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (tenant_scope, task_id),
      UNIQUE (tenant_scope, submission_scope, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS execution_schedule_cancel_fences_generation_idx
      ON execution_schedule_cancel_fences (tenant_scope, stop_generation, updated_at);
  `);
}

function createOperationReceiptSchemaV3(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS execution_operation_receipts (
      tenant_scope TEXT NOT NULL,
      task_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      operation_digest TEXT NOT NULL,
      contract_version TEXT NOT NULL CHECK (contract_version = 'operation-receipt.v1'),
      effect_kind TEXT NOT NULL CHECK (effect_kind IN ('external_write', 'workspace_write', 'channel_delivery')),
      adapter_id TEXT NOT NULL,
      action_code TEXT NOT NULL,
      target_scope_digest TEXT NOT NULL,
      authorization_digest TEXT NOT NULL,
      recovery_mode TEXT NOT NULL CHECK (recovery_mode IN ('remote_idempotency', 'status_query', 'none')),
      status TEXT NOT NULL CHECK (status IN ('prepared', 'succeeded', 'definitive_failed', 'unknown')),
      fencing_token INTEGER NOT NULL CHECK (fencing_token > 0),
      ownership_digest TEXT NOT NULL,
      safe_result_code TEXT,
      payload_digest TEXT NOT NULL,
      receipt_ciphertext TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT,
      PRIMARY KEY(tenant_scope, task_id, tool_call_id),
      FOREIGN KEY(tenant_scope, task_id) REFERENCES execution_tasks(tenant_scope, task_id) ON DELETE CASCADE,
      CHECK (
        (status = 'prepared' AND finished_at IS NULL AND safe_result_code IS NULL)
        OR
        (status IN ('succeeded', 'definitive_failed', 'unknown') AND finished_at IS NOT NULL AND safe_result_code IS NOT NULL)
      )
    );
    CREATE INDEX IF NOT EXISTS execution_operation_receipts_status_idx
      ON execution_operation_receipts(tenant_scope, status, updated_at);
  `);
}


export { createExecutionTaskSchemaV2, createExecutionTaskSchemaV3, createExecutionTaskSchemaV4, createExecutionTaskSchemaV5, createExecutionTaskSchemaV6, createExecutionTaskSchemaV7, createExecutionTaskSchemaV8, createExecutionTaskSchemaV9, createExecutionTaskSchemaV10, createExecutionTaskSchemaV11, createExecutionTaskSchemaV12, createExecutionTaskSchemaV13, createExecutionTaskSchemaV14, createExecutionTaskSchemaV15, createExecutionTaskSchemaV16, createExecutionTaskSchemaV17, createExecutionTaskSchemaV18, createExecutionTaskSchemaV19, createExecutionTaskSchemaV21, createRuntimeRequestMetricsSchemaV23, addRuntimeEvidenceProviderDiagnosticColumn, createScheduleCancellationFenceSchemaV5, createOperationReceiptSchemaV3 };
