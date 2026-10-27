import { initializeDatabase } from "./schedule-control-sqlite-schema.mjs";
import { requiredDatabasePath } from "./schedule-control-sqlite-helpers.mjs";
import { createScheduleRunConfigurationStore } from "./schedule-run-configuration.mjs";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createScheduleControlSqliteActivation } from "./schedule-control-sqlite-activation-operations.mjs";
import { createScheduleControlSqliteControlState } from "./schedule-control-sqlite-control-state-operations.mjs";
import { createScheduleControlSqliteActivationAuthority } from "./schedule-control-sqlite-activation-authority-operations.mjs";
import { createScheduleControlSqliteScanner } from "./schedule-control-sqlite-scanner-operations.mjs";
import { createScheduleControlSqliteIntents } from "./schedule-control-sqlite-intents-operations.mjs";
import { createScheduleControlSqliteClaims } from "./schedule-control-sqlite-claims-operations.mjs";
import { createScheduleControlSqliteDispatch } from "./schedule-control-sqlite-dispatch-operations.mjs";
import { createScheduleControlSqliteSettlement } from "./schedule-control-sqlite-settlement-operations.mjs";
import { createScheduleControlSqliteResults } from "./schedule-control-sqlite-results-operations.mjs";
import { createScheduleControlSqliteEmergency } from "./schedule-control-sqlite-emergency-operations.mjs";
import { createScheduleControlSqliteCancellation } from "./schedule-control-sqlite-cancellation-operations.mjs";
import { createScheduleControlSqliteAcceptance } from "./schedule-control-sqlite-acceptance-operations.mjs";
import { SCHEDULE_CONTROL_REPOSITORY_CONTRACT_VERSION, SCHEDULE_RUN_TERMINAL_EVIDENCE_CONTRACT_VERSION, projectScheduleRunTerminalEvidence } from "./schedule-control-sqlite-operation-support.mjs";



function createSqliteScheduleControlRepository({
  databasePath,
  now,
  resolveProcessingAuthority,
  resolveTaskExecutionDefinition,
  resolveResultProcessingOutcome,
  resolveAgentActivationAuthority,
  resolveAgentTerminalEvidence,
  runConfigurationEncryption,
  resolveRunConfiguration,
  authorizeManualRun,
} = {}) {
  if (resolveAgentActivationAuthority !== undefined && typeof resolveAgentActivationAuthority !== "function") {
    throw new TypeError("resolveAgentActivationAuthority must be a function");
  }
  if (resolveAgentTerminalEvidence !== undefined && typeof resolveAgentTerminalEvidence !== "function") {
    throw new TypeError("resolveAgentTerminalEvidence must be a function");
  }
  if (resolveRunConfiguration !== undefined && (typeof resolveRunConfiguration !== "function" || !runConfigurationEncryption)) {
    throw new TypeError("run configuration resolver requires encryption authority");
  }
  const safeDatabasePath = requiredDatabasePath(databasePath);
  if (now !== undefined && typeof now !== "function") throw new TypeError("now must be a function");
  if (resolveProcessingAuthority !== undefined && typeof resolveProcessingAuthority !== "function") {
    throw new TypeError("resolveProcessingAuthority must be a function");
  }
  if (resolveTaskExecutionDefinition !== undefined && typeof resolveTaskExecutionDefinition !== "function") {
    throw new TypeError("resolveTaskExecutionDefinition must be a function");
  }
  if (resolveResultProcessingOutcome !== undefined && typeof resolveResultProcessingOutcome !== "function") {
    throw new TypeError("resolveResultProcessingOutcome must be a function");
  }
  if (safeDatabasePath !== ":memory:") fs.mkdirSync(path.dirname(safeDatabasePath), { recursive: true });
  const database = new DatabaseSync(safeDatabasePath);
  let runConfigurations;
  try {
    runConfigurations = runConfigurationEncryption
      ? createScheduleRunConfigurationStore({ ...runConfigurationEncryption, database }) : null;
    initializeDatabase(database);
  } catch (error) {
    database.close();
    throw error;
  }
  const { initializeRegisteredControl, activate, getActivationSnapshot, resolveActiveActivationSnapshot, saveActivationSnapshotInTransaction } = createScheduleControlSqliteActivation({
    database,
    readControlRow: (...args) => readControlRow(...args),
    requireNoPendingScheduleLedger: (...args) => requireNoPendingScheduleLedger(...args),
    now,
    resolveAgentActivationAuthority,
    resolveProcessingAuthority,
    resolveTaskExecutionDefinition,
    requireCurrentActivationGovernance: (...args) => requireCurrentActivationGovernance(...args),
    requireIntent: (...args) => requireIntent(...args),
  });

  const { pause, retire, transitionActivation, getControl, listActiveSnapshotControls, listControlEvents, insertControlEvent, readControlRow, requireNoPendingScheduleLedger, requireActiveSnapshotRow, requireControl } = createScheduleControlSqliteControlState({
    database,
    getActivationSnapshot: (...args) => getActivationSnapshot(...args),
    now,
    resolveAgentActivationAuthority,
    resolveProcessingAuthority,
    resolveTaskExecutionDefinition,
    requireCurrentActivationGovernance: (...args) => requireCurrentActivationGovernance(...args),
  });

  const { requireCurrentActivationGovernance, requireCurrentAgentActivationGovernance } = createScheduleControlSqliteActivationAuthority({
    readBusinessOwnerAcceptanceHeadRow: (...args) => readBusinessOwnerAcceptanceHeadRow(...args),
    requireBusinessOwnerAcceptanceHeadRevision: (...args) => requireBusinessOwnerAcceptanceHeadRevision(...args),
    resolveProcessingAuthority,
    resolveTaskExecutionDefinition,
    resolveAgentActivationAuthority,
  });

  const { claimScannerLease, renewScannerLease, releaseScannerLease, commitCursorAndPrepareIntent } = createScheduleControlSqliteScanner({
    database,
    requireControl: (...args) => requireControl(...args),
    requireActiveSnapshotRow: (...args) => requireActiveSnapshotRow(...args),
    readControlRow: (...args) => readControlRow(...args),
    prepareIntentInTransaction: (...args) => prepareIntentInTransaction(...args),
  });

  const { getRunConfiguration, prepareManualIntent, markSubmitted, revalidateSubmittedIntent, markReconcileRequired, observeExecutionTask, getIntent, listIncompleteIntents, listRunIntents, summarizeRuns, prepareIntentInTransaction, requireCurrentIntentDispatchGovernance, requireIntent } = createScheduleControlSqliteIntents({
    runConfigurations,
    database,
    authorizeManualRun,
    now,
    requireControl: (...args) => requireControl(...args),
    requireActiveSnapshotRow: (...args) => requireActiveSnapshotRow(...args),
    getActivationSnapshot: (...args) => getActivationSnapshot(...args),
    resolveRunConfiguration,
    readControlRow: (...args) => readControlRow(...args),
  });

  const { claimRunExecution, rebindPreEffectRunExecution, requireRunExecutionClaim, requireSameRunExecution } = createScheduleControlSqliteClaims({
    database,
    requireControl: (...args) => requireControl(...args),
    requireIntent: (...args) => requireIntent(...args),
    readRunExecution: (...args) => readRunExecution(...args),
    requireActiveSnapshotRow: (...args) => requireActiveSnapshotRow(...args),
  });

  const { prepareRunExecutionEffectDispatch, guardRunExecutionEffectDispatch } = createScheduleControlSqliteDispatch({
    database,
    readRunExecution: (...args) => readRunExecution(...args),
    now,
    requireIntent: (...args) => requireIntent(...args),
    requireControl: (...args) => requireControl(...args),
    requireRunExecutionClaim: (...args) => requireRunExecutionClaim(...args),
    readRunResultReceipt: (...args) => readRunResultReceipt(...args),
  });

  const { finalizeRunExecution, renewRunExecution, releaseRunExecution, markRunExecutionReconcileBlocked, getRunExecution, readRunExecution } = createScheduleControlSqliteSettlement({
    database,
    requireIntent: (...args) => requireIntent(...args),
    resolveAgentTerminalEvidence,
    getRunConfiguration: (...args) => getRunConfiguration(...args),
    readRunResultReceipt: (...args) => readRunResultReceipt(...args),
  });

  const { recordRunResultReceipt, adoptRunResultReceiptForReconciliation, insertRunResultReceipt, requireResultProcessingOutcomeMatches, getRunResultReceipt, readRunResultReceipt } = createScheduleControlSqliteResults({
    database,
    requireIntent: (...args) => requireIntent(...args),
    readRunExecution: (...args) => readRunExecution(...args),
    now,
    resolveResultProcessingOutcome,
  });

  const { emergencyStop, clearEmergencyStop } = createScheduleControlSqliteEmergency({
    database,
    requireControl: (...args) => requireControl(...args),
    listCancelOutbox: (...args) => listCancelOutbox(...args),
    insertControlEvent: (...args) => insertControlEvent(...args),
    insertCancelOutbox: (...args) => insertCancelOutbox(...args),
    readControlRow: (...args) => readControlRow(...args),
    requireNoPendingScheduleLedger: (...args) => requireNoPendingScheduleLedger(...args),
  });

  const { recordCancelDispatch, observeCancellationOutcome, markCancelDispatched, listCancelOutbox, insertCancelOutbox, requireCancelOutbox } = createScheduleControlSqliteCancellation({
    database,
    requireIntent: (...args) => requireIntent(...args),
    readRunExecution: (...args) => readRunExecution(...args),
  });

  const { recordBusinessOwnerAcceptanceV2, getBusinessOwnerAcceptance, listBusinessOwnerAcceptanceHistory, readBusinessOwnerAcceptanceHeadRow, readBusinessOwnerAcceptanceRevisionRow, hasBusinessOwnerAcceptanceRevision, readBusinessOwnerAcceptanceHeadRevisionRow, requireBusinessOwnerAcceptanceHeadRevision, requireBusinessOwnerAcceptanceJoinedRevision, requireBusinessOwnerAcceptanceHistoryLink } = createScheduleControlSqliteAcceptance({
    database,
  });


  return Object.freeze({
    activate,
    adoptRunResultReceiptForReconciliation,
    adapterKind: "sqlite_schedule_control_and_outbox",
    claimRunExecution,
    claimScannerLease,
    clearEmergencyStop,
    close: () => database.close(),
    commitCursorAndPrepareIntent,
    prepareManualIntent,
    contractVersion: SCHEDULE_CONTROL_REPOSITORY_CONTRACT_VERSION,
    deploymentScope: "single_center",
    distributedCoordination: false,
    emergencyStop,
    finalizeRunExecution,
    guardRunExecutionEffectDispatch,
    getRunResultReceipt,
    getActivationSnapshot,
    getBusinessOwnerAcceptance,
    getControl,
    getIntent,
    getRunExecution,
    getRunConfiguration,
    initializeRegisteredControl,
    listCancelOutbox,
    listActiveSnapshotControls,
    listBusinessOwnerAcceptanceHistory,
    listControlEvents,
    listIncompleteIntents,
    listRunIntents,
    markCancelDispatched,
    markReconcileRequired,
    markRunExecutionReconcileBlocked,
    markSubmitted,
    observeCancellationOutcome,
    observeExecutionTask,
    pause,
    prepareRunExecutionEffectDispatch,
    recordRunResultReceipt,
    recordBusinessOwnerAcceptanceV2,
    revalidateSubmittedIntent,
    rebindPreEffectRunExecution,
    releaseScannerLease,
    releaseRunExecution,
    resolveActiveActivationSnapshot,
    recordCancelDispatch,
    renewRunExecution,
    renewScannerLease,
    retire,
    summarizeRuns,
  });
}



export {
  SCHEDULE_CONTROL_REPOSITORY_CONTRACT_VERSION,
  SCHEDULE_RUN_TERMINAL_EVIDENCE_CONTRACT_VERSION,
  createSqliteScheduleControlRepository,
  projectScheduleRunTerminalEvidence,
};
