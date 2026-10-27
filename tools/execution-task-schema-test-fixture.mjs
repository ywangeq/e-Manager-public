export function downgradeExecutionTaskEventsToV8(database) {
  database.exec(`
    PRAGMA foreign_keys = OFF;
    BEGIN IMMEDIATE;
    CREATE TABLE execution_task_events_v8 (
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
    INSERT INTO execution_task_events_v8
      SELECT tenant_scope, task_id, seq, event_key, ownership_digest, contract_version, event_type,
        occurred_at, task_revision, status, wait_reason_code, last_error_code, attempt_count,
        recovery_count, progress_stage, progress_status, presentation_code, result_kind
      FROM execution_task_events;
    DROP TABLE execution_task_events;
    ALTER TABLE execution_task_events_v8 RENAME TO execution_task_events;
    CREATE INDEX execution_task_events_lookup_idx
      ON execution_task_events(tenant_scope, task_id, seq);
    COMMIT;
    PRAGMA foreign_keys = ON;
  `);
}
