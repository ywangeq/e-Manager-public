import { AGENT_RUNTIME_EVIDENCE_CONTRACT_VERSION } from "./runtime-task-evidence-contract-v1.mjs";
import { ARTIFACT_REF_CONTRACT_VERSION } from "./artifact-ref-contract-v1.mjs";
import { REUSABLE_ARTIFACT_GRANT_CONTRACT_VERSION } from "./reusable-artifact-grant-contract-v1.mjs";
import { DEFAULT_PROVIDER_DIAGNOSTIC } from "./provider-errors.mjs";

const PROVIDER_ATTEMPT_SCHEMA_SQL = `
  CREATE TABLE execution_provider_attempt_receipts (
    tenant_scope TEXT NOT NULL,
    task_id TEXT NOT NULL,
    execution_scope_id TEXT NOT NULL,
    purpose TEXT NOT NULL,
    provider_request_id TEXT NOT NULL,
    request_digest TEXT NOT NULL,
    provider_binding_digest TEXT NOT NULL,
    input_digest TEXT NOT NULL,
    recovery_mode TEXT NOT NULL CHECK (recovery_mode IN ('none', 'remote_idempotency', 'status_query')),
    contract_version TEXT NOT NULL CHECK (contract_version = 'provider-attempt-receipt.v1'),
    attempt_number INTEGER NOT NULL CHECK (attempt_number = 1),
    status TEXT NOT NULL CHECK (status IN ('dispatch_prepared', 'response_recorded', 'definitive_failed', 'unknown')),
    fencing_token INTEGER NOT NULL CHECK (fencing_token > 0),
    ownership_digest TEXT NOT NULL,
    safe_result_code TEXT,
    ingest_ref TEXT,
    ingest_evidence_digest TEXT,
    attempt_evidence_digest TEXT NOT NULL,
    receipt_evidence_digest TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT,
    PRIMARY KEY (tenant_scope, task_id),
    UNIQUE (tenant_scope, provider_request_id),
    FOREIGN KEY (tenant_scope, task_id) REFERENCES execution_tasks (tenant_scope, task_id) ON DELETE CASCADE,
    CHECK (
      (status = 'dispatch_prepared' AND safe_result_code IS NULL AND ingest_ref IS NULL
        AND ingest_evidence_digest IS NULL AND finished_at IS NULL)
      OR
      (status = 'response_recorded' AND safe_result_code IS NOT NULL AND ingest_ref IS NOT NULL
        AND ingest_evidence_digest IS NOT NULL AND finished_at IS NOT NULL)
      OR
      (status IN ('definitive_failed', 'unknown') AND safe_result_code IS NOT NULL AND ingest_ref IS NULL
        AND ingest_evidence_digest IS NULL AND finished_at IS NOT NULL)
    )
  );
  CREATE INDEX execution_provider_attempt_receipts_status_idx
    ON execution_provider_attempt_receipts (tenant_scope, status, updated_at);
`;
const DESKTOP_SANDBOX_DISPATCH_ATTEMPT_SCHEMA_V21_SQL = `
  CREATE TABLE IF NOT EXISTS execution_desktop_sandbox_dispatch_attempts (
    tenant_scope TEXT NOT NULL,
    task_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    contract_version TEXT NOT NULL CHECK (contract_version = 'desktop-sandbox-dispatch-attempt.v1'),
    device_session_digest TEXT NOT NULL CHECK (
      length(device_session_digest) = 64 AND device_session_digest NOT GLOB '*[^a-f0-9]*'
    ),
    profile_digest TEXT NOT NULL CHECK (
      length(profile_digest) = 71 AND profile_digest GLOB 'sha256:*' AND
      substr(profile_digest, 8) NOT GLOB '*[^a-f0-9]*'
    ),
    operation_digest TEXT NOT NULL CHECK (
      length(operation_digest) = 64 AND operation_digest NOT GLOB '*[^a-f0-9]*'
    ),
    task_input_digest TEXT NOT NULL CHECK (
      length(task_input_digest) = 64 AND task_input_digest NOT GLOB '*[^a-f0-9]*'
    ),
    workspace_input_digest TEXT NOT NULL CHECK (
      length(workspace_input_digest) = 64 AND workspace_input_digest NOT GLOB '*[^a-f0-9]*'
    ),
    attempt_lease_fence_digest TEXT NOT NULL CHECK (
      length(attempt_lease_fence_digest) = 64 AND attempt_lease_fence_digest NOT GLOB '*[^a-f0-9]*'
    ),
    attempt_lease_fencing_token INTEGER NOT NULL CHECK (attempt_lease_fencing_token > 0),
    status TEXT NOT NULL CHECK (status IN (
      'eligible', 'prepared', 'accepted', 'running', 'completed', 'failed', 'rejected', 'timed_out', 'canceled', 'unknown'
    )),
    transition_lease_fence_digest TEXT NOT NULL CHECK (
      length(transition_lease_fence_digest) = 64 AND transition_lease_fence_digest NOT GLOB '*[^a-f0-9]*'
    ),
    transition_lease_fencing_token INTEGER NOT NULL CHECK (transition_lease_fencing_token > 0),
    state_evidence_digest TEXT NOT NULL CHECK (
      length(state_evidence_digest) = 64 AND state_evidence_digest NOT GLOB '*[^a-f0-9]*'
    ),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (tenant_scope, attempt_id),
    UNIQUE (tenant_scope, task_id, operation_digest),
    FOREIGN KEY (tenant_scope, task_id) REFERENCES execution_tasks (tenant_scope, task_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS execution_desktop_sandbox_dispatch_attempts_task_idx
    ON execution_desktop_sandbox_dispatch_attempts (tenant_scope, task_id, updated_at, attempt_id);
  CREATE INDEX IF NOT EXISTS execution_desktop_sandbox_dispatch_attempts_device_idx
    ON execution_desktop_sandbox_dispatch_attempts (tenant_scope, device_session_digest, status, expires_at, updated_at);
`;
const RUNTIME_EVIDENCE_SCHEMA_SQL = `
  CREATE TABLE execution_task_runtime_evidence (
    tenant_scope TEXT NOT NULL,
    task_id TEXT NOT NULL,
    contract_version TEXT NOT NULL CHECK (contract_version = '${AGENT_RUNTIME_EVIDENCE_CONTRACT_VERSION}'),
    status TEXT NOT NULL CHECK (status IN (
      'model_request_started', 'model_response_received', 'model_request_failed',
      'tool_call_started', 'tool_call_completed'
    )),
    real_model_requested INTEGER NOT NULL CHECK (real_model_requested = 1),
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    reasoning_effort TEXT NOT NULL,
    adapter TEXT NOT NULL,
    request_count INTEGER NOT NULL CHECK (request_count >= 1),
    tool_call_count INTEGER NOT NULL CHECK (tool_call_count >= 0),
    tool_calls_json TEXT NOT NULL,
    input_tokens INTEGER CHECK (input_tokens IS NULL OR input_tokens >= 0),
    output_tokens INTEGER CHECK (output_tokens IS NULL OR output_tokens >= 0),
    total_tokens INTEGER CHECK (total_tokens IS NULL OR total_tokens >= 0),
    blocked_reason TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_scope, task_id),
    FOREIGN KEY (tenant_scope, task_id) REFERENCES execution_tasks (tenant_scope, task_id) ON DELETE CASCADE
  );
`;
const DEFAULT_PROVIDER_DIAGNOSTIC_JSON = JSON.stringify(DEFAULT_PROVIDER_DIAGNOSTIC);
const RUNTIME_EVIDENCE_PROVIDER_DIAGNOSTIC_COLUMN_SQL =
  `provider_diagnostic_json TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER_DIAGNOSTIC_JSON}'`;
const RUNTIME_EVIDENCE_REQUEST_METRICS_COLUMN_SQL =
  "request_metrics_json TEXT NOT NULL DEFAULT '[]'";
const RUNTIME_ACTIVITY_SCHEMA_V12_SQL = `
  CREATE TABLE execution_task_runtime_activities (
    tenant_scope TEXT NOT NULL,
    task_id TEXT NOT NULL,
    activity_id TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK (sequence > 0 AND sequence <= 10000),
    contract_version TEXT NOT NULL CHECK (contract_version = 'runtime-safe-activity.v1'),
    kind TEXT NOT NULL CHECK (kind IN ('tool', 'skill')),
    subject_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    action_code TEXT NOT NULL,
    operation_code TEXT,
    status TEXT NOT NULL CHECK (status IN (
      'started', 'completed', 'blocked', 'failed', 'rejected', 'target_rejected'
    )),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_scope, task_id, activity_id),
    UNIQUE (tenant_scope, task_id, sequence),
    FOREIGN KEY (tenant_scope, task_id) REFERENCES execution_tasks (tenant_scope, task_id) ON DELETE CASCADE
  );
  CREATE INDEX execution_task_runtime_activities_order_idx
    ON execution_task_runtime_activities (tenant_scope, task_id, sequence);
`;
const ARTIFACT_SCHEMA_SQL = `
  CREATE TABLE execution_artifact_objects (
    tenant_scope TEXT NOT NULL,
    sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    created_at TEXT NOT NULL,
    PRIMARY KEY (tenant_scope, sha256)
  );
  CREATE TABLE execution_task_artifacts (
    tenant_scope TEXT NOT NULL,
    task_id TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    contract_version TEXT NOT NULL CHECK (contract_version = '${ARTIFACT_REF_CONTRACT_VERSION}'),
    employee_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
    object_sha256 TEXT NOT NULL CHECK (length(object_sha256) = 64 AND object_sha256 NOT GLOB '*[^a-f0-9]*'),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    visibility_scope TEXT NOT NULL CHECK (visibility_scope = 'task_submitter'),
    PRIMARY KEY (tenant_scope, artifact_id),
    UNIQUE (tenant_scope, task_id, artifact_id),
    FOREIGN KEY (tenant_scope, task_id) REFERENCES execution_tasks (tenant_scope, task_id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_scope, object_sha256) REFERENCES execution_artifact_objects (tenant_scope, sha256),
    CHECK (sha256 = object_sha256)
  );
  CREATE INDEX execution_task_artifacts_task_idx
    ON execution_task_artifacts (tenant_scope, task_id, created_at, artifact_id);
  CREATE INDEX execution_task_artifacts_expiry_idx
    ON execution_task_artifacts (tenant_scope, expires_at);
`;
const REUSABLE_ARTIFACT_GRANT_SCHEMA_SQL = `
  CREATE TABLE execution_reusable_artifact_grants (
    tenant_scope TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    contract_version TEXT NOT NULL CHECK (contract_version = '${REUSABLE_ARTIFACT_GRANT_CONTRACT_VERSION}'),
    actor_issuer TEXT NOT NULL,
    actor_subject_digest TEXT NOT NULL CHECK (
      length(actor_subject_digest) = 64 AND actor_subject_digest NOT GLOB '*[^a-f0-9]*'
    ),
    scope_type TEXT NOT NULL CHECK (scope_type = 'personal'),
    source_task_id TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (tenant_scope, grant_id),
    UNIQUE (tenant_scope, actor_issuer, actor_subject_digest, artifact_id),
    FOREIGN KEY (tenant_scope, source_task_id, artifact_id)
      REFERENCES execution_task_artifacts (tenant_scope, task_id, artifact_id)
  );
  CREATE INDEX execution_reusable_artifact_grants_actor_idx
    ON execution_reusable_artifact_grants (
      tenant_scope, actor_issuer, actor_subject_digest, expires_at, created_at, grant_id
    );
`;
const ARTIFACT_RETENTION_SCHEMA_V11_SQL = `
  CREATE TABLE execution_artifact_ref_retirements (
    tenant_scope TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    contract_version TEXT NOT NULL CHECK (contract_version = 'artifact-ref-retirement.v1'),
    retired_at TEXT NOT NULL,
    reason_code TEXT NOT NULL CHECK (reason_code = 'ttl_expired'),
    PRIMARY KEY (tenant_scope, artifact_id),
    FOREIGN KEY (tenant_scope, artifact_id)
      REFERENCES execution_task_artifacts (tenant_scope, artifact_id)
  );
  CREATE INDEX execution_artifact_ref_retirements_time_idx
    ON execution_artifact_ref_retirements (tenant_scope, retired_at, artifact_id);
  CREATE TABLE execution_artifact_object_lifecycle (
    tenant_scope TEXT NOT NULL,
    object_sha256 TEXT NOT NULL CHECK (
      length(object_sha256) = 64 AND object_sha256 NOT GLOB '*[^a-f0-9]*'
    ),
    contract_version TEXT NOT NULL CHECK (contract_version = 'artifact-object-lifecycle.v1'),
    state TEXT NOT NULL CHECK (state IN ('present', 'delete_pending', 'deleted', 'reconcile_required')),
    generation INTEGER NOT NULL CHECK (generation >= 0),
    attempt_count INTEGER NOT NULL CHECK (attempt_count >= 0),
    last_result_code TEXT CHECK (
      last_result_code IS NULL OR (
        length(last_result_code) BETWEEN 1 AND 80 AND
        last_result_code NOT GLOB '*[^a-z0-9_]*'
      )
    ),
    cleanup_requested_at TEXT,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    PRIMARY KEY (tenant_scope, object_sha256),
    FOREIGN KEY (tenant_scope, object_sha256)
      REFERENCES execution_artifact_objects (tenant_scope, sha256),
    CHECK (
      (state = 'present' AND cleanup_requested_at IS NULL AND deleted_at IS NULL)
      OR (state = 'delete_pending' AND cleanup_requested_at IS NOT NULL AND deleted_at IS NULL)
      OR (state = 'deleted' AND cleanup_requested_at IS NOT NULL AND deleted_at IS NOT NULL)
      OR (state = 'reconcile_required' AND deleted_at IS NULL)
    )
  );
  CREATE INDEX execution_artifact_object_lifecycle_state_idx
    ON execution_artifact_object_lifecycle (state, updated_at, tenant_scope, object_sha256);
  CREATE INDEX execution_task_artifacts_object_expiry_v11_idx
    ON execution_task_artifacts (tenant_scope, object_sha256, expires_at, artifact_id);
  CREATE INDEX execution_reusable_artifact_grants_expiry_v11_idx
    ON execution_reusable_artifact_grants (expires_at, tenant_scope, grant_id);
  CREATE INDEX execution_reusable_artifact_grants_source_expiry_v11_idx
    ON execution_reusable_artifact_grants (
      tenant_scope, source_task_id, artifact_id, expires_at, grant_id
    );
`;
const TASK_EVENT_SCHEMA_V8_SQL = `
  CREATE TABLE IF NOT EXISTS execution_task_events (
    tenant_scope TEXT NOT NULL,
    task_id TEXT NOT NULL,
    seq INTEGER NOT NULL CHECK (seq > 0),
    event_key TEXT NOT NULL,
    ownership_digest TEXT,
    contract_version TEXT NOT NULL CHECK (contract_version = 'task-event.v1'),
    event_type TEXT NOT NULL CHECK (event_type IN ('task.state_changed', 'task.progress', 'task.result_available')),
    occurred_at TEXT NOT NULL,
    task_revision INTEGER NOT NULL CHECK (task_revision > 0),
    status TEXT,
    wait_reason_code TEXT,
    last_error_code TEXT,
    attempt_count INTEGER,
    recovery_count INTEGER,
    progress_stage TEXT,
    progress_status TEXT,
    presentation_code TEXT,
    result_kind TEXT,
    PRIMARY KEY(tenant_scope, task_id, seq),
    UNIQUE(tenant_scope, task_id, event_key),
    FOREIGN KEY(tenant_scope, task_id) REFERENCES execution_tasks(tenant_scope, task_id) ON DELETE CASCADE,
    CHECK (
      (event_type = 'task.state_changed' AND status IS NOT NULL
        AND attempt_count IS NOT NULL AND recovery_count IS NOT NULL
        AND progress_stage IS NULL AND progress_status IS NULL AND result_kind IS NULL
        AND ownership_digest IS NULL)
      OR
      (event_type = 'task.progress' AND status IS NULL
        AND wait_reason_code IS NULL AND last_error_code IS NULL
        AND attempt_count IS NULL AND recovery_count IS NULL
        AND progress_stage IS NOT NULL AND progress_status IS NOT NULL
        AND presentation_code IS NOT NULL AND result_kind IS NULL
        AND ownership_digest IS NOT NULL)
      OR
      (event_type = 'task.result_available' AND status IS NULL
        AND wait_reason_code IS NULL AND last_error_code IS NULL
        AND attempt_count IS NULL AND recovery_count IS NULL
        AND progress_stage IS NULL AND progress_status IS NULL
        AND presentation_code IS NULL AND result_kind = 'conversation_history'
        AND ownership_digest IS NOT NULL)
    )
  );
  CREATE INDEX IF NOT EXISTS execution_task_events_lookup_idx
    ON execution_task_events(tenant_scope, task_id, seq);
`;
const TASK_EVENT_SCHEMA_V9_SQL = `
  CREATE TABLE execution_task_events_v9 (
    tenant_scope TEXT NOT NULL,
    task_id TEXT NOT NULL,
    seq INTEGER NOT NULL CHECK (seq > 0),
    event_key TEXT NOT NULL,
    ownership_digest TEXT,
    contract_version TEXT NOT NULL CHECK (contract_version = 'task-event.v1'),
    event_type TEXT NOT NULL CHECK (event_type IN (
      'task.state_changed', 'task.progress', 'task.result_available', 'task.artifact_available'
    )),
    occurred_at TEXT NOT NULL,
    task_revision INTEGER NOT NULL CHECK (task_revision > 0),
    status TEXT,
    wait_reason_code TEXT,
    last_error_code TEXT,
    attempt_count INTEGER,
    recovery_count INTEGER,
    progress_stage TEXT,
    progress_status TEXT,
    presentation_code TEXT,
    result_kind TEXT,
    artifact_id TEXT,
    PRIMARY KEY(tenant_scope, task_id, seq),
    UNIQUE(tenant_scope, task_id, event_key),
    FOREIGN KEY(tenant_scope, task_id) REFERENCES execution_tasks(tenant_scope, task_id) ON DELETE CASCADE,
    FOREIGN KEY(tenant_scope, task_id, artifact_id)
      REFERENCES execution_task_artifacts(tenant_scope, task_id, artifact_id),
    CHECK (
      (event_type = 'task.state_changed' AND status IS NOT NULL
        AND attempt_count IS NOT NULL AND recovery_count IS NOT NULL
        AND progress_stage IS NULL AND progress_status IS NULL AND result_kind IS NULL
        AND artifact_id IS NULL AND ownership_digest IS NULL)
      OR
      (event_type = 'task.progress' AND status IS NULL
        AND wait_reason_code IS NULL AND last_error_code IS NULL
        AND attempt_count IS NULL AND recovery_count IS NULL
        AND progress_stage IS NOT NULL AND progress_status IS NOT NULL
        AND presentation_code IS NOT NULL AND result_kind IS NULL
        AND artifact_id IS NULL AND ownership_digest IS NOT NULL)
      OR
      (event_type = 'task.result_available' AND status IS NULL
        AND wait_reason_code IS NULL AND last_error_code IS NULL
        AND attempt_count IS NULL AND recovery_count IS NULL
        AND progress_stage IS NULL AND progress_status IS NULL
        AND presentation_code IS NULL AND result_kind = 'conversation_history'
        AND artifact_id IS NULL AND ownership_digest IS NOT NULL)
      OR
      (event_type = 'task.artifact_available' AND status IS NULL
        AND wait_reason_code IS NULL AND last_error_code IS NULL
        AND attempt_count IS NULL AND recovery_count IS NULL
        AND progress_stage IS NULL AND progress_status IS NULL
        AND presentation_code IS NULL AND result_kind IS NULL
        AND artifact_id IS NOT NULL AND ownership_digest IS NOT NULL)
    )
  );
`;

const SQLITE_EXECUTION_TASK_SCHEMA_VERSION = 25;

export { PROVIDER_ATTEMPT_SCHEMA_SQL, DESKTOP_SANDBOX_DISPATCH_ATTEMPT_SCHEMA_V21_SQL, RUNTIME_EVIDENCE_SCHEMA_SQL, DEFAULT_PROVIDER_DIAGNOSTIC_JSON, RUNTIME_EVIDENCE_PROVIDER_DIAGNOSTIC_COLUMN_SQL, RUNTIME_EVIDENCE_REQUEST_METRICS_COLUMN_SQL, RUNTIME_ACTIVITY_SCHEMA_V12_SQL, ARTIFACT_SCHEMA_SQL, REUSABLE_ARTIFACT_GRANT_SCHEMA_SQL, ARTIFACT_RETENTION_SCHEMA_V11_SQL, TASK_EVENT_SCHEMA_V8_SQL, TASK_EVENT_SCHEMA_V9_SQL, SQLITE_EXECUTION_TASK_SCHEMA_VERSION };
