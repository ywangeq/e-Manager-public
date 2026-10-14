import {
  createPersonalAutomationSchema,
  ensurePersonalAutomationSchema,
  validatePersonalAutomationSchema,
} from "./personal-automation-repository.mjs";
import { executionTaskError } from "./runtime-task-contract-v1.mjs";
import { validateRuntimeSafeProvenanceSchemaV13 } from "./runtime-safe-provenance-sqlite-store.mjs";
import { validateRuntimeToolEfficiencySchemaV14 } from "./runtime-tool-efficiency-sqlite-store.mjs";
import { validateRuntimeTaskQueueSchemaV15 } from "./current-user-runtime-task-queue-sqlite-store.mjs";
import { validateOpsIncidentDiagnosisSchemaV19 } from "./ops-incident-diagnosis-sqlite-store.mjs";
import {
  createGroupSchemaV22,
  validateGroupSchemaV22,
  createGroupHistorySchemaV25,
  validateGroupHistorySchemaV25,
} from "./group-repository-v1.mjs";
import { validateWorkGoalBindingSchemaV26 } from "./work-goal-task-binding-repository.mjs";
import { SQLITE_EXECUTION_TASK_SCHEMA_VERSION } from "./sqlite-runtime-task-schema-sql.mjs";
import {
  createExecutionTaskSchemaV5,
  createExecutionTaskSchemaV21,
  createRuntimeRequestMetricsSchemaV23,
} from "./sqlite-runtime-task-schema-definitions.mjs";
import {
  validateDesktopSandboxDispatchAttemptSchemaV21,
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
import {
  migrateExecutionTaskSchemaV1ToV2,
  migrateExecutionTaskSchemaV2ToV3,
  migrateExecutionTaskSchemaV3ToV4,
  migrateExecutionTaskSchemaV4ToV5,
  migrateExecutionTaskSchemaV5ToV6,
  migrateExecutionTaskSchemaV6ToV7,
  migrateExecutionTaskSchemaV7ToV8,
  migrateExecutionTaskSchemaV8ToV9,
  migrateExecutionTaskSchemaV9ToV10,
  migrateExecutionTaskSchemaV10ToV11,
  migrateExecutionTaskSchemaV11ToV12,
  migrateExecutionTaskSchemaV12ToV13,
  migrateExecutionTaskSchemaV13ToV14,
  migrateExecutionTaskSchemaV14ToV15,
  migrateExecutionTaskSchemaV15ToV16,
  migrateExecutionTaskSchemaV16ToV17,
  migrateExecutionTaskSchemaV17ToV18,
  migrateExecutionTaskSchemaV18ToV19,
  migrateExecutionTaskSchemaV19ToV20,
  migrateExecutionTaskSchemaV20ToV21,
  migrateExecutionTaskSchemaV22ToV23,
  migrateExecutionTaskSchemaV21ToV22,
  migrateExecutionTaskSchemaV23ToV24,
  migrateExecutionTaskSchemaV24ToV25,
} from "./sqlite-runtime-task-schema-migrations.mjs";
import { rollbackIfActive } from "./sqlite-runtime-task-transaction-helpers.mjs";
function initializeDatabase(database, { efficiencyFingerprintKey = null, personalAutomationSchemaPhase = "activate" } = {}) {
  const targetVersion = personalAutomationSchemaPhase === "prepare" ? 23 : SQLITE_EXECUTION_TASK_SCHEMA_VERSION;
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS execution_task_schema (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      version INTEGER NOT NULL
    );
  `);
  const schema = database.prepare("SELECT version FROM execution_task_schema WHERE singleton = 1").get();
  if (!schema) {
    database.exec("BEGIN IMMEDIATE");
    try {
      createExecutionTaskSchemaV21(database);
      createGroupSchemaV22(database);
      if (targetVersion >= 25) createGroupHistorySchemaV25(database);
      createRuntimeRequestMetricsSchemaV23(database);
      createPersonalAutomationSchema(database);
      database.prepare(`
        INSERT INTO execution_task_schema (singleton, version) VALUES (1, ?)
      `).run(targetVersion);
      database.exec("COMMIT");
      return;
    } catch (error) {
      rollbackIfActive(database);
      database.close();
      throw error;
    }
  }
  const migrations = new Map([
    [1, migrateExecutionTaskSchemaV1ToV2],
    [2, migrateExecutionTaskSchemaV2ToV3],
    [3, migrateExecutionTaskSchemaV3ToV4],
    [4, migrateExecutionTaskSchemaV4ToV5],
    [5, migrateExecutionTaskSchemaV5ToV6],
    [6, migrateExecutionTaskSchemaV6ToV7],
    [7, migrateExecutionTaskSchemaV7ToV8],
    [8, migrateExecutionTaskSchemaV8ToV9],
    [9, migrateExecutionTaskSchemaV9ToV10],
    [10, migrateExecutionTaskSchemaV10ToV11],
    [11, migrateExecutionTaskSchemaV11ToV12],
    [12, migrateExecutionTaskSchemaV12ToV13],
    [13, () => migrateExecutionTaskSchemaV13ToV14(database, { efficiencyFingerprintKey })],
    [14, () => migrateExecutionTaskSchemaV14ToV15(database, { efficiencyFingerprintKey })],
    [15, () => migrateExecutionTaskSchemaV15ToV16(database, { efficiencyFingerprintKey })],
    [16, () => migrateExecutionTaskSchemaV16ToV17(database, { efficiencyFingerprintKey })],
    [17, () => migrateExecutionTaskSchemaV17ToV18(database, { efficiencyFingerprintKey })],
    [18, () => migrateExecutionTaskSchemaV18ToV19(database, { efficiencyFingerprintKey })],
    [19, () => migrateExecutionTaskSchemaV19ToV20(database)],
    [20, () => migrateExecutionTaskSchemaV20ToV21(database)],
    [21, () => migrateExecutionTaskSchemaV21ToV22(database)],
    [22, () => migrateExecutionTaskSchemaV22ToV23(database)],
    [23, () => migrateExecutionTaskSchemaV23ToV24(database)],
    [24, () => migrateExecutionTaskSchemaV24ToV25(database)],
  ]);
  let version = Number(schema.version);
  while (version < targetVersion) {
    const migrate = migrations.get(version);
    if (typeof migrate !== "function") break;
    if (version >= 13) migrate();
    else migrate(database);
    version += 1;
  }
  if ([SQLITE_EXECUTION_TASK_SCHEMA_VERSION, 26].includes(version) || ([23, 24].includes(version) && targetVersion === 23)) {
    try {
      if (version === 23) {
        database.exec("BEGIN IMMEDIATE");
        ensurePersonalAutomationSchema(database);
        database.exec("COMMIT");
      }
      createExecutionTaskSchemaV5(database);
      validateExecutionTaskSchemaV6(database);
      validateExecutionTaskSchemaV7(database);
      validateExecutionTaskSchemaV8(database);
      validateExecutionTaskSchemaV9(database);
      validateExecutionTaskSchemaV10(database);
      validateExecutionTaskSchemaV11(database);
      validateExecutionTaskSchemaV12(database);
      validateRuntimeSafeProvenanceSchemaV13(database);
      validateRuntimeToolEfficiencySchemaV14(database, { fingerprintKey: efficiencyFingerprintKey });
      validateRuntimeTaskQueueSchemaV15(database);
      validateExecutionTaskSchemaV16(database);
      validateOpsIncidentDiagnosisSchemaV19(database);
      validateDesktopSandboxDispatchAttemptSchemaV21(database);
      validateGroupSchemaV22(database);
      if (version >= 25) validateGroupHistorySchemaV25(database);
      const goalBindingPrepared = database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_goal_task_bindings'").get();
      if (version >= 26 || goalBindingPrepared) validateWorkGoalBindingSchemaV26(database, { requireEmpty: version < 26 });
      validateRuntimeRequestMetricsSchemaV23(database);
      validatePersonalAutomationSchema(database);
      return;
    } catch (error) {
      rollbackIfActive(database);
      database.close();
      throw error;
    }
  }
  database.close();
  throw executionTaskError(
    "execution_task_schema_unsupported",
    "execution task SQLite schema version is unsupported",
  );
}


export { initializeDatabase };
