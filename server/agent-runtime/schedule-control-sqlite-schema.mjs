import { SCHEDULE_RUN_CONFIGURATION_TABLE_SQL } from "./schedule-run-configuration.mjs";
import { isDeepStrictEqual } from "node:util";
import { SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION } from "./schedule-activation-snapshot.mjs";
import {
  SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION,
  SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION_V2,
} from "./schedule-business-owner-acceptance.mjs";
import { transaction } from "./schedule-control-sqlite-helpers.mjs";
const SCHEMA_VERSION = 15;
const BUSINESS_OWNER_ACCEPTANCE_SCHEMA_SQL = `
  CREATE TABLE schedule_business_owner_acceptance_heads (
    tenant_scope TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    schedule_id TEXT NOT NULL,
    acceptance_version INTEGER NOT NULL CHECK (acceptance_version > 0),
    revision_digest TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_scope, employee_id, schedule_id)
  );
  CREATE TABLE schedule_business_owner_acceptance_revisions (
    tenant_scope TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    schedule_id TEXT NOT NULL,
    acceptance_version INTEGER NOT NULL CHECK (acceptance_version > 0),
    revision_digest TEXT NOT NULL,
    previous_revision_digest TEXT,
    decision TEXT NOT NULL CHECK (decision IN ('accepted', 'revoked')),
    candidate_digest TEXT NOT NULL,
    revision_json TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    PRIMARY KEY (tenant_scope, employee_id, schedule_id, acceptance_version),
    UNIQUE (tenant_scope, revision_digest)
  );
  CREATE INDEX schedule_business_owner_acceptance_history_idx
    ON schedule_business_owner_acceptance_revisions (
      tenant_scope, employee_id, schedule_id, acceptance_version DESC
    );
`;
const RUN_RESULT_RECEIPT_SCHEMA_SQL = `
  CREATE TABLE schedule_run_result_receipts (
    tenant_scope TEXT NOT NULL,
    run_id TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    schedule_id TEXT NOT NULL,
    receipt_version INTEGER NOT NULL CHECK (receipt_version = 1),
    result_receipt_digest TEXT NOT NULL,
    base_intent_version INTEGER NOT NULL CHECK (base_intent_version > 0),
    base_execution_version INTEGER NOT NULL CHECK (base_execution_version > 0),
    execution_task_id TEXT NOT NULL,
    activation_snapshot_id TEXT NOT NULL,
    activation_snapshot_digest TEXT NOT NULL,
    lease_id TEXT NOT NULL,
    owner_digest TEXT NOT NULL,
    fencing_token INTEGER NOT NULL CHECK (fencing_token > 0),
    task_lease_id TEXT NOT NULL,
    task_owner_digest TEXT NOT NULL,
    task_fencing_token INTEGER NOT NULL CHECK (task_fencing_token > 0),
    lease_binding_digest TEXT NOT NULL,
    operation_receipt_evidence_digest TEXT NOT NULL,
    receipt_effect_state TEXT NOT NULL CHECK (receipt_effect_state IN ('settled', 'reconcile_required')),
    outcome TEXT NOT NULL CHECK (outcome IN ('parsed_result', 'parse_failed', 'no_result_safe', 'unknown')),
    result_evidence_digest TEXT,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (tenant_scope, run_id),
    UNIQUE (tenant_scope, execution_task_id),
    UNIQUE (tenant_scope, result_receipt_digest),
    CHECK (
      (outcome = 'parsed_result' AND result_evidence_digest IS NOT NULL)
      OR (outcome = 'parse_failed' AND result_evidence_digest IS NULL)
      OR (outcome = 'no_result_safe' AND receipt_effect_state = 'settled' AND result_evidence_digest IS NULL)
      OR (outcome = 'unknown' AND receipt_effect_state = 'reconcile_required' AND result_evidence_digest IS NULL)
    )
  );
`;
const ACTIVATION_SNAPSHOT_SCHEMA_V12_SQL = `
  CREATE TABLE schedule_activation_snapshots (
    snapshot_id TEXT PRIMARY KEY,
    snapshot_version INTEGER NOT NULL CHECK (snapshot_version > 0),
    snapshot_digest TEXT NOT NULL,
    tenant_scope TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    schedule_id TEXT NOT NULL,
    activation_version INTEGER NOT NULL CHECK (activation_version > 0),
    registration_version INTEGER NOT NULL CHECK (registration_version > 0),
    schedule_version TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    snapshot_contract_version TEXT NOT NULL CHECK (snapshot_contract_version IN (
      'schedule-activation-snapshot.v1', 'schedule-activation-snapshot.v2'
    )),
    acceptance_candidate_digest TEXT,
    acceptance_revision_digest TEXT,
    acceptance_proof_digest TEXT,
    processing_authority_digest TEXT,
    CHECK (
      (snapshot_contract_version = 'schedule-activation-snapshot.v1'
        AND acceptance_candidate_digest IS NULL AND acceptance_revision_digest IS NULL
        AND acceptance_proof_digest IS NULL AND processing_authority_digest IS NULL)
      OR
      (snapshot_contract_version = 'schedule-activation-snapshot.v2'
        AND acceptance_candidate_digest IS NOT NULL AND acceptance_revision_digest IS NOT NULL
        AND acceptance_proof_digest IS NOT NULL AND processing_authority_digest IS NOT NULL)
    ),
    UNIQUE (tenant_scope, employee_id, schedule_id, activation_version)
  );
  CREATE INDEX schedule_activation_snapshots_lookup_idx
    ON schedule_activation_snapshots (tenant_scope, employee_id, schedule_id, activation_version);
`;
// v3 has no legacy business-owner/provider-result processing proof columns.
const ACTIVATION_SNAPSHOT_SCHEMA_V13_SQL = ACTIVATION_SNAPSHOT_SCHEMA_V12_SQL
  .replace("'schedule-activation-snapshot.v1', 'schedule-activation-snapshot.v2'",
    "'schedule-activation-snapshot.v1', 'schedule-activation-snapshot.v2', 'schedule-activation-snapshot.v3'")
  .replace("snapshot_contract_version = 'schedule-activation-snapshot.v1'",
    "snapshot_contract_version IN ('schedule-activation-snapshot.v1', 'schedule-activation-snapshot.v3')");
function initializeDatabase(database) {
  database.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS schedule_control_schema (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      version INTEGER NOT NULL
    );
    INSERT INTO schedule_control_schema (singleton, version) VALUES (1, 7)
      ON CONFLICT(singleton) DO NOTHING;
    CREATE TABLE IF NOT EXISTS schedule_controls (
      tenant_scope TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      control_version INTEGER NOT NULL CHECK (control_version > 0),
      activation_version INTEGER NOT NULL CHECK (activation_version >= 0),
      activation_state TEXT NOT NULL CHECK (activation_state IN ('registered', 'active', 'paused', 'retired')),
      activation_snapshot_id TEXT,
      activation_snapshot_digest TEXT,
      registration_version INTEGER NOT NULL CHECK (registration_version > 0),
      schedule_version TEXT NOT NULL,
      schedule_policy_digest TEXT NOT NULL,
      execution_contract_digest TEXT NOT NULL,
      max_concurrent_runs INTEGER CHECK (max_concurrent_runs IS NULL OR max_concurrent_runs BETWEEN 1 AND 100),
      overlap_window_minutes INTEGER CHECK (overlap_window_minutes IS NULL OR overlap_window_minutes BETWEEN 0 AND 1440),
      activated_at TEXT,
      cursor_after TEXT,
      next_scan_at TEXT,
      emergency_stop_active INTEGER NOT NULL DEFAULT 0 CHECK (emergency_stop_active IN (0, 1)),
      emergency_stop_version INTEGER NOT NULL DEFAULT 0 CHECK (emergency_stop_version >= 0),
      emergency_stop_reason_code TEXT,
      emergency_stopped_at TEXT,
      scanner_fencing_token INTEGER NOT NULL DEFAULT 0 CHECK (scanner_fencing_token >= 0),
      scanner_lease_id TEXT,
      scanner_owner_digest TEXT,
      scanner_lease_expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (tenant_scope, employee_id, schedule_id)
    );
    CREATE TABLE IF NOT EXISTS schedule_run_intents (
      run_id TEXT PRIMARY KEY,
      intent_version INTEGER NOT NULL CHECK (intent_version > 0),
      tenant_scope TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      activation_version INTEGER NOT NULL CHECK (activation_version > 0),
      activation_snapshot_id TEXT,
      activation_snapshot_digest TEXT,
      schedule_version TEXT NOT NULL,
      schedule_policy_digest TEXT NOT NULL,
      execution_contract_digest TEXT NOT NULL,
      scheduled_for TEXT NOT NULL,
      expected_trigger_id TEXT NOT NULL,
      expected_execution_task_id TEXT NOT NULL,
      execution_task_id TEXT,
      intent_state TEXT NOT NULL CHECK (intent_state IN (
        'prepared', 'submitted', 'reconcile_required', 'skipped_overlap',
        'skipped_emergency_stop', 'cancel_requested', 'terminal_observed'
      )),
      overlap_outcome TEXT NOT NULL CHECK (overlap_outcome IN (
        'admitted', 'skipped_max_concurrency', 'skipped_overlap_window'
      )),
      scanner_fencing_token INTEGER NOT NULL CHECK (scanner_fencing_token > 0),
      observed_task_status TEXT,
      last_error_code TEXT,
      prepared_at TEXT NOT NULL,
      submitted_at TEXT,
      reconciled_at TEXT,
      terminal_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (tenant_scope, employee_id, schedule_id, scheduled_for)
    );
    CREATE INDEX IF NOT EXISTS schedule_run_intents_reconcile_idx
      ON schedule_run_intents (tenant_scope, intent_state, scheduled_for);
    CREATE TABLE IF NOT EXISTS schedule_activation_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      snapshot_version INTEGER NOT NULL CHECK (snapshot_version > 0),
      snapshot_digest TEXT NOT NULL,
      tenant_scope TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      activation_version INTEGER NOT NULL CHECK (activation_version > 0),
      registration_version INTEGER NOT NULL CHECK (registration_version > 0),
      schedule_version TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (tenant_scope, employee_id, schedule_id, activation_version)
    );
    CREATE INDEX IF NOT EXISTS schedule_activation_snapshots_lookup_idx
      ON schedule_activation_snapshots (tenant_scope, employee_id, schedule_id, activation_version);
    CREATE TABLE IF NOT EXISTS schedule_run_executions (
      run_id TEXT PRIMARY KEY,
      execution_version INTEGER NOT NULL CHECK (execution_version > 0),
      tenant_scope TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      execution_task_id TEXT NOT NULL UNIQUE,
      activation_version INTEGER NOT NULL CHECK (activation_version > 0),
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      execution_state TEXT NOT NULL CHECK (execution_state IN (
        'active', 'cancel_requested', 'reconcile_blocked', 'released', 'skipped_admission'
      )),
      execution_phase TEXT NOT NULL CHECK (execution_phase IN ('pre_effect', 'effect_dispatch_prepared', 'legacy_unknown')),
      admission_outcome TEXT NOT NULL CHECK (admission_outcome IN (
        'admitted', 'skipped_max_concurrency', 'skipped_overlap_window'
      )),
      lease_id TEXT,
      owner_digest TEXT,
      fencing_token INTEGER NOT NULL CHECK (fencing_token >= 0),
      lease_expires_at TEXT,
      task_lease_id TEXT NOT NULL,
      task_owner_digest TEXT NOT NULL,
      task_fencing_token INTEGER NOT NULL CHECK (task_fencing_token > 0),
      task_lease_expires_at TEXT,
      observed_task_status TEXT,
      last_error_code TEXT,
      canonical_task_revision INTEGER CHECK (canonical_task_revision IS NULL OR canonical_task_revision > 0),
      canonical_task_status TEXT CHECK (canonical_task_status IS NULL OR canonical_task_status IN (
        'blocked', 'canceled', 'completed', 'failed', 'lost', 'rejected', 'timed_out'
      )),
      effect_state TEXT CHECK (effect_state IS NULL OR effect_state IN ('settled', 'reconcile_required')),
      effect_evidence_digest TEXT,
      claimed_at TEXT NOT NULL,
      reconcile_blocked_at TEXT,
      released_at TEXT,
      finalized_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS schedule_run_executions_admission_idx
      ON schedule_run_executions (tenant_scope, employee_id, schedule_id, execution_state, window_start, window_end);
    CREATE TABLE IF NOT EXISTS schedule_cancel_outbox (
      cancel_id TEXT PRIMARY KEY,
      outbox_version INTEGER NOT NULL CHECK (outbox_version > 0),
      tenant_scope TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      execution_task_id TEXT NOT NULL,
      emergency_stop_version INTEGER NOT NULL CHECK (emergency_stop_version >= 0),
      activation_version INTEGER NOT NULL CHECK (activation_version >= 0),
      expected_trigger_id TEXT,
      reason_code TEXT NOT NULL,
      outbox_state TEXT NOT NULL CHECK (outbox_state IN ('pending', 'dispatched')),
      reconcile_state TEXT NOT NULL CHECK (reconcile_state IN ('pending', 'reconcile_required', 'settled')),
      canonical_task_revision INTEGER CHECK (canonical_task_revision IS NULL OR canonical_task_revision >= 0),
      canonical_task_status TEXT CHECK (canonical_task_status IS NULL OR canonical_task_status IN (
        'blocked', 'canceled', 'completed', 'failed', 'lost', 'rejected', 'timed_out', 'queued', 'running', 'waiting',
        'pre_canceled'
      )),
      effect_state TEXT CHECK (effect_state IS NULL OR effect_state IN ('safe_terminal', 'reconcile_required')),
      effect_evidence_digest TEXT,
      created_at TEXT NOT NULL,
      dispatched_at TEXT,
      reconciled_at TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE (tenant_scope, execution_task_id, emergency_stop_version)
    );
    CREATE INDEX IF NOT EXISTS schedule_cancel_outbox_pending_idx
      ON schedule_cancel_outbox (tenant_scope, outbox_state, created_at);
    CREATE TABLE IF NOT EXISTS schedule_control_events (
      event_id TEXT PRIMARY KEY,
      tenant_scope TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      schedule_id TEXT NOT NULL,
      control_version INTEGER NOT NULL CHECK (control_version > 0),
      event_type TEXT NOT NULL CHECK (event_type IN ('emergency_stop_engaged', 'emergency_stop_cleared')),
      reason_code TEXT NOT NULL,
      safe_reason TEXT NOT NULL,
      actor_principal_id TEXT NOT NULL,
      actor_display_name TEXT NOT NULL,
      actor_name_status TEXT NOT NULL CHECK (actor_name_status IN ('verified', 'unresolved')),
      actor_identity_source TEXT NOT NULL,
      actor_resolved_at TEXT,
      event_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS schedule_control_events_schedule_idx
      ON schedule_control_events (tenant_scope, employee_id, schedule_id, event_at DESC, event_id DESC);
  `);
  let schema = database.prepare("SELECT version FROM schedule_control_schema WHERE singleton = 1").get();
  if (schema?.version === 1) {
    database.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE schedule_controls ADD COLUMN max_concurrent_runs INTEGER;
      ALTER TABLE schedule_controls ADD COLUMN overlap_window_minutes INTEGER;
      UPDATE schedule_control_schema SET version = 2 WHERE singleton = 1;
      COMMIT;
    `);
    schema = { version: 2 };
  }
  if (schema?.version === 2) {
    database.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE schedule_controls RENAME TO schedule_controls_v2;
      CREATE TABLE schedule_controls (
        tenant_scope TEXT NOT NULL,
        employee_id TEXT NOT NULL,
        schedule_id TEXT NOT NULL,
        control_version INTEGER NOT NULL CHECK (control_version > 0),
        activation_version INTEGER NOT NULL CHECK (activation_version >= 0),
        activation_state TEXT NOT NULL CHECK (activation_state IN ('registered', 'active', 'paused', 'retired')),
        registration_version INTEGER NOT NULL CHECK (registration_version > 0),
        schedule_version TEXT NOT NULL,
        schedule_policy_digest TEXT NOT NULL,
        execution_contract_digest TEXT NOT NULL,
        max_concurrent_runs INTEGER CHECK (max_concurrent_runs IS NULL OR max_concurrent_runs BETWEEN 1 AND 100),
        overlap_window_minutes INTEGER CHECK (overlap_window_minutes IS NULL OR overlap_window_minutes BETWEEN 0 AND 1440),
        activated_at TEXT,
        cursor_after TEXT,
        next_scan_at TEXT,
        emergency_stop_active INTEGER NOT NULL DEFAULT 0 CHECK (emergency_stop_active IN (0, 1)),
        emergency_stop_version INTEGER NOT NULL DEFAULT 0 CHECK (emergency_stop_version >= 0),
        emergency_stop_reason_code TEXT,
        emergency_stopped_at TEXT,
        scanner_fencing_token INTEGER NOT NULL DEFAULT 0 CHECK (scanner_fencing_token >= 0),
        scanner_lease_id TEXT,
        scanner_owner_digest TEXT,
        scanner_lease_expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_scope, employee_id, schedule_id)
      );
      INSERT INTO schedule_controls (
        tenant_scope, employee_id, schedule_id,
        control_version, activation_version, activation_state,
        registration_version, schedule_version, schedule_policy_digest, execution_contract_digest,
        max_concurrent_runs, overlap_window_minutes,
        activated_at, cursor_after, next_scan_at,
        emergency_stop_active, emergency_stop_version, emergency_stop_reason_code, emergency_stopped_at,
        scanner_fencing_token, scanner_lease_id, scanner_owner_digest, scanner_lease_expires_at,
        created_at, updated_at
      )
      SELECT
        tenant_scope, employee_id, schedule_id,
        control_version, activation_version, activation_state,
        registration_version, schedule_version, schedule_policy_digest, execution_contract_digest,
        max_concurrent_runs, overlap_window_minutes,
        activated_at, cursor_after, next_scan_at,
        emergency_stop_active, emergency_stop_version, emergency_stop_reason_code, emergency_stopped_at,
        scanner_fencing_token, scanner_lease_id, scanner_owner_digest, scanner_lease_expires_at,
        created_at, updated_at
      FROM schedule_controls_v2;
      DROP TABLE schedule_controls_v2;
      UPDATE schedule_control_schema SET version = 3 WHERE singleton = 1;
      COMMIT;
    `);
    schema = { version: 3 };
  }
  if (schema?.version === 3) {
    database.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE schedule_cancel_outbox RENAME TO schedule_cancel_outbox_v3;
      DROP INDEX IF EXISTS schedule_cancel_outbox_pending_idx;
      CREATE TABLE schedule_cancel_outbox (
        cancel_id TEXT PRIMARY KEY,
        outbox_version INTEGER NOT NULL CHECK (outbox_version > 0),
        tenant_scope TEXT NOT NULL,
        employee_id TEXT NOT NULL,
        schedule_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        execution_task_id TEXT NOT NULL,
        emergency_stop_version INTEGER NOT NULL CHECK (emergency_stop_version >= 0),
        activation_version INTEGER NOT NULL CHECK (activation_version >= 0),
        expected_trigger_id TEXT,
        reason_code TEXT NOT NULL,
        outbox_state TEXT NOT NULL CHECK (outbox_state IN ('pending', 'dispatched')),
        reconcile_state TEXT NOT NULL CHECK (reconcile_state IN ('pending', 'reconcile_required', 'settled')),
        canonical_task_revision INTEGER CHECK (canonical_task_revision IS NULL OR canonical_task_revision >= 0),
        canonical_task_status TEXT CHECK (canonical_task_status IS NULL OR canonical_task_status IN (
          'blocked', 'canceled', 'completed', 'failed', 'lost', 'rejected', 'timed_out', 'queued', 'running', 'waiting',
          'pre_canceled'
        )),
        effect_state TEXT CHECK (effect_state IS NULL OR effect_state IN ('safe_terminal', 'reconcile_required')),
        effect_evidence_digest TEXT,
        created_at TEXT NOT NULL,
        dispatched_at TEXT,
        reconciled_at TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE (tenant_scope, execution_task_id, emergency_stop_version)
      );
      INSERT INTO schedule_cancel_outbox (
        cancel_id, outbox_version, tenant_scope, employee_id, schedule_id,
        run_id, execution_task_id, emergency_stop_version, activation_version,
        expected_trigger_id, reason_code, outbox_state, reconcile_state,
        canonical_task_revision, canonical_task_status, effect_state, effect_evidence_digest,
        created_at, dispatched_at, reconciled_at, updated_at
      )
      SELECT
        legacy.cancel_id, legacy.outbox_version, legacy.tenant_scope, legacy.employee_id, legacy.schedule_id,
        legacy.run_id, legacy.execution_task_id, 0, COALESCE(intent.activation_version, 0),
        intent.expected_trigger_id, legacy.reason_code, legacy.outbox_state, 'reconcile_required',
        NULL, NULL, 'reconcile_required', NULL,
        legacy.created_at, legacy.dispatched_at, legacy.updated_at, legacy.updated_at
      FROM schedule_cancel_outbox_v3 AS legacy
      LEFT JOIN schedule_run_intents AS intent
        ON intent.tenant_scope = legacy.tenant_scope AND intent.run_id = legacy.run_id;
      DROP TABLE schedule_cancel_outbox_v3;
      CREATE INDEX schedule_cancel_outbox_pending_idx
        ON schedule_cancel_outbox (tenant_scope, outbox_state, created_at);
      CREATE INDEX schedule_cancel_outbox_reconcile_idx
        ON schedule_cancel_outbox (tenant_scope, reconcile_state, updated_at);
      UPDATE schedule_control_schema SET version = 4 WHERE singleton = 1;
      COMMIT;
    `);
    schema = { version: 4 };
  }
  if (schema?.version === 4) {
    const runExecutionColumns = new Set(
      database.prepare("PRAGMA table_info(schedule_run_executions)").all().map((column) => column.name),
    );
    const v5Columns = [
      "execution_phase",
      "canonical_task_revision",
      "canonical_task_status",
      "effect_state",
      "effect_evidence_digest",
      "finalized_at",
    ];
    const presentV5Columns = v5Columns.filter((column) => runExecutionColumns.has(column));
    if (presentV5Columns.length === 0) {
      database.exec(`
        BEGIN IMMEDIATE;
        ALTER TABLE schedule_run_executions
          ADD COLUMN execution_phase TEXT NOT NULL DEFAULT 'legacy_unknown'
            CHECK (execution_phase IN ('pre_effect', 'effect_dispatch_prepared', 'legacy_unknown'));
        ALTER TABLE schedule_run_executions
          ADD COLUMN canonical_task_revision INTEGER
            CHECK (canonical_task_revision IS NULL OR canonical_task_revision > 0);
        ALTER TABLE schedule_run_executions
          ADD COLUMN canonical_task_status TEXT
            CHECK (canonical_task_status IS NULL OR canonical_task_status IN (
              'blocked', 'canceled', 'completed', 'failed', 'lost', 'rejected', 'timed_out'
            ));
        ALTER TABLE schedule_run_executions
          ADD COLUMN effect_state TEXT
            CHECK (effect_state IS NULL OR effect_state IN ('settled', 'reconcile_required'));
        ALTER TABLE schedule_run_executions ADD COLUMN effect_evidence_digest TEXT;
        ALTER TABLE schedule_run_executions ADD COLUMN finalized_at TEXT;
        UPDATE schedule_run_executions
          SET execution_phase = 'effect_dispatch_prepared'
          WHERE execution_state IN ('active', 'cancel_requested', 'reconcile_blocked');
        UPDATE schedule_control_schema SET version = 5 WHERE singleton = 1;
        COMMIT;
      `);
    } else if (presentV5Columns.length === v5Columns.length) {
      database.prepare("UPDATE schedule_control_schema SET version = 5 WHERE singleton = 1 AND version = 4").run();
    } else {
      throw new TypeError("incomplete schedule control SQLite v5 migration");
    }
    schema = { version: 5 };
  }
  if (schema?.version === 5) {
    const runExecutionColumns = new Set(
      database.prepare("PRAGMA table_info(schedule_run_executions)").all().map((column) => column.name),
    );
    if (!runExecutionColumns.has("task_lease_expires_at")) {
      database.exec(`
        BEGIN IMMEDIATE;
        ALTER TABLE schedule_run_executions ADD COLUMN task_lease_expires_at TEXT;
        UPDATE schedule_control_schema SET version = 6 WHERE singleton = 1;
        COMMIT;
      `);
    } else {
      database.prepare("UPDATE schedule_control_schema SET version = 6 WHERE singleton = 1 AND version = 5").run();
    }
    schema = { version: 6 };
  }
  if (schema?.version === 6) {
    const controlColumns = new Set(
      database.prepare("PRAGMA table_info(schedule_controls)").all().map((column) => column.name),
    );
    const intentColumns = new Set(
      database.prepare("PRAGMA table_info(schedule_run_intents)").all().map((column) => column.name),
    );
    const controlSnapshotColumns = [
      controlColumns.has("activation_snapshot_id"),
      controlColumns.has("activation_snapshot_digest"),
    ];
    const intentSnapshotColumns = [
      intentColumns.has("activation_snapshot_id"),
      intentColumns.has("activation_snapshot_digest"),
    ];
    if (controlSnapshotColumns.filter(Boolean).length === 1 || intentSnapshotColumns.filter(Boolean).length === 1) {
      throw new TypeError("incomplete schedule control SQLite v7 migration");
    }
    const migrationStatements = [
      ...(controlSnapshotColumns[0] ? [] : [
        "ALTER TABLE schedule_controls ADD COLUMN activation_snapshot_id TEXT",
        "ALTER TABLE schedule_controls ADD COLUMN activation_snapshot_digest TEXT",
      ]),
      ...(intentSnapshotColumns[0] ? [] : [
        "ALTER TABLE schedule_run_intents ADD COLUMN activation_snapshot_id TEXT",
        "ALTER TABLE schedule_run_intents ADD COLUMN activation_snapshot_digest TEXT",
      ]),
    ];
    database.exec(`
        BEGIN IMMEDIATE;
        ${migrationStatements.map((statement) => `${statement};`).join("\n        ")}
        UPDATE schedule_controls
          SET activation_state = 'paused',
              scanner_fencing_token = scanner_fencing_token + 1,
              scanner_lease_id = NULL,
              scanner_owner_digest = NULL,
              scanner_lease_expires_at = NULL,
              next_scan_at = NULL
          WHERE activation_state = 'active';
        UPDATE schedule_run_intents
          SET intent_version = intent_version + 1,
              intent_state = 'reconcile_required',
              last_error_code = 'schedule_control_activation_snapshot_missing'
          WHERE intent_state IN ('prepared', 'submitted');
        UPDATE schedule_run_executions
          SET execution_version = execution_version + 1,
              execution_state = 'reconcile_blocked',
              last_error_code = 'schedule_control_activation_snapshot_missing',
              fencing_token = fencing_token + 1,
              lease_id = NULL,
              owner_digest = NULL,
              lease_expires_at = NULL,
              task_lease_expires_at = NULL,
              reconcile_blocked_at = COALESCE(reconcile_blocked_at, updated_at)
          WHERE execution_state IN ('active', 'cancel_requested');
        UPDATE schedule_control_schema SET version = 7 WHERE singleton = 1;
        COMMIT;
      `);
    schema = { version: 7 };
  }
  if (schema?.version === 7) {
    const acceptanceTables = database.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name IN (
        'schedule_business_owner_acceptance_heads',
        'schedule_business_owner_acceptance_revisions'
      )
    `).all();
    if (acceptanceTables.length !== 0) {
      throw new TypeError("unsafe preexisting schedule control SQLite v8 acceptance schema");
    }
    database.exec(`
      BEGIN IMMEDIATE;
      ${BUSINESS_OWNER_ACCEPTANCE_SCHEMA_SQL}
      UPDATE schedule_control_schema SET version = 8 WHERE singleton = 1;
      COMMIT;
    `);
    schema = { version: 8 };
  }
  if (schema?.version === 8) {
    validateBusinessOwnerAcceptanceSchema(database);
    const preexisting = database.prepare(`
      SELECT type FROM sqlite_master WHERE name = 'schedule_run_result_receipts'
    `).get();
    if (preexisting) throw new TypeError("unsafe preexisting schedule control SQLite v9 result receipt schema");
    database.exec(`
      BEGIN IMMEDIATE;
      ${RUN_RESULT_RECEIPT_SCHEMA_SQL}
      UPDATE schedule_control_schema SET version = 9 WHERE singleton = 1 AND version = 8;
      COMMIT;
    `);
    schema = { version: 9 };
  }
  if (schema?.version === 9) {
    validateBusinessOwnerAcceptanceSchema(database);
    validateRunResultReceiptSchema(database);
    const executionColumns = new Set(
      database.prepare("PRAGMA table_info(schedule_run_executions)").all().map((column) => column.name),
    );
    const resultReceiptColumns = [
      "result_receipt_requirement",
      "result_receipt_digest",
      "canonical_terminal_evidence_digest",
    ];
    const presentColumns = resultReceiptColumns.filter((column) => executionColumns.has(column));
    if (presentColumns.length === 0) {
      database.exec(`
        BEGIN IMMEDIATE;
        ALTER TABLE schedule_run_executions
          ADD COLUMN result_receipt_requirement TEXT NOT NULL DEFAULT 'legacy_unknown'
            CHECK (result_receipt_requirement IN ('required', 'legacy_unknown', 'legacy_not_required'));
        ALTER TABLE schedule_run_executions ADD COLUMN result_receipt_digest TEXT;
        ALTER TABLE schedule_run_executions ADD COLUMN canonical_terminal_evidence_digest TEXT;
        UPDATE schedule_run_executions
          SET result_receipt_requirement = 'legacy_not_required'
          WHERE execution_state IN ('released', 'skipped_admission');
        UPDATE schedule_control_schema SET version = 10 WHERE singleton = 1 AND version = 9;
        COMMIT;
      `);
    } else {
      throw new TypeError("unsafe preexisting schedule control SQLite v10 result receipt requirement schema");
    }
    schema = { version: 10 };
  }
  if (schema?.version === 10) {
    const revisionColumns = new Set(
      database.prepare("PRAGMA table_info(schedule_business_owner_acceptance_revisions)")
        .all().map((column) => column.name),
    );
    if (revisionColumns.has("acceptance_contract_version")) {
      throw new TypeError("unsafe preexisting schedule control SQLite v11 acceptance contract schema");
    }
    validateBusinessOwnerAcceptanceSchema(database);
    database.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE schedule_business_owner_acceptance_revisions
        ADD COLUMN acceptance_contract_version TEXT NOT NULL
          DEFAULT '${SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION}'
          CHECK (acceptance_contract_version IN (
            '${SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION}',
            '${SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION_V2}'
          ));
      UPDATE schedule_control_schema SET version = 11 WHERE singleton = 1 AND version = 10;
      COMMIT;
    `);
    schema = { version: 11 };
  }
  if (schema?.version === 11) {
    const snapshotColumns = new Set(
      database.prepare("PRAGMA table_info(schedule_activation_snapshots)").all().map((column) => column.name),
    );
    const v12Columns = [
      "snapshot_contract_version", "acceptance_candidate_digest", "acceptance_revision_digest",
      "acceptance_proof_digest", "processing_authority_digest",
    ];
    if (v12Columns.some((column) => snapshotColumns.has(column))) {
      throw new TypeError("unsafe preexisting schedule control SQLite v12 activation snapshot schema");
    }
    validateActivationSnapshotSchema(database, { contractVersioned: false });
    database.exec(`
      BEGIN IMMEDIATE;
      UPDATE schedule_controls
        SET control_version = control_version + 1,
            activation_state = 'paused',
            scanner_fencing_token = scanner_fencing_token + 1,
            scanner_lease_id = NULL,
            scanner_owner_digest = NULL,
            scanner_lease_expires_at = NULL,
            next_scan_at = NULL,
            updated_at = COALESCE(updated_at, activated_at)
        WHERE activation_state = 'active';
      UPDATE schedule_run_intents
        SET intent_version = intent_version + 1,
            intent_state = 'reconcile_required',
            last_error_code = 'schedule_control_activation_snapshot_v2_required',
            reconciled_at = COALESCE(reconciled_at, updated_at),
            updated_at = COALESCE(updated_at, prepared_at)
        WHERE intent_state IN ('prepared', 'submitted');
      UPDATE schedule_run_executions
        SET execution_version = execution_version + 1,
            execution_state = 'reconcile_blocked',
            last_error_code = 'schedule_control_activation_snapshot_v2_required',
            fencing_token = fencing_token + 1,
            lease_id = NULL,
            owner_digest = NULL,
            lease_expires_at = NULL,
            task_lease_expires_at = NULL,
            reconcile_blocked_at = COALESCE(reconcile_blocked_at, updated_at)
        WHERE execution_state IN ('active', 'cancel_requested');
      DROP INDEX schedule_activation_snapshots_lookup_idx;
      ALTER TABLE schedule_activation_snapshots RENAME TO schedule_activation_snapshots_v11;
      ${ACTIVATION_SNAPSHOT_SCHEMA_V12_SQL}
      INSERT INTO schedule_activation_snapshots (
        snapshot_id, snapshot_version, snapshot_digest,
        tenant_scope, employee_id, schedule_id, activation_version,
        registration_version, schedule_version, snapshot_json, created_at,
        snapshot_contract_version, acceptance_candidate_digest,
        acceptance_revision_digest, acceptance_proof_digest, processing_authority_digest
      )
      SELECT
        snapshot_id, snapshot_version, snapshot_digest,
        tenant_scope, employee_id, schedule_id, activation_version,
        registration_version, schedule_version, snapshot_json, created_at,
        '${SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION}', NULL, NULL, NULL, NULL
      FROM schedule_activation_snapshots_v11;
      DROP TABLE schedule_activation_snapshots_v11;
      UPDATE schedule_control_schema SET version = 12 WHERE singleton = 1 AND version = 11;
      COMMIT;
    `);
    schema = { version: 12 };
  }
  if (schema?.version === 12) {
    validateActivationSnapshotSchema(database, { contractVersioned: true, agentProfile: false });
    if (database.prepare("SELECT name FROM sqlite_master WHERE name = 'schedule_activation_snapshots_v12'").get()) {
      throw new TypeError("unsafe preexisting schedule control SQLite v13 migration table");
    }
    transaction(database, () => {
      database.exec(`
        DROP INDEX schedule_activation_snapshots_lookup_idx;
        ALTER TABLE schedule_activation_snapshots RENAME TO schedule_activation_snapshots_v12;
        ${ACTIVATION_SNAPSHOT_SCHEMA_V13_SQL}
        INSERT INTO schedule_activation_snapshots SELECT * FROM schedule_activation_snapshots_v12;
        DROP TABLE schedule_activation_snapshots_v12;
        UPDATE schedule_control_schema SET version = 13 WHERE singleton = 1 AND version = 12;
      `);
      validateActivationSnapshotSchema(database, { contractVersioned: true, agentProfile: true });
      if (database.prepare("PRAGMA foreign_key_check").all().length) {
        throw new TypeError("schedule control SQLite v13 foreign key check failed");
      }
    });
    schema = { version: 13 };
  }
  if (schema?.version === 13) {
    if (database.prepare("SELECT 1 FROM sqlite_master WHERE name='schedule_run_configurations'").get()) {
      throw new TypeError("unsafe preexisting schedule control SQLite v14 configuration table");
    }
    transaction(database, () => {
      database.exec(SCHEDULE_RUN_CONFIGURATION_TABLE_SQL);
      database.exec("UPDATE schedule_control_schema SET version=14 WHERE singleton=1 AND version=13");
    });
    schema = { version: 14 };
  }
  if (schema?.version === 14) {
    const columns = database.prepare("PRAGMA table_info(schedule_run_intents)").all();
    if (columns.some(c => c.name === "manual_request_digest")) throw new TypeError("unsafe preexisting schedule manual schema");
    const sql = database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='schedule_run_intents'").get().sql;
    const indexes = database.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='schedule_run_intents' AND sql IS NOT NULL").all();
    const updated = sql.replace(/scanner_fencing_token INTEGER NOT NULL CHECK \(scanner_fencing_token > 0\)/, "scanner_fencing_token INTEGER CHECK (scanner_fencing_token > 0)")
      .replace("UNIQUE (tenant_scope, employee_id, schedule_id, scheduled_for)", "manual_request_digest TEXT, CHECK ((manual_request_digest IS NULL AND scanner_fencing_token IS NOT NULL) OR (manual_request_digest IS NOT NULL AND scanner_fencing_token IS NULL))");
    if (updated === sql || updated.includes("UNIQUE (tenant_scope, employee_id, schedule_id, scheduled_for)")) throw new TypeError("unsupported schedule intent migration shape");
    transaction(database, () => {
      database.exec("ALTER TABLE schedule_run_intents RENAME TO schedule_run_intents_v14");
      database.exec(updated);
      const names = columns.map(c => c.name).join(",");
      database.exec(`INSERT INTO schedule_run_intents (${names}) SELECT ${names} FROM schedule_run_intents_v14`);
      database.exec("DROP TABLE schedule_run_intents_v14");
      for (const index of indexes) database.exec(index.sql);
      database.exec("CREATE UNIQUE INDEX schedule_run_intents_cron_idx ON schedule_run_intents (tenant_scope,employee_id,schedule_id,scheduled_for) WHERE manual_request_digest IS NULL");
      database.exec("CREATE UNIQUE INDEX schedule_run_intents_manual_idx ON schedule_run_intents (tenant_scope,employee_id,schedule_id,manual_request_digest) WHERE manual_request_digest IS NOT NULL");
      database.exec("UPDATE schedule_control_schema SET version=15 WHERE singleton=1 AND version=14");
    });
    schema = { version: 15 };
  }
  if (schema?.version !== SCHEMA_VERSION) throw new TypeError("unsupported schedule control SQLite schema version");
  if (normalizeSchemaSql(database.prepare("SELECT sql FROM sqlite_master WHERE name='schedule_run_configurations'").get()?.sql) !==
    normalizeSchemaSql(SCHEDULE_RUN_CONFIGURATION_TABLE_SQL)) throw new TypeError("incomplete schedule control SQLite v14 configuration table");
  if (database.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND tbl_name='schedule_run_configurations'").get()) {
    throw new TypeError("unexpected schedule run configuration trigger");
  }
  const currentRunExecutionColumns = new Set(
    database.prepare("PRAGMA table_info(schedule_run_executions)").all().map((column) => column.name),
  );
  if (!currentRunExecutionColumns.has("task_lease_expires_at")) {
    throw new TypeError("incomplete schedule control SQLite v6 migration");
  }
  const resultReceiptColumns = [
    "result_receipt_requirement",
    "result_receipt_digest",
    "canonical_terminal_evidence_digest",
  ];
  if (!resultReceiptColumns.every((column) => currentRunExecutionColumns.has(column))) {
    throw new TypeError("incomplete schedule control SQLite v10 migration");
  }
  const executionTableSql = normalizeSchemaSql(database.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'schedule_run_executions'
  `).get()?.sql).toLowerCase();
  if (!/check \( ?result_receipt_requirement in \('required', 'legacy_unknown', 'legacy_not_required'\) ?\)/
    .test(executionTableSql)) {
    throw new TypeError("incomplete schedule control SQLite v10 migration");
  }
  const currentControlColumns = new Set(
    database.prepare("PRAGMA table_info(schedule_controls)").all().map((column) => column.name),
  );
  const currentIntentColumns = new Set(
    database.prepare("PRAGMA table_info(schedule_run_intents)").all().map((column) => column.name),
  );
  if (!currentControlColumns.has("activation_snapshot_id") ||
    !currentControlColumns.has("activation_snapshot_digest") ||
    !currentIntentColumns.has("activation_snapshot_id") ||
    !currentIntentColumns.has("activation_snapshot_digest")) {
    throw new TypeError("incomplete schedule control SQLite v7 migration");
  }
  validateBusinessOwnerAcceptanceSchema(database, { includeContractVersion: true });
  validateActivationSnapshotSchema(database, { contractVersioned: true });
  validateRunResultReceiptSchema(database);
  database.exec(`
    CREATE INDEX IF NOT EXISTS schedule_cancel_outbox_reconcile_idx
      ON schedule_cancel_outbox (tenant_scope, reconcile_state, updated_at);
  `);
}

function validateRunResultReceiptSchema(database) {
  const table = database.prepare(`
    SELECT type, sql FROM sqlite_master WHERE name = 'schedule_run_result_receipts'
  `).get();
  const expectedSql = RUN_RESULT_RECEIPT_SCHEMA_SQL.match(
    /CREATE TABLE schedule_run_result_receipts \([\s\S]*?\n  \);/,
  )?.[0];
  if (table?.type !== "table" || normalizeSchemaSql(table.sql) !== normalizeSchemaSql(expectedSql)) {
    throw new TypeError("incomplete schedule control SQLite v9 migration");
  }
  const columns = database.prepare("PRAGMA table_info(schedule_run_result_receipts)").all().map((column) => [
    column.name,
    String(column.type || "").toUpperCase(),
    column.notnull,
    column.pk,
  ]);
  const expectedColumns = [
    ["tenant_scope", "TEXT", 1, 1],
    ["run_id", "TEXT", 1, 2],
    ["employee_id", "TEXT", 1, 0],
    ["schedule_id", "TEXT", 1, 0],
    ["receipt_version", "INTEGER", 1, 0],
    ["result_receipt_digest", "TEXT", 1, 0],
    ["base_intent_version", "INTEGER", 1, 0],
    ["base_execution_version", "INTEGER", 1, 0],
    ["execution_task_id", "TEXT", 1, 0],
    ["activation_snapshot_id", "TEXT", 1, 0],
    ["activation_snapshot_digest", "TEXT", 1, 0],
    ["lease_id", "TEXT", 1, 0],
    ["owner_digest", "TEXT", 1, 0],
    ["fencing_token", "INTEGER", 1, 0],
    ["task_lease_id", "TEXT", 1, 0],
    ["task_owner_digest", "TEXT", 1, 0],
    ["task_fencing_token", "INTEGER", 1, 0],
    ["lease_binding_digest", "TEXT", 1, 0],
    ["operation_receipt_evidence_digest", "TEXT", 1, 0],
    ["receipt_effect_state", "TEXT", 1, 0],
    ["outcome", "TEXT", 1, 0],
    ["result_evidence_digest", "TEXT", 0, 0],
    ["recorded_at", "TEXT", 1, 0],
  ];
  if (!isDeepStrictEqual(columns, expectedColumns)) {
    throw new TypeError("incomplete schedule control SQLite v9 migration");
  }
  const indexes = database.prepare("PRAGMA index_list(schedule_run_result_receipts)").all().map((index) => ({
    origin: index.origin,
    unique: index.unique,
    columns: database.prepare(`PRAGMA index_info(${index.name})`).all()
      .sort((left, right) => left.seqno - right.seqno)
      .map((column) => column.name),
  })).toSorted((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  const expectedIndexes = [
    { origin: "pk", unique: 1, columns: ["tenant_scope", "run_id"] },
    { origin: "u", unique: 1, columns: ["tenant_scope", "execution_task_id"] },
    { origin: "u", unique: 1, columns: ["tenant_scope", "result_receipt_digest"] },
  ].toSorted((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  const triggers = database.prepare(`
    SELECT count(*) AS count FROM sqlite_master
    WHERE type = 'trigger' AND tbl_name = 'schedule_run_result_receipts'
  `).get().count;
  if (!isDeepStrictEqual(indexes, expectedIndexes) || triggers !== 0) {
    throw new TypeError("incomplete schedule control SQLite v9 migration");
  }
}

function validateActivationSnapshotSchema(database, { contractVersioned, agentProfile = true }) {
  const table = database.prepare(`
    SELECT type, sql FROM sqlite_master WHERE name = 'schedule_activation_snapshots'
  `).get();
  if (table?.type !== "table") throw new TypeError("incomplete schedule control SQLite activation snapshot schema");
  const actualColumns = database.prepare("PRAGMA table_info(schedule_activation_snapshots)").all().map((column) => [
    column.name,
    String(column.type || "").toUpperCase(),
    column.notnull,
    column.pk,
  ]);
  const expectedColumns = [
    ["snapshot_id", "TEXT", 0, 1],
    ["snapshot_version", "INTEGER", 1, 0],
    ["snapshot_digest", "TEXT", 1, 0],
    ["tenant_scope", "TEXT", 1, 0],
    ["employee_id", "TEXT", 1, 0],
    ["schedule_id", "TEXT", 1, 0],
    ["activation_version", "INTEGER", 1, 0],
    ["registration_version", "INTEGER", 1, 0],
    ["schedule_version", "TEXT", 1, 0],
    ["snapshot_json", "TEXT", 1, 0],
    ["created_at", "TEXT", 1, 0],
    ...(contractVersioned ? [
      ["snapshot_contract_version", "TEXT", 1, 0],
      ["acceptance_candidate_digest", "TEXT", 0, 0],
      ["acceptance_revision_digest", "TEXT", 0, 0],
      ["acceptance_proof_digest", "TEXT", 0, 0],
      ["processing_authority_digest", "TEXT", 0, 0],
    ] : []),
  ];
  if (!isDeepStrictEqual(actualColumns, expectedColumns)) {
    throw new TypeError("incomplete schedule control SQLite activation snapshot schema");
  }
  if (contractVersioned) {
    const expectedTableSql = (agentProfile ? ACTIVATION_SNAPSHOT_SCHEMA_V13_SQL : ACTIVATION_SNAPSHOT_SCHEMA_V12_SQL).match(
      /CREATE TABLE schedule_activation_snapshots \([\s\S]*?\n  \);/,
    )?.[0];
    if (normalizeSchemaSql(table.sql) !== normalizeSchemaSql(expectedTableSql)) {
      throw new TypeError("incomplete schedule control SQLite v12 activation snapshot schema");
    }
  }
  const indexes = database.prepare("PRAGMA index_list(schedule_activation_snapshots)").all().map((index) => ({
    origin: index.origin,
    unique: index.unique,
    columns: database.prepare(`PRAGMA index_info(${index.name})`).all()
      .sort((left, right) => left.seqno - right.seqno)
      .map((column) => column.name),
  })).toSorted((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  const expectedIndexes = [
    { origin: "c", unique: 0, columns: ["tenant_scope", "employee_id", "schedule_id", "activation_version"] },
    { origin: "pk", unique: 1, columns: ["snapshot_id"] },
    { origin: "u", unique: 1, columns: ["tenant_scope", "employee_id", "schedule_id", "activation_version"] },
  ].toSorted((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  const triggers = database.prepare(`
    SELECT count(*) AS count FROM sqlite_master
    WHERE type = 'trigger' AND tbl_name = 'schedule_activation_snapshots'
  `).get().count;
  if (!isDeepStrictEqual(indexes, expectedIndexes) || triggers !== 0) {
    throw new TypeError("incomplete schedule control SQLite activation snapshot schema");
  }
}

function normalizeSchemaSql(value) {
  return String(value || "").replace(/\s+/g, " ").replace(/;$/, "").trim();
}

function validateBusinessOwnerAcceptanceSchema(database, { includeContractVersion = false } = {}) {
  requireExactAcceptanceTable(database, "schedule_business_owner_acceptance_heads", [
    ["tenant_scope", "TEXT", 1, 1],
    ["employee_id", "TEXT", 1, 2],
    ["schedule_id", "TEXT", 1, 3],
    ["acceptance_version", "INTEGER", 1, 0],
    ["revision_digest", "TEXT", 1, 0],
    ["updated_at", "TEXT", 1, 0],
  ]);
  requireExactAcceptanceTable(database, "schedule_business_owner_acceptance_revisions", [
    ["tenant_scope", "TEXT", 1, 1],
    ["employee_id", "TEXT", 1, 2],
    ["schedule_id", "TEXT", 1, 3],
    ["acceptance_version", "INTEGER", 1, 4],
    ["revision_digest", "TEXT", 1, 0],
    ["previous_revision_digest", "TEXT", 0, 0],
    ["decision", "TEXT", 1, 0],
    ["candidate_digest", "TEXT", 1, 0],
    ["revision_json", "TEXT", 1, 0],
    ["decided_at", "TEXT", 1, 0],
    ...(includeContractVersion ? [["acceptance_contract_version", "TEXT", 1, 0]] : []),
  ]);
  if (includeContractVersion) {
    const contractColumn = database.prepare("PRAGMA table_info(schedule_business_owner_acceptance_revisions)")
      .all().find((column) => column.name === "acceptance_contract_version");
    const tableSql = normalizeSchemaSql(database.prepare(`
      SELECT sql FROM sqlite_master
      WHERE type = 'table' AND name = 'schedule_business_owner_acceptance_revisions'
    `).get()?.sql);
    const expectedCheck = normalizeSchemaSql(`CHECK (acceptance_contract_version IN (
      '${SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION}',
      '${SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION_V2}'
    ))`);
    if (contractColumn?.dflt_value !== `'${SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION}'` ||
      !tableSql.includes(expectedCheck)) {
      throw new TypeError("incomplete schedule control SQLite v11 acceptance contract migration");
    }
  }
  requireExactAcceptanceIndexes(database, "schedule_business_owner_acceptance_heads", [
    { origin: "pk", unique: 1, columns: ["tenant_scope", "employee_id", "schedule_id"] },
  ]);
  requireExactAcceptanceIndexes(database, "schedule_business_owner_acceptance_revisions", [
    {
      name: "schedule_business_owner_acceptance_history_idx",
      origin: "c",
      unique: 0,
      columns: ["tenant_scope", "employee_id", "schedule_id", "acceptance_version"],
      descending: [false, false, false, true],
    },
    { origin: "u", unique: 1, columns: ["tenant_scope", "revision_digest"] },
    {
      origin: "pk",
      unique: 1,
      columns: ["tenant_scope", "employee_id", "schedule_id", "acceptance_version"],
    },
  ]);
}

function requireExactAcceptanceTable(database, tableName, expectedColumns) {
  const table = database.prepare("SELECT type FROM sqlite_master WHERE name = ?").get(tableName);
  if (table?.type !== "table") throw new TypeError("incomplete schedule control SQLite v8 migration");
  const actual = database.prepare(`PRAGMA table_info(${tableName})`).all().map((column) => [
    column.name,
    String(column.type || "").toUpperCase(),
    column.notnull,
    column.pk,
  ]);
  if (!isDeepStrictEqual(actual, expectedColumns)) {
    throw new TypeError("incomplete schedule control SQLite v8 migration");
  }
}

function requireExactAcceptanceIndexes(database, tableName, expectedIndexes) {
  const actualIndexes = database.prepare(`PRAGMA index_list(${tableName})`).all().map((index) => {
    const columns = database.prepare(`PRAGMA index_info(${index.name})`).all()
      .sort((left, right) => left.seqno - right.seqno)
      .map((column) => column.name);
    const descending = database.prepare(`PRAGMA index_xinfo(${index.name})`).all()
      .filter((column) => column.key === 1)
      .sort((left, right) => left.seqno - right.seqno)
      .map((column) => column.desc === 1);
    return {
      ...(index.origin === "c" ? { name: index.name } : {}),
      origin: index.origin,
      unique: index.unique,
      columns,
      ...(index.origin === "c" ? { descending } : {}),
    };
  });
  const sortIndexes = (indexes) => indexes.toSorted((left, right) =>
    `${left.origin}:${left.name || ""}`.localeCompare(`${right.origin}:${right.name || ""}`));
  if (!isDeepStrictEqual(sortIndexes(actualIndexes), sortIndexes(expectedIndexes))) {
    throw new TypeError("incomplete schedule control SQLite v8 migration");
  }
}


export { initializeDatabase };
