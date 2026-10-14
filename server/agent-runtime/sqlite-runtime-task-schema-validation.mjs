import { isDeepStrictEqual } from "node:util";
import { executionTaskError } from "./runtime-task-contract-v1.mjs";
import { DEFAULT_PROVIDER_DIAGNOSTIC } from "./provider-errors.mjs";
import {
  PROVIDER_ATTEMPT_SCHEMA_SQL,
  RUNTIME_EVIDENCE_SCHEMA_SQL,
  RUNTIME_ACTIVITY_SCHEMA_V12_SQL,
  ARTIFACT_SCHEMA_SQL,
  REUSABLE_ARTIFACT_GRANT_SCHEMA_SQL,
  ARTIFACT_RETENTION_SCHEMA_V11_SQL,
  TASK_EVENT_SCHEMA_V8_SQL,
  TASK_EVENT_SCHEMA_V9_SQL,
} from "./sqlite-runtime-task-schema-sql.mjs";
import {
  runtimeActivityRowsToSnapshot,
  providerDiagnosticJson,
  parseProviderDiagnosticJson,
} from "./sqlite-runtime-task-row-codecs.mjs";
function validateDesktopSandboxDispatchAttemptSchemaV21(database) {
  const expectedColumns = new Set([
    "tenant_scope", "task_id", "attempt_id", "contract_version", "device_session_digest", "profile_digest",
    "operation_digest", "task_input_digest", "workspace_input_digest", "attempt_lease_fence_digest",
    "attempt_lease_fencing_token", "status", "transition_lease_fence_digest", "transition_lease_fencing_token",
    "state_evidence_digest", "created_at", "updated_at", "expires_at",
  ]);
  const columns = database.prepare("PRAGMA table_info(execution_desktop_sandbox_dispatch_attempts)").all();
  const foreignKeys = database.prepare("PRAGMA foreign_key_list(execution_desktop_sandbox_dispatch_attempts)").all();
  const indexCount = database.prepare(`
    SELECT COUNT(*) AS count FROM sqlite_master
    WHERE type = 'index' AND name IN (
      'execution_desktop_sandbox_dispatch_attempts_task_idx',
      'execution_desktop_sandbox_dispatch_attempts_device_idx'
    )
  `).get()?.count;
  if (columns.length !== expectedColumns.size || !columns.every((column) => expectedColumns.has(column.name)) ||
    foreignKeys.length !== 2 || !foreignKeys.every((foreignKey) =>
      foreignKey.table === "execution_tasks" && foreignKey.on_delete === "CASCADE") || indexCount !== 2) {
    throw executionTaskError(
      "execution_task_schema_unsupported",
      "execution task SQLite schema v21 Desktop Sandbox dispatch authority is invalid",
    );
  }
}

function validateTaskEventSchemaV8MigrationSource(database) {
  const statements = TASK_EVENT_SCHEMA_V8_SQL.split(";").map((value) => value.trim()).filter(Boolean);
  const canonicalTableSql = statements[0].replace(
    "CREATE TABLE IF NOT EXISTS execution_task_events",
    "CREATE TABLE execution_task_events",
  );
  const renamedTableSql = statements[0].replace(
    "CREATE TABLE IF NOT EXISTS execution_task_events",
    'CREATE TABLE "execution_task_events"',
  );
  const canonicalIndexSql = statements[1].replace("CREATE INDEX IF NOT EXISTS", "CREATE INDEX");
  const columns = database.prepare("PRAGMA table_info(execution_task_events)").all();
  const expectedColumns = [
    "tenant_scope", "task_id", "seq", "event_key", "ownership_digest", "contract_version",
    "event_type", "occurred_at", "task_revision", "status", "wait_reason_code", "last_error_code",
    "attempt_count", "recovery_count", "progress_stage", "progress_status", "presentation_code", "result_kind",
  ];
  const tableSql = normalizeSchemaSql(database.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'execution_task_events'
  `).get()?.sql);
  const indexSql = normalizeSchemaSql(database.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'execution_task_events_lookup_idx'
  `).get()?.sql);
  const foreignKeys = database.prepare("PRAGMA foreign_key_list(execution_task_events)").all();
  const attachedObjects = database.prepare(`
    SELECT type, name FROM sqlite_master
    WHERE tbl_name = 'execution_task_events'
    ORDER BY type, name
  `).all();
  const referencingViews = database.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'view' AND lower(COALESCE(sql, '')) LIKE '%execution_task_events%'
  `).all();
  const expectedObjects = [
    "execution_task_events",
    "execution_task_events_lookup_idx",
    "sqlite_autoindex_execution_task_events_1",
    "sqlite_autoindex_execution_task_events_2",
  ].sort();
  const valid = columns.length === expectedColumns.length &&
    columns.every((column, index) => column.name === expectedColumns[index]) &&
    columns[0]?.pk === 1 && columns[1]?.pk === 2 && columns[2]?.pk === 3 &&
    (tableSql === normalizeSchemaSql(canonicalTableSql) || tableSql === normalizeSchemaSql(renamedTableSql)) &&
    indexSql === normalizeSchemaSql(canonicalIndexSql) &&
    foreignKeys.length === 2 && foreignKeys.every((item) =>
      item.table === "execution_tasks" && item.on_delete === "CASCADE") &&
    isDeepStrictEqual(attachedObjects.map((item) => item.name).sort(), expectedObjects) &&
    referencingViews.length === 0;
  if (!valid) {
    throw executionTaskError(
      "execution_task_schema_unsupported",
      "execution task SQLite schema v8 task event authority is invalid",
    );
  }
}

function rebuildTaskEventSchemaV9(database) {
  database.exec(TASK_EVENT_SCHEMA_V9_SQL);
  database.exec(`
    INSERT INTO execution_task_events_v9 (
      tenant_scope, task_id, seq, event_key, ownership_digest, contract_version, event_type, occurred_at,
      task_revision, status, wait_reason_code, last_error_code, attempt_count, recovery_count,
      progress_stage, progress_status, presentation_code, result_kind, artifact_id
    )
    SELECT tenant_scope, task_id, seq, event_key, ownership_digest, contract_version, event_type, occurred_at,
      task_revision, status, wait_reason_code, last_error_code, attempt_count, recovery_count,
      progress_stage, progress_status, presentation_code, result_kind, NULL
    FROM execution_task_events;
    DROP TABLE execution_task_events;
    ALTER TABLE execution_task_events_v9 RENAME TO execution_task_events;
    CREATE INDEX execution_task_events_lookup_idx
      ON execution_task_events(tenant_scope, task_id, seq);
  `);
}

function validateExecutionTaskSchemaV6(database) {
  const column = database.prepare("PRAGMA table_info(execution_tasks)").all()
    .find((item) => item.name === "terminal_evidence_digest");
  const tableSql = String(database.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'execution_tasks'
  `).get()?.sql || "").replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").toLowerCase();
  const terminalEvidenceCheck = `terminal_evidence_digest text check (` +
    `terminal_evidence_digest is null or ` +
    `(length(terminal_evidence_digest) = 64 and terminal_evidence_digest not glob '*[^a-f0-9]*'))`;
  if (!column || String(column.type).toUpperCase() !== "TEXT" || column.notnull !== 0 ||
    column.dflt_value !== null || !tableSql.includes(terminalEvidenceCheck)) {
    throw executionTaskError(
      "execution_task_schema_unsupported",
      "execution task SQLite schema v6 terminal evidence column is invalid",
    );
  }
}

function validateExecutionTaskSchemaV7(database) {
  const columns = database.prepare("PRAGMA table_info(execution_provider_attempt_receipts)").all();
  const expectedColumns = [
    "tenant_scope", "task_id", "execution_scope_id", "purpose", "provider_request_id",
    "request_digest", "provider_binding_digest", "input_digest", "recovery_mode", "contract_version",
    "attempt_number", "status", "fencing_token", "ownership_digest", "safe_result_code", "ingest_ref",
    "ingest_evidence_digest", "attempt_evidence_digest", "receipt_evidence_digest",
    "created_at", "updated_at", "finished_at",
  ];
  const index = database.prepare(`
    SELECT type, sql FROM sqlite_master
    WHERE name = 'execution_provider_attempt_receipts_status_idx'
  `).get();
  const tableSql = normalizeSchemaSql(database.prepare(`
    SELECT sql FROM sqlite_master
    WHERE type = 'table' AND name = 'execution_provider_attempt_receipts'
  `).get()?.sql);
  const foreignKeys = database.prepare("PRAGMA foreign_key_list(execution_provider_attempt_receipts)").all();
  const attachedObjects = database.prepare(`
    SELECT type, name FROM sqlite_master
    WHERE tbl_name = 'execution_provider_attempt_receipts'
    ORDER BY type, name
  `).all();
  const expectedIndexes = [
    "execution_provider_attempt_receipts_status_idx",
    "sqlite_autoindex_execution_provider_attempt_receipts_1",
    "sqlite_autoindex_execution_provider_attempt_receipts_2",
  ];
  const attachedIndexes = attachedObjects.filter((item) => item.type === "index")
    .map((item) => item.name).sort();
  const valid = columns.length === expectedColumns.length &&
    columns.every((column, indexValue) => column.name === expectedColumns[indexValue]) &&
    columns[0]?.pk === 1 && columns[1]?.pk === 2 &&
    index?.type === "index" && normalizeSchemaSql(index.sql) === normalizeSchemaSql(
      "CREATE INDEX execution_provider_attempt_receipts_status_idx " +
      "ON execution_provider_attempt_receipts (tenant_scope, status, updated_at)",
    ) &&
    foreignKeys.length === 2 && foreignKeys.every((item) =>
      item.table === "execution_tasks" && item.on_delete === "CASCADE") &&
    attachedObjects.filter((item) => item.type === "table").length === 1 &&
    attachedObjects.filter((item) => item.type === "trigger" || item.type === "view").length === 0 &&
    isDeepStrictEqual(attachedIndexes, expectedIndexes) &&
    tableSql === normalizeSchemaSql(PROVIDER_ATTEMPT_SCHEMA_SQL.split(";")[0]);
  if (!valid) {
    throw executionTaskError(
      "execution_task_schema_unsupported",
      "execution task SQLite schema v7 Provider attempt authority is invalid",
    );
  }
}

function validateExecutionTaskSchemaV8(database) {
  const columns = database.prepare("PRAGMA table_info(execution_task_runtime_evidence)").all();
  const hasProviderDiagnostic = columns.some((column) => column.name === "provider_diagnostic_json");
  const hasRequestMetrics = columns.some((column) => column.name === "request_metrics_json");
  const expectedColumns = [
    "tenant_scope", "task_id", "contract_version", "status", "real_model_requested",
    "provider", "model", "reasoning_effort", "adapter", "request_count", "tool_call_count",
    "tool_calls_json", "input_tokens", "output_tokens", "total_tokens", "blocked_reason", "updated_at",
    ...(hasProviderDiagnostic ? ["provider_diagnostic_json"] : []),
    ...(hasRequestMetrics ? ["request_metrics_json"] : []),
  ];
  const tableSql = normalizeSchemaSql(database.prepare(`
    SELECT sql FROM sqlite_master
    WHERE type = 'table' AND name = 'execution_task_runtime_evidence'
  `).get()?.sql);
  const foreignKeys = database.prepare("PRAGMA foreign_key_list(execution_task_runtime_evidence)").all();
  const attachedObjects = database.prepare(`
    SELECT type, name FROM sqlite_master
    WHERE tbl_name = 'execution_task_runtime_evidence'
    ORDER BY type, name
  `).all();
  const attachedIndexes = attachedObjects.filter((item) => item.type === "index")
    .map((item) => item.name).sort();
  const valid = columns.length === expectedColumns.length &&
    columns.every((column, indexValue) => column.name === expectedColumns[indexValue]) &&
    columns[0]?.pk === 1 && columns[1]?.pk === 2 &&
    foreignKeys.length === 2 && foreignKeys.every((item) =>
      item.table === "execution_tasks" && item.on_delete === "CASCADE") &&
    attachedObjects.filter((item) => item.type === "table").length === 1 &&
    attachedObjects.filter((item) => item.type === "trigger" || item.type === "view").length === 0 &&
    isDeepStrictEqual(attachedIndexes, ["sqlite_autoindex_execution_task_runtime_evidence_1"]) &&
    (hasProviderDiagnostic
      ? tableSql.includes("provider_diagnostic_json text not null default")
      : tableSql === normalizeSchemaSql(RUNTIME_EVIDENCE_SCHEMA_SQL.split(";")[0]));
  if (!valid) {
    throw executionTaskError(
      "execution_task_schema_unsupported",
      "execution task SQLite schema v8 runtime evidence authority is invalid",
    );
  }
}

function validateExecutionTaskSchemaV9(database) {
  const statements = ARTIFACT_SCHEMA_SQL.split(";").map((value) => value.trim()).filter(Boolean);
  const expectedSql = new Map([
    ["execution_artifact_objects", normalizeSchemaSql(statements[0])],
    ["execution_task_artifacts", normalizeSchemaSql(statements[1])],
    ["execution_task_artifacts_task_idx", normalizeSchemaSql(statements[2])],
    ["execution_task_artifacts_expiry_idx", normalizeSchemaSql(statements[3])],
    ["execution_task_events", normalizeSchemaSql(TASK_EVENT_SCHEMA_V9_SQL.trim()
      .replace("CREATE TABLE execution_task_events_v9", "CREATE TABLE \"execution_task_events\"")
      .replace(/;$/, ""))],
    ["execution_task_events_lookup_idx", normalizeSchemaSql(
      "CREATE INDEX execution_task_events_lookup_idx " +
      "ON execution_task_events(tenant_scope, task_id, seq)",
    )],
  ]);
  let actualObjects = database.prepare(`
    SELECT type, name, tbl_name, sql FROM sqlite_master
    WHERE tbl_name IN ('execution_artifact_objects', 'execution_task_artifacts', 'execution_task_events')
    ORDER BY type, name
  `).all();
  if (database.prepare("SELECT version FROM execution_task_schema WHERE singleton = 1").get()?.version >= 11) {
    actualObjects = actualObjects.filter((item) => item.name !== "execution_task_artifacts_object_expiry_v11_idx");
  }
  const expectedNames = [
    "execution_artifact_objects",
    "execution_task_artifacts",
    "execution_task_artifacts_expiry_idx",
    "execution_task_artifacts_task_idx",
    "execution_task_events",
    "execution_task_events_lookup_idx",
    "sqlite_autoindex_execution_artifact_objects_1",
    "sqlite_autoindex_execution_task_artifacts_1",
    "sqlite_autoindex_execution_task_artifacts_2",
    "sqlite_autoindex_execution_task_events_1",
    "sqlite_autoindex_execution_task_events_2",
  ].sort();
  const actualNames = actualObjects.map((item) => item.name).sort();
  const valid = isDeepStrictEqual(actualNames, expectedNames) && actualObjects.every((item) =>
    item.name.startsWith("sqlite_autoindex_") ||
    normalizeSchemaSql(item.sql) === expectedSql.get(item.name));
  if (!valid) {
    throw executionTaskError(
      "execution_task_schema_unsupported",
      "execution task SQLite schema v9 artifact authority is invalid",
    );
  }
}

function validateExecutionTaskSchemaV10(database) {
  const statements = REUSABLE_ARTIFACT_GRANT_SCHEMA_SQL.split(";").map((value) => value.trim()).filter(Boolean);
  const expectedSql = new Map([
    ["execution_reusable_artifact_grants", normalizeSchemaSql(statements[0])],
    ["execution_reusable_artifact_grants_actor_idx", normalizeSchemaSql(statements[1])],
  ]);
  let actualObjects = database.prepare(`
    SELECT type, name, sql FROM sqlite_master
    WHERE tbl_name = 'execution_reusable_artifact_grants'
    ORDER BY type, name
  `).all();
  if (database.prepare("SELECT version FROM execution_task_schema WHERE singleton = 1").get()?.version >= 11) {
    actualObjects = actualObjects.filter((item) => ![
      "execution_reusable_artifact_grants_expiry_v11_idx",
      "execution_reusable_artifact_grants_source_expiry_v11_idx",
    ].includes(item.name));
  }
  const expectedNames = [
    "execution_reusable_artifact_grants",
    "execution_reusable_artifact_grants_actor_idx",
    "sqlite_autoindex_execution_reusable_artifact_grants_1",
    "sqlite_autoindex_execution_reusable_artifact_grants_2",
  ].sort();
  const foreignKeys = database.prepare("PRAGMA foreign_key_list(execution_reusable_artifact_grants)").all();
  const valid = isDeepStrictEqual(actualObjects.map((item) => item.name).sort(), expectedNames) &&
    actualObjects.every((item) => item.name.startsWith("sqlite_autoindex_") ||
      normalizeSchemaSql(item.sql) === expectedSql.get(item.name)) &&
    foreignKeys.length === 3 && foreignKeys.every((item) =>
      item.table === "execution_task_artifacts" && item.on_delete === "NO ACTION");
  if (!valid) {
    throw executionTaskError(
      "execution_task_schema_unsupported",
      "execution task SQLite schema v10 reusable Artifact grant authority is invalid",
    );
  }
}

function validateExecutionTaskSchemaV11(database) {
  const statements = ARTIFACT_RETENTION_SCHEMA_V11_SQL.split(";").map((value) => value.trim()).filter(Boolean);
  const expectedSql = new Map([
    ["execution_artifact_ref_retirements", normalizeSchemaSql(statements[0])],
    ["execution_artifact_ref_retirements_time_idx", normalizeSchemaSql(statements[1])],
    ["execution_artifact_object_lifecycle", normalizeSchemaSql(statements[2])],
    ["execution_artifact_object_lifecycle_state_idx", normalizeSchemaSql(statements[3])],
    ["execution_task_artifacts_object_expiry_v11_idx", normalizeSchemaSql(statements[4])],
    ["execution_reusable_artifact_grants_expiry_v11_idx", normalizeSchemaSql(statements[5])],
    ["execution_reusable_artifact_grants_source_expiry_v11_idx", normalizeSchemaSql(statements[6])],
  ]);
  const actualObjects = database.prepare(`
    SELECT type, name, sql FROM sqlite_master
    WHERE tbl_name IN ('execution_artifact_ref_retirements', 'execution_artifact_object_lifecycle')
      OR name IN (
        'execution_task_artifacts_object_expiry_v11_idx',
        'execution_reusable_artifact_grants_expiry_v11_idx',
        'execution_reusable_artifact_grants_source_expiry_v11_idx'
      )
    ORDER BY type, name
  `).all();
  const expectedNames = [
    "execution_artifact_ref_retirements",
    "execution_artifact_ref_retirements_time_idx",
    "execution_artifact_object_lifecycle",
    "execution_artifact_object_lifecycle_state_idx",
    "execution_task_artifacts_object_expiry_v11_idx",
    "execution_reusable_artifact_grants_expiry_v11_idx",
    "execution_reusable_artifact_grants_source_expiry_v11_idx",
    "sqlite_autoindex_execution_artifact_ref_retirements_1",
    "sqlite_autoindex_execution_artifact_object_lifecycle_1",
  ].sort();
  const retirementForeignKeys = database.prepare(
    "PRAGMA foreign_key_list(execution_artifact_ref_retirements)",
  ).all();
  const lifecycleForeignKeys = database.prepare(
    "PRAGMA foreign_key_list(execution_artifact_object_lifecycle)",
  ).all();
  const objectCount = database.prepare("SELECT COUNT(*) AS count FROM execution_artifact_objects").get().count;
  const lifecycleCount = database.prepare("SELECT COUNT(*) AS count FROM execution_artifact_object_lifecycle").get().count;
  const invalidStateCount = database.prepare(`
    SELECT COUNT(*) AS count FROM execution_artifact_object_lifecycle lifecycle
    LEFT JOIN execution_artifact_objects object
      ON object.tenant_scope = lifecycle.tenant_scope AND object.sha256 = lifecycle.object_sha256
    WHERE object.sha256 IS NULL
      OR (lifecycle.state = 'present' AND (
        lifecycle.cleanup_requested_at IS NOT NULL OR lifecycle.deleted_at IS NOT NULL
      ))
      OR (lifecycle.state = 'delete_pending' AND (
        lifecycle.cleanup_requested_at IS NULL OR lifecycle.deleted_at IS NOT NULL
      ))
      OR (lifecycle.state = 'deleted' AND (
        lifecycle.cleanup_requested_at IS NULL OR lifecycle.deleted_at IS NULL
      ))
      OR (lifecycle.state = 'reconcile_required' AND lifecycle.deleted_at IS NOT NULL)
  `).get().count;
  const valid = isDeepStrictEqual(actualObjects.map((item) => item.name).sort(), expectedNames) &&
    actualObjects.every((item) => item.name.startsWith("sqlite_autoindex_") ||
      normalizeSchemaSql(item.sql) === expectedSql.get(item.name)) &&
    retirementForeignKeys.length === 2 && retirementForeignKeys.every((item) =>
      item.table === "execution_task_artifacts" && item.on_delete === "NO ACTION") &&
    lifecycleForeignKeys.length === 2 && lifecycleForeignKeys.every((item) =>
      item.table === "execution_artifact_objects" && item.on_delete === "NO ACTION") &&
    lifecycleCount === objectCount && invalidStateCount === 0;
  if (!valid) {
    throw executionTaskError(
      "execution_task_schema_unsupported",
      "execution task SQLite schema v11 Artifact retention authority is invalid",
    );
  }
}

function validateExecutionTaskSchemaV12(database) {
  const statements = RUNTIME_ACTIVITY_SCHEMA_V12_SQL.split(";").map((value) => value.trim()).filter(Boolean);
  const expectedSql = new Map([
    ["execution_task_runtime_activities", normalizeSchemaSql(statements[0])],
    ["execution_task_runtime_activities_order_idx", normalizeSchemaSql(statements[1])],
  ]);
  const actualObjects = database.prepare(`
    SELECT type, name, sql FROM sqlite_master
    WHERE tbl_name = 'execution_task_runtime_activities'
    ORDER BY type, name
  `).all();
  const expectedNames = [
    "execution_task_runtime_activities",
    "execution_task_runtime_activities_order_idx",
    "sqlite_autoindex_execution_task_runtime_activities_1",
    "sqlite_autoindex_execution_task_runtime_activities_2",
  ].sort();
  const foreignKeys = database.prepare(
    "PRAGMA foreign_key_list(execution_task_runtime_activities)",
  ).all();
  const unsafeEvidencePayloadCount = database.prepare(`
    SELECT COUNT(*) AS count FROM execution_task_runtime_evidence
    WHERE tool_calls_json <> '[]'
  `).get().count;
  const countMismatch = database.prepare(`
    SELECT COUNT(*) AS count
    FROM (
      SELECT evidence.tenant_scope, evidence.task_id
      FROM execution_task_runtime_evidence evidence
      LEFT JOIN execution_task_runtime_activities activity
        ON activity.tenant_scope = evidence.tenant_scope AND activity.task_id = evidence.task_id
      GROUP BY evidence.tenant_scope, evidence.task_id, evidence.tool_call_count
      HAVING COUNT(activity.activity_id) > evidence.tool_call_count
    )
  `).get().count;
  let activityRowsValid = true;
  const activityRows = database.prepare(`
    SELECT * FROM execution_task_runtime_activities
    ORDER BY tenant_scope, task_id, sequence
  `).all();
  const grouped = new Map();
  for (const row of activityRows) {
    const key = `${row.tenant_scope}\0${row.task_id}`;
    const rows = grouped.get(key) || [];
    rows.push(row);
    grouped.set(key, rows);
  }
  try {
    for (const rows of grouped.values()) runtimeActivityRowsToSnapshot(rows, rows[0].task_id);
  } catch {
    activityRowsValid = false;
  }
  const valid = isDeepStrictEqual(actualObjects.map((item) => item.name).sort(), expectedNames) &&
    actualObjects.every((item) => item.name.startsWith("sqlite_autoindex_") ||
      normalizeSchemaSql(item.sql) === expectedSql.get(item.name)) &&
    foreignKeys.length === 2 && foreignKeys.every((item) =>
      item.table === "execution_tasks" && item.on_delete === "CASCADE") &&
    unsafeEvidencePayloadCount === 0 && countMismatch === 0 && activityRowsValid;
  if (!valid) {
    throw executionTaskError(
      "execution_task_schema_unsupported",
      "execution task SQLite schema v12 runtime activity authority is invalid",
    );
  }
}

function validateExecutionTaskSchemaV16(database) {
  const column = database.prepare("PRAGMA table_info(execution_task_runtime_evidence)").all()
    .find((item) => item.name === "provider_diagnostic_json");
  const validColumn = column &&
    String(column.type).toUpperCase() === "TEXT" &&
    column.notnull === 1 &&
    sqliteDefaultJsonMatches(column.dflt_value, DEFAULT_PROVIDER_DIAGNOSTIC);
  if (!validColumn) {
    throw executionTaskError(
      "execution_task_schema_unsupported",
      "execution task SQLite schema v16 Provider diagnostic column is invalid",
    );
  }
  const rows = database.prepare(`
    SELECT provider_diagnostic_json FROM execution_task_runtime_evidence
    ORDER BY tenant_scope, task_id
  `).all();
  const validRows = rows.every((row) => {
    try {
      return providerDiagnosticJson(parseProviderDiagnosticJson(row.provider_diagnostic_json)) ===
        row.provider_diagnostic_json;
    } catch {
      return false;
    }
  });
  if (!validRows) {
    throw executionTaskError(
      "execution_task_schema_unsupported",
      "execution task SQLite schema v16 Provider diagnostic payload is invalid",
    );
  }
}

function validateRuntimeRequestMetricsSchemaV23(database) {
  const column = database.prepare("PRAGMA table_info(execution_task_runtime_evidence)").all()
    .find((item) => item.name === "request_metrics_json");
  if (!column || String(column.type).toUpperCase() !== "TEXT" || column.notnull !== 1 ||
    !sqliteDefaultJsonMatches(column.dflt_value, [])) {
    throw executionTaskError(
      "execution_task_schema_unsupported",
      "execution task schema v23 runtime request metrics column is invalid",
    );
  }
  const rows = database.prepare("SELECT request_metrics_json FROM execution_task_runtime_evidence").all();
  for (const row of rows) {
    try {
      if (!Array.isArray(JSON.parse(row.request_metrics_json || "[]"))) throw new Error("not an array");
    } catch {
      throw executionTaskError(
        "execution_task_schema_unsupported",
        "execution task schema v23 runtime request metrics payload is invalid",
      );
    }
  }
}

function normalizeSchemaSql(value) {
  return String(value || "").replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")")
    .trim().toLowerCase();
}

function sqliteDefaultJsonMatches(value, expected) {
  const raw = String(value || "").trim();
  const unquoted = raw.startsWith("'") && raw.endsWith("'")
    ? raw.slice(1, -1).replace(/''/g, "'")
    : raw;
  try {
    return isDeepStrictEqual(JSON.parse(unquoted), expected);
  } catch {
    return false;
  }
}


export { validateDesktopSandboxDispatchAttemptSchemaV21, validateTaskEventSchemaV8MigrationSource, rebuildTaskEventSchemaV9, validateExecutionTaskSchemaV6, validateExecutionTaskSchemaV7, validateExecutionTaskSchemaV8, validateExecutionTaskSchemaV9, validateExecutionTaskSchemaV10, validateExecutionTaskSchemaV11, validateExecutionTaskSchemaV12, validateExecutionTaskSchemaV16, validateRuntimeRequestMetricsSchemaV23, normalizeSchemaSql, sqliteDefaultJsonMatches };
