import { createOpsSessionMonitorReader } from "./ops-session-monitor-reader.mjs";
import { createOpsTaskAnalyticsReader } from "./ops-task-analytics-reader.mjs";
import { createOpsModelRequestQualityReader } from "./ops-model-request-quality-reader.mjs";
import { createOpsModelTokenUsageReader } from "./ops-model-token-usage-reader.mjs";
import { createOpsModelRequestAnalyticsReader } from "./ops-model-request-analytics-reader.mjs";
import { createDeviceReadAttemptRepository } from "./device-read-attempt-repository.mjs";
import { createPersonalAutomationRepository } from "./personal-automation-repository.mjs";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { closeSqliteDatabase } from "../sqlite-lifecycle.mjs";
import { EXECUTION_TASK_REPOSITORY_CONTRACT_VERSION, executionTaskError } from "./runtime-task-contract-v1.mjs";
import { TASK_EVENT_CONTRACT_VERSION } from "./task-event-contract-v1.mjs";
import { createOpsIncidentDiagnosisStore } from "./ops-incident-diagnosis-sqlite-store.mjs";
import { createGroupRepository } from "./group-repository-v1.mjs";
import { createWorkGoalBindingSchemaV26, validateWorkGoalBindingSchemaV26, createWorkGoalTaskBindingRepository } from "./work-goal-task-binding-repository.mjs";
import { initializeDatabase } from "./sqlite-runtime-task-schema.mjs";
import { rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";
import { createRuntimeTaskSqliteSubmission } from "./runtime-task-sqlite-submission-operations.mjs";
import { createRuntimeTaskSqliteClaims } from "./runtime-task-sqlite-claims-operations.mjs";
import { createRuntimeTaskSqliteLeases } from "./runtime-task-sqlite-leases-operations.mjs";
import { createRuntimeTaskSqliteRecovery } from "./runtime-task-sqlite-recovery-operations.mjs";
import { createRuntimeTaskSqliteCancellation } from "./runtime-task-sqlite-cancellation-operations.mjs";
import { createRuntimeTaskSqliteEvents } from "./runtime-task-sqlite-events-operations.mjs";
import { createRuntimeTaskSqlitePublication } from "./runtime-task-sqlite-publication-operations.mjs";
import { createRuntimeTaskSqliteArtifactReads } from "./runtime-task-sqlite-artifact-reads-operations.mjs";
import { createRuntimeTaskSqliteGrants } from "./runtime-task-sqlite-grants-operations.mjs";
import { createRuntimeTaskSqliteArtifactRetention } from "./runtime-task-sqlite-artifact-retention-operations.mjs";
import { createRuntimeTaskSqliteEvidence } from "./runtime-task-sqlite-evidence-operations.mjs";
import { createRuntimeTaskSqliteReceipts } from "./runtime-task-sqlite-receipts-operations.mjs";
import { createRuntimeTaskSqliteProvider } from "./runtime-task-sqlite-provider-operations.mjs";
import { createRuntimeTaskSqliteSandbox } from "./runtime-task-sqlite-sandbox-operations.mjs";
import { ownsLiveLease, normalizeLeaseIdentity, requiredDatabasePath } from "./runtime-task-sqlite-common-support.mjs";
import { createReceiptCipher } from "./runtime-task-sqlite-receipt-support.mjs";


export function createSqliteExecutionTaskRepository({
  databasePath,
  efficiencyFingerprintKey = null,
  receiptEncryptionKey = null,
  personalAutomationSchemaPhase = "activate",
  workGoalContextSchemaPhase = "inactive",
  deviceReadSchemaPhase = "inactive",
} = {}) {
  if (!["prepare", "activate"].includes(personalAutomationSchemaPhase)) throw new TypeError("personal automation schema phase invalid");
  if (!["inactive", "prepare", "activate"].includes(workGoalContextSchemaPhase) ||
    (workGoalContextSchemaPhase !== "inactive" && personalAutomationSchemaPhase !== "activate")) throw new TypeError("work goal schema phase invalid");
  const safeDatabasePath = requiredDatabasePath(databasePath);
  if (safeDatabasePath !== ":memory:") fs.mkdirSync(path.dirname(safeDatabasePath), { recursive: true });
  const database = new DatabaseSync(safeDatabasePath);
  let schemaVersion, receiptCipher, opsIncidentDiagnosisStore, deviceReads;
  try {
    initializeDatabase(database, { efficiencyFingerprintKey, personalAutomationSchemaPhase });
    if (workGoalContextSchemaPhase !== "inactive") {
      database.exec("BEGIN IMMEDIATE");
      try {
        createWorkGoalBindingSchemaV26(database);
        const version = database.prepare("SELECT version FROM execution_task_schema WHERE singleton=1").get().version;
        validateWorkGoalBindingSchemaV26(database, { requireEmpty: version === 25 });
        if (workGoalContextSchemaPhase === "activate" && version === 25) {
          const migrated = database.prepare("UPDATE execution_task_schema SET version=26 WHERE singleton=1 AND version=25").run();
          if (migrated.changes !== 1) throw executionTaskError("execution_task_schema_migration_conflict", "goal binding migration conflict");
        }
        database.exec("COMMIT");
      } catch (error) { rollbackIfActive(database); throw error; }
    }
    schemaVersion = database.prepare("SELECT version FROM execution_task_schema WHERE singleton=1").get().version;
    receiptCipher = createReceiptCipher(receiptEncryptionKey);
    opsIncidentDiagnosisStore = createOpsIncidentDiagnosisStore({ database, executionTaskError });
    deviceReads = createDeviceReadAttemptRepository({ database, phase: deviceReadSchemaPhase,
      readTask: (...args) => readByTaskId(...args), ownsLiveLease, normalizeLeaseIdentity, rollbackIfActive });
  } catch (error) {
    if (database.isOpen !== false) {
      try { database.close(); } catch (cleanupError) {
        if (cleanupError.code !== "ERR_INVALID_STATE") throw new AggregateError([error, cleanupError], "execution_task_initialization_failed", { cause: error });
      }
    }
    throw error;
  }

  // Metadata activation is not execution activation. Until the shared Runtime
  // validates goal/budget context, bound tasks cannot enter the Worker queue.
  const goalBindingAdmissionSql = schemaVersion >= 26 ? `AND NOT EXISTS (
    SELECT 1 FROM work_goal_task_bindings b
    WHERE b.tenant_scope=execution_tasks.tenant_scope AND b.task_id=execution_tasks.task_id
  )` : "";
  const { assertSubmissionCompatible, submitOrGet, submitOrGetInTransaction, get, list, listByActor, reorderQueuedByActor, summarizeUsageByEmployee, peekNextQueued, readByTaskId, readBySubmissionKey } = createRuntimeTaskSqliteSubmission({
    database,
    readScheduleCancellationFence: (...args) => readScheduleCancellationFence(...args),
    readScheduleCancellationFenceBySubmissionKey: (...args) => readScheduleCancellationFenceBySubmissionKey(...args),
    appendStateEventInTransaction: (...args) => appendStateEventInTransaction(...args),
    readRuntimeEvidenceForTaskIds: (...args) => readRuntimeEvidenceForTaskIds(...args),
    readRuntimeActivitiesForTaskIds: (...args) => readRuntimeActivitiesForTaskIds(...args),
    efficiencyFingerprintKey,
    goalBindingAdmissionSql,
    readRuntimeEvidenceRow: (...args) => readRuntimeEvidenceRow(...args),
    readRuntimeActivityState: (...args) => readRuntimeActivityState(...args),
  });

  const { claimNext, refreshWaitReasonsInTransaction } = createRuntimeTaskSqliteClaims({
    database,
    reconcileExpiredLeasesInTransaction: (...args) => reconcileExpiredLeasesInTransaction(...args),
    goalBindingAdmissionSql,
    appendStateEventInTransaction: (...args) => appendStateEventInTransaction(...args),
    readByTaskId: (...args) => readByTaskId(...args),
  });

  const { renewLease, settleWithLease, releaseToWaitingWithLease, markReady, reconcileExpiredLeases } = createRuntimeTaskSqliteLeases({
    database,
    timeoutExpiredTaskInTransaction: (...args) => timeoutExpiredTaskInTransaction(...args),
    readByTaskId: (...args) => readByTaskId(...args),
    appendStateEventInTransaction: (...args) => appendStateEventInTransaction(...args),
    reconcileExpiredLeasesInTransaction: (...args) => reconcileExpiredLeasesInTransaction(...args),
  });

  const { reconcileExpiredLeasesInTransaction, settleExpiredToolLoopBreakerInTransaction, timeoutExpiredTaskInTransaction } = createRuntimeTaskSqliteRecovery({
    database,
    appendStateEventInTransaction: (...args) => appendStateEventInTransaction(...args),
    readByTaskId: (...args) => readByTaskId(...args),
    readRuntimeActivityState: (...args) => readRuntimeActivityState(...args),
    efficiencyFingerprintKey,
  });

  const { cancel, cancelInTransaction, cancelScheduledTaskOrFence, readScheduleCancellationFence, readScheduleCancellationFenceBySubmissionKey } = createRuntimeTaskSqliteCancellation({
    database,
    timeoutExpiredTaskInTransaction: (...args) => timeoutExpiredTaskInTransaction(...args),
    readByTaskId: (...args) => readByTaskId(...args),
    appendStateEventInTransaction: (...args) => appendStateEventInTransaction(...args),
  });

  const { listEvents, hasResultAvailable, appendProgressWithLease, appendResultAvailableWithLease, appendEventWithLease, appendStateEventInTransaction, appendTaskEventInTransaction } = createRuntimeTaskSqliteEvents({
    readByTaskId: (...args) => readByTaskId(...args),
    database,
  });

  const { publishArtifactWithLease, canPublishArtifactWithLease } = createRuntimeTaskSqlitePublication({
    database,
    readByTaskId: (...args) => readByTaskId(...args),
    readArtifactRow: (...args) => readArtifactRow(...args),
    appendTaskEventInTransaction: (...args) => appendTaskEventInTransaction(...args),
  });

  const { isArtifactObjectReferenced, listArtifacts, readArtifactForDownload, readArtifactRow } = createRuntimeTaskSqliteArtifactReads({
    database,
    readByTaskId: (...args) => readByTaskId(...args),
  });

  const { saveReusableArtifactGrant, listReusableArtifactGrants, readReusableArtifactGrant, readReusableArtifactGrantRow } = createRuntimeTaskSqliteGrants({
    database,
  });

  const { retireExpiredArtifactAuthorities, listArtifactObjectCleanupCandidates, readArtifactObjectCleanupCandidate, beginArtifactObjectCleanup, markArtifactObjectReconcileRequired, finalizeArtifactObjectCleanup } = createRuntimeTaskSqliteArtifactRetention({
    database,
  });

  const { recordRuntimeEvidenceWithLease, recordRuntimeActivityWithLease, recordRuntimeProvenanceWithLease, recordRuntimeEfficiencyWithLease, writeRuntimeActivitySnapshot, readRuntimeEvidenceRow, readRuntimeEvidenceForTaskIds, readRuntimeActivityState, readRuntimeActivitiesForTaskIds } = createRuntimeTaskSqliteEvidence({
    database,
    readByTaskId: (...args) => readByTaskId(...args),
    efficiencyFingerprintKey,
  });

  const { prepareOperationReceiptWithLease, readOperationReceiptExact, commitOperationReceiptWithLease, markPreparedOperationUnknownWithLease, readOperationReceiptRow, summarizeOperationReceipts, listOperationReceiptExternalReferences } = createRuntimeTaskSqliteReceipts({
    receiptCipher,
    database,
    readByTaskId: (...args) => readByTaskId(...args),
  });

  const { beginProviderAttemptWithLease, commitProviderAttemptWithLease, readProviderAttemptReceiptExact, readProviderAttemptReceiptRow } = createRuntimeTaskSqliteProvider({
    database,
    readByTaskId: (...args) => readByTaskId(...args),
  });

  const { createDesktopSandboxDispatchAttemptWithLease, transitionDesktopSandboxDispatchAttemptWithLease, readDesktopSandboxDispatchAttemptExact, readDesktopSandboxDispatchAttemptForDevice, readDesktopSandboxDispatchAttemptRow } = createRuntimeTaskSqliteSandbox({
    database,
    readByTaskId: (...args) => readByTaskId(...args),
  });


  const personalAutomations = createPersonalAutomationRepository({ database, submitTaskInTransaction: submitOrGetInTransaction, readTask: readByTaskId, enabled: schemaVersion >= 24 });
  const groups = createGroupRepository({
    database,
    submitTaskInTransaction: submitOrGetInTransaction,
    cancelTaskInTransaction: cancelInTransaction,
    readTask: readByTaskId,
    readEffects: summarizeOperationReceipts,
    listArtifacts, readArtifactForDownload,
  });
  const workGoalBindings = schemaVersion >= 26 ? createWorkGoalTaskBindingRepository({
    database, groups, submitTaskInTransaction: submitOrGetInTransaction, readTask: readByTaskId,
    enabled: workGoalContextSchemaPhase === "activate",
  }) : null;

  return Object.freeze({
    deviceReads,
    groups,
    workGoalBindings,
    personalAutomations,
    adapterKind: "sqlite_durable",
    assertSubmissionCompatible,
    appendProgressWithLease,
    appendResultAvailableWithLease,
    beginProviderAttemptWithLease,
    createDesktopSandboxDispatchAttemptWithLease,
    beginArtifactObjectCleanup,
    canPublishArtifactWithLease,
    cancel,
    cancelScheduledTaskOrFence,
    claimNext,
    close: () => closeSqliteDatabase(database),
    contractVersion: EXECUTION_TASK_REPOSITORY_CONTRACT_VERSION,
    deploymentScope: "single_center",
    distributedCoordination: false,
    get,
    hasResultAvailable,
    list,
    listByActor,
    listArtifacts,
    listArtifactObjectCleanupCandidates,
    listReusableArtifactGrants,
    listEvents,
    listOpsIncidentArchive: opsIncidentDiagnosisStore.listArchive,
    listOpsTerminalCandidates: opsIncidentDiagnosisStore.listTerminalCandidates,
    listOperationReceiptExternalReferences,
    isArtifactObjectReferenced,
    markPreparedOperationUnknownWithLease,
    markArtifactObjectReconcileRequired,
    markReady,
    peekNextQueued,
    reconcileExpiredLeases,
    readOperationReceiptExact,
    readArtifactObjectCleanupCandidate,
    readArtifactForDownload,
    readReusableArtifactGrant,
    readProviderAttemptReceiptExact,
    readDesktopSandboxDispatchAttemptExact,
    readDesktopSandboxDispatchAttemptForDevice,
    recordRuntimeActivityWithLease,
    recordRuntimeEfficiencyWithLease,
    recordRuntimeEvidenceWithLease,
    recordRuntimeProvenanceWithLease,
    retireExpiredArtifactAuthorities,
    renewLease,
    reorderQueuedByActor,
    releaseToWaitingWithLease,
    schemaVersion,
    summarizeOpsRuntimeTaskAnalytics: createOpsTaskAnalyticsReader(database),
    readOpsSessions: createOpsSessionMonitorReader(database),
    readOpsModelRequestQuality: createOpsModelRequestQualityReader(database),
    summarizeOpsModelTokenUsage: createOpsModelTokenUsageReader(database),
    summarizeOpsModelRequestAnalytics: createOpsModelRequestAnalyticsReader(database),
    summarizeOpsRuntimeTasks: opsIncidentDiagnosisStore.summarizeRuntimeTasks,
    summarizeOpsRuntimeTaskPerformance: opsIncidentDiagnosisStore.summarizeRuntimeTaskPerformance,
    backfillOpsIncidentDiagnoses: opsIncidentDiagnosisStore.backfillInitialDiagnoses,
    diagnoseOpsIncidentsWithRuntimeEvidence: opsIncidentDiagnosisStore.diagnoseWithRuntimeEvidence,
    createOpsIncidentDiagnosisRequest: opsIncidentDiagnosisStore.createDiagnosisRequest,
    getOpsIncidentDiagnosisRequest: opsIncidentDiagnosisStore.getDiagnosisRequest,
    getOpsIncidentHead: opsIncidentDiagnosisStore.getIncidentHead,
    completeOpsIncidentDiagnosisRequest: opsIncidentDiagnosisStore.completeDiagnosisRequest,
    appendOpsIncidentDiagnosis: opsIncidentDiagnosisStore.appendOperatorDiagnosis,
    taskEventContractVersion: TASK_EVENT_CONTRACT_VERSION,
    settleWithLease,
    finalizeArtifactObjectCleanup,
    submitOrGet,
    summarizeUsageByEmployee,
    summarizeOperationReceipts,
    prepareOperationReceiptWithLease,
    publishArtifactWithLease,
    saveReusableArtifactGrant,
    commitOperationReceiptWithLease,
    commitProviderAttemptWithLease,
    transitionDesktopSandboxDispatchAttemptWithLease,
  });
}

export { createReceiptCipher } from "./runtime-task-sqlite-receipt-support.mjs";
