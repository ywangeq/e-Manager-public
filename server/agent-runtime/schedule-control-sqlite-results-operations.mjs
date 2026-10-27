import { requireExactObject, token, transaction, controlError, positiveInteger, canonicalTimestamp, digestCanonical } from "./schedule-control-sqlite-helpers.mjs";
import { RUN_RESULT_RECEIPT_FIELDS, RUN_RESULT_RECEIPT_ADOPTION_FIELDS } from "./schedule-control-sqlite-operation-support.mjs";
import { normalizeRunResultReceiptCandidate, rowToRunResultReceipt, sameRunResultReceiptCandidate, requireResultProcessingOutcomeResolution } from "./schedule-control-sqlite-result-codecs.mjs";
import { rowToRunExecution } from "./schedule-control-sqlite-execution-support.mjs";
import { rowToActivationSnapshot } from "./schedule-control-sqlite-control-codecs.mjs";
import { SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V2 } from "./schedule-activation-snapshot.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createScheduleControlSqliteResults({ database, requireIntent, readRunExecution, now, resolveResultProcessingOutcome }) {

  function recordRunResultReceipt(value = {}) {
    requireExactObject(value, RUN_RESULT_RECEIPT_FIELDS, "schedule_control_run_result_receipt_invalid");
    const safeTenant = token(value.tenantScope, "tenantScope");
    const safeRunId = token(value.runId, "runId");
    return transaction(database, () => {
      const intent = requireIntent(safeRunId, safeTenant);
      const candidate = normalizeRunResultReceiptCandidate(value, {
        employeeId: intent.employee_id,
        scheduleId: intent.schedule_id,
      });
      const existing = readRunResultReceipt(candidate.runId, candidate.tenantScope);
      if (existing) {
        const receipt = rowToRunResultReceipt(existing, intent);
        if (!sameRunResultReceiptCandidate(receipt, candidate)) {
          throw controlError("schedule_control_run_result_receipt_conflict");
        }
        const currentExecution = readRunExecution(candidate.runId, candidate.tenantScope);
        return Object.freeze({
          created: false,
          receipt,
          execution: currentExecution ? rowToRunExecution(currentExecution) : null,
        });
      }
      const execution = readRunExecution(candidate.runId, candidate.tenantScope);
      const current = intent.intent_state === "submitted" &&
        intent.intent_version === candidate.baseIntentVersion && execution &&
        execution.execution_version === candidate.baseExecutionVersion &&
        execution.execution_state === "active" && execution.execution_phase === "effect_dispatch_prepared" &&
        intent.execution_task_id === candidate.executionTaskId &&
        execution.execution_task_id === candidate.executionTaskId &&
        execution.employee_id === intent.employee_id && execution.schedule_id === intent.schedule_id &&
        execution.activation_version === intent.activation_version &&
        intent.activation_snapshot_id === candidate.activationSnapshotId &&
        intent.activation_snapshot_digest === candidate.activationSnapshotDigest &&
        execution.lease_id === candidate.leaseId && execution.owner_digest === candidate.ownerDigest &&
        execution.fencing_token === candidate.fencingToken &&
        execution.task_lease_id === candidate.taskLeaseId &&
        execution.task_owner_digest === candidate.taskOwnerDigest &&
        execution.task_fencing_token === candidate.taskFencingToken &&
        execution.lease_expires_at > candidate.recordedAt &&
        execution.task_lease_expires_at > candidate.recordedAt;
      if (!current) throw controlError("schedule_control_run_result_receipt_fenced");

      insertRunResultReceipt(candidate);
      const changed = database.prepare(`
        UPDATE schedule_run_executions
        SET execution_version = execution_version + 1, updated_at = ?
        WHERE tenant_scope = ? AND run_id = ? AND execution_version = ?
          AND execution_state = 'active' AND execution_phase = 'effect_dispatch_prepared'
          AND execution_task_id = ?
          AND lease_id = ? AND owner_digest = ? AND fencing_token = ?
          AND task_lease_id = ? AND task_owner_digest = ? AND task_fencing_token = ?
          AND lease_expires_at > ? AND task_lease_expires_at > ?
      `).run(
        candidate.recordedAt, candidate.tenantScope, candidate.runId, candidate.baseExecutionVersion,
        candidate.executionTaskId, candidate.leaseId, candidate.ownerDigest, candidate.fencingToken,
        candidate.taskLeaseId, candidate.taskOwnerDigest, candidate.taskFencingToken,
        candidate.recordedAt, candidate.recordedAt,
      );
      if (changed.changes !== 1) throw controlError("schedule_control_run_result_receipt_fenced");
      return Object.freeze({
        created: true,
        receipt: rowToRunResultReceipt(
          readRunResultReceipt(candidate.runId, candidate.tenantScope),
          intent,
        ),
        execution: rowToRunExecution(readRunExecution(candidate.runId, candidate.tenantScope)),
      });
    });
  }

  function adoptRunResultReceiptForReconciliation(value = {}) {
    requireExactObject(
      value,
      RUN_RESULT_RECEIPT_ADOPTION_FIELDS,
      "schedule_control_run_result_receipt_adoption_invalid",
    );
    if (typeof now !== "function" || typeof resolveResultProcessingOutcome !== "function") {
      throw controlError("schedule_control_run_result_receipt_adoption_unavailable");
    }
    const safeTenant = token(value.tenantScope, "tenantScope");
    const safeRunId = token(value.runId, "runId");
    const expectedIntent = positiveInteger(value.expectedIntentVersion, "expectedIntentVersion");
    const expectedExecution = positiveInteger(value.expectedExecutionVersion, "expectedExecutionVersion");
    const adoptedAt = canonicalTimestamp(now(), "now");
    return transaction(database, () => {
      const intent = requireIntent(safeRunId, safeTenant);
      const execution = readRunExecution(safeRunId, safeTenant);
      const resolved = requireResultProcessingOutcomeResolution(resolveResultProcessingOutcome({
        tenantScope: safeTenant,
        runId: safeRunId,
      }));
      const existing = readRunResultReceipt(safeRunId, safeTenant);
      const existingReceipt = existing ? rowToRunResultReceipt(existing, intent) : null;
      requireResultProcessingOutcomeMatches({
        adoptedAt,
        execution,
        intent,
        receipt: existingReceipt,
        resolved,
      });
      const lease = existingReceipt || execution;
      const candidate = normalizeRunResultReceiptCandidate({
        tenantScope: safeTenant,
        runId: safeRunId,
        expectedIntentVersion: expectedIntent,
        expectedExecutionVersion: expectedExecution,
        executionTaskId: intent.execution_task_id,
        activationSnapshotId: intent.activation_snapshot_id,
        activationSnapshotDigest: intent.activation_snapshot_digest,
        leaseId: existingReceipt ? lease.leaseId : lease?.lease_id,
        ownerDigest: existingReceipt ? lease.ownerDigest : lease?.owner_digest,
        fencingToken: existingReceipt ? lease.fencingToken : lease?.fencing_token,
        taskLeaseId: existingReceipt ? lease.taskLeaseId : lease?.task_lease_id,
        taskOwnerDigest: existingReceipt ? lease.taskOwnerDigest : lease?.task_owner_digest,
        taskFencingToken: existingReceipt ? lease.taskFencingToken : lease?.task_fencing_token,
        operationReceiptEvidenceDigest: resolved.outcome.processingEvidenceDigest,
        receiptEffectState: "reconcile_required",
        outcome: resolved.outcome.state,
        resultEvidenceDigest: resolved.outcome.resultEvidenceDigest,
        recordedAt: adoptedAt,
      }, {
        employeeId: intent.employee_id,
        scheduleId: intent.schedule_id,
      });
      if (existing) {
        if (!sameRunResultReceiptCandidate(existingReceipt, candidate)) {
          throw controlError("schedule_control_run_result_receipt_conflict");
        }
        return Object.freeze({
          created: false,
          receipt: existingReceipt,
          execution: execution ? rowToRunExecution(execution) : null,
        });
      }
      const adoptable = intent.intent_state === "submitted" && intent.intent_version === expectedIntent &&
        execution && execution.execution_version === expectedExecution && execution.execution_state === "active" &&
        execution.execution_phase === "effect_dispatch_prepared" &&
        execution.result_receipt_requirement === "required" &&
        execution.execution_task_id === intent.execution_task_id &&
        execution.lease_expires_at !== null && execution.task_lease_expires_at !== null &&
        execution.lease_expires_at <= adoptedAt && execution.task_lease_expires_at <= adoptedAt;
      if (!adoptable) throw controlError("schedule_control_run_result_receipt_adoption_fenced");
      insertRunResultReceipt(candidate);
      const changed = database.prepare(`
        UPDATE schedule_run_executions
        SET execution_version = execution_version + 1,
            execution_state = 'reconcile_blocked',
            last_error_code = 'schedule_run_result_receipt_recovery_adopted',
            lease_id = NULL, owner_digest = NULL, lease_expires_at = NULL,
            reconcile_blocked_at = ?, updated_at = ?
        WHERE tenant_scope = ? AND run_id = ? AND execution_version = ?
          AND execution_state = 'active' AND execution_phase = 'effect_dispatch_prepared'
          AND result_receipt_requirement = 'required'
          AND execution_task_id = ?
          AND lease_id = ? AND owner_digest = ? AND fencing_token = ?
          AND task_lease_id = ? AND task_owner_digest = ? AND task_fencing_token = ?
          AND lease_expires_at <= ? AND task_lease_expires_at <= ?
      `).run(
        adoptedAt,
        adoptedAt,
        safeTenant,
        safeRunId,
        expectedExecution,
        candidate.executionTaskId,
        candidate.leaseId,
        candidate.ownerDigest,
        candidate.fencingToken,
        candidate.taskLeaseId,
        candidate.taskOwnerDigest,
        candidate.taskFencingToken,
        adoptedAt,
        adoptedAt,
      );
      if (changed.changes !== 1) {
        throw controlError("schedule_control_run_result_receipt_adoption_fenced");
      }
      return Object.freeze({
        created: true,
        receipt: rowToRunResultReceipt(readRunResultReceipt(safeRunId, safeTenant), intent),
        execution: rowToRunExecution(readRunExecution(safeRunId, safeTenant)),
      });
    });
  }

  function insertRunResultReceipt(candidate) {
    database.prepare(`
      INSERT INTO schedule_run_result_receipts (
        tenant_scope, run_id, employee_id, schedule_id, receipt_version, result_receipt_digest,
        base_intent_version, base_execution_version, execution_task_id,
        activation_snapshot_id, activation_snapshot_digest,
        lease_id, owner_digest, fencing_token,
        task_lease_id, task_owner_digest, task_fencing_token, lease_binding_digest,
        operation_receipt_evidence_digest, receipt_effect_state, outcome,
        result_evidence_digest, recorded_at
      ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      candidate.tenantScope, candidate.runId, candidate.employeeId, candidate.scheduleId,
      candidate.resultReceiptDigest,
      candidate.baseIntentVersion, candidate.baseExecutionVersion, candidate.executionTaskId,
      candidate.activationSnapshotId, candidate.activationSnapshotDigest,
      candidate.leaseId, candidate.ownerDigest, candidate.fencingToken,
      candidate.taskLeaseId, candidate.taskOwnerDigest, candidate.taskFencingToken,
      candidate.leaseBindingDigest,
      candidate.operationReceiptEvidenceDigest, candidate.receiptEffectState, candidate.outcome,
      candidate.resultEvidenceDigest, candidate.recordedAt,
    );
  }

  function requireResultProcessingOutcomeMatches({ adoptedAt, execution, intent, receipt, resolved }) {
    const snapshotRow = database.prepare(`
      SELECT * FROM schedule_activation_snapshots
      WHERE tenant_scope = ? AND snapshot_id = ?
    `).get(intent.tenant_scope, intent.activation_snapshot_id);
    if (!snapshotRow) throw controlError("schedule_control_run_result_processing_binding_mismatch");
    const snapshotRecord = rowToActivationSnapshot(snapshotRow);
    const snapshot = snapshotRecord.snapshot;
    const binding = resolved.binding;
    const leaseBindingDigest = receipt?.leaseBindingDigest || (execution ? digestCanonical({
      contractVersion: "schedule-run-dual-lease-binding.v1",
      leaseId: execution.lease_id,
      ownerDigest: execution.owner_digest,
      fencingToken: execution.fencing_token,
      taskLeaseId: execution.task_lease_id,
      taskOwnerDigest: execution.task_owner_digest,
      taskFencingToken: execution.task_fencing_token,
    }) : null);
    const matches = snapshot.contractVersion === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V2 &&
      snapshotRecord.snapshotDigest === intent.activation_snapshot_digest &&
      binding.tenantScope === intent.tenant_scope && binding.employeeId === intent.employee_id &&
      binding.scheduleId === intent.schedule_id && binding.runId === intent.run_id &&
      binding.canonicalTaskId === intent.execution_task_id && binding.triggerId === intent.expected_trigger_id &&
      binding.scheduledFor === intent.scheduled_for && binding.activationVersion === intent.activation_version &&
      binding.activationSnapshotId === intent.activation_snapshot_id &&
      binding.activationSnapshotDigest === intent.activation_snapshot_digest &&
      binding.processingAuthorityDigest === snapshot.processingAuthorityDigest &&
      binding.resultContractDigest === snapshot.resultContractDigest &&
      binding.alertContractDigest === snapshot.alertContractDigest &&
      binding.retentionDefinitionDigest === snapshot.retentionDefinitionDigest &&
      binding.runLeaseBindingDigest === leaseBindingDigest &&
      resolved.outcome.processedAt >= intent.submitted_at && resolved.outcome.processedAt <= adoptedAt;
    if (!matches) throw controlError("schedule_control_run_result_processing_binding_mismatch");
  }

  function getRunResultReceipt(runId, { tenantScope } = {}) {
    const safeRunId = token(runId, "runId");
    const safeTenant = token(tenantScope, "tenantScope");
    const row = readRunResultReceipt(safeRunId, safeTenant);
    if (!row) return null;
    return rowToRunResultReceipt(row, requireIntent(safeRunId, safeTenant));
  }

  function readRunResultReceipt(runId, tenantScope) {
    return database.prepare(`
      SELECT * FROM schedule_run_result_receipts
      WHERE run_id = ? AND tenant_scope = ?
    `).get(runId, tenantScope) || null;
  }

  return { recordRunResultReceipt, adoptRunResultReceiptForReconciliation, insertRunResultReceipt, requireResultProcessingOutcomeMatches, getRunResultReceipt, readRunResultReceipt };
}
