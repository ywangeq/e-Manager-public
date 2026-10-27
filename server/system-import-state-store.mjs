import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { assertGovernanceAssetsRetained } from "./system-import-asset-integrity.mjs";

export const SYSTEM_IMPORT_COLLECTIONS = ["importJobs", "skillEmployeeReviews", "mvpSkillPublications", "publishedBusinessSkills",
      "runtimeSkillProjections", "digitalEmployeeReviews", "mvpDigitalEmployeeStates", "catalogSkillReviewStates",
      "agentPreReviewExecutions", "agentPreReviewQualityEvents"];

const storeRevision = bytes => createHash("sha256").update(bytes).digest("hex");
export function loadSystemImportStore(storePath) {
  if (!storePath) return {};
  try {
    const raw = fs.readFileSync(storePath);
    if (!raw.length) throw new Error("system_import_store_empty");
    const text = raw.toString("utf8");
    if (!Buffer.from(text).equals(raw)) throw new Error("system_import_store_invalid_encoding");
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("system_import_store_invalid");
    const collections = SYSTEM_IMPORT_COLLECTIONS;
    // Existing v1 stores may omit later-added collections, but a present malformed
    // collection or an unrecognized envelope is never a valid empty store.
    if ((parsed.version !== undefined && parsed.version !== "system-import-state.v1") ||
      !collections.some(key => Object.hasOwn(parsed, key)) ||
      collections.some(key => Object.hasOwn(parsed, key) && (!parsed[key] || typeof parsed[key] !== "object" || Array.isArray(parsed[key])))) {
      throw new Error("system_import_store_invalid");
    }
    const state = normalizeSystemImportStoreState(parsed);
    Object.defineProperty(state, "storeRevision", { value: storeRevision(raw) });
    return state;
  } catch (error) {
    if (error.code === "ENOENT") {
      const state = {};
      Object.defineProperty(state, "storeRevision", { value: null });
      return state;
    }
    // A failed read is never an empty authority and must never enable a writer.
    throw new Error("system_import_store_load_failed", { cause: error });
  }
}

export function persistSystemImportStore({
  storePath,
  expectedRevision,
  importJobs,
  skillEmployeeReviews,
  mvpSkillPublications,
  publishedBusinessSkills,
  runtimeSkillProjections,
  digitalEmployeeReviews,
  mvpDigitalEmployeeStates,
  catalogSkillReviewStates,
  skillAgentPreReview,
  cleanText,
}) {
  if (!storePath) return { ok: true };
  const temporaryPath = `${storePath}.${randomUUID()}.tmp`;
  let committed = false;
  let lockFd;
  try {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    if (expectedRevision === undefined) throw new Error("system_import_store_revision_required");
    lockFd = fs.openSync(`${storePath}.lock`, "wx", 0o600);
    fs.writeFileSync(lockFd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
    let actualRevision = null;
    let previousBytes;
    try {
      const bytes = fs.readFileSync(storePath);
      actualRevision = storeRevision(bytes);
      previousBytes = bytes;
    }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (actualRevision !== expectedRevision) throw new Error("system_import_store_stale_writer");
    const previous = previousBytes ? JSON.parse(previousBytes.toString("utf8")) : {};
    const agentState = skillAgentPreReview.snapshot();
    const next = {
      ...previous,
      version: "system-import-state.v1",
      updatedAt: new Date().toISOString(),
      importJobs: Object.fromEntries(importJobs.entries()),
      skillEmployeeReviews: Object.fromEntries(skillEmployeeReviews.entries()),
      mvpSkillPublications: Object.fromEntries(mvpSkillPublications.entries()),
      publishedBusinessSkills: Object.fromEntries(publishedBusinessSkills.entries()),
      runtimeSkillProjections: Object.fromEntries(runtimeSkillProjections.entries()),
      digitalEmployeeReviews: Object.fromEntries(digitalEmployeeReviews.entries()),
      mvpDigitalEmployeeStates: Object.fromEntries(mvpDigitalEmployeeStates.entries()),
      catalogSkillReviewStates: Object.fromEntries(catalogSkillReviewStates.entries()),
      agentPreReviewExecutions: agentState.executions,
      agentPreReviewQualityEvents: agentState.qualityEvents,
    };
    assertGovernanceAssetsRetained(previous, next);
    fs.writeFileSync(
      temporaryPath,
      JSON.stringify(
        next,
        null,
        2,
      ),
    );
    fs.chmodSync(temporaryPath, 0o600);
    const fd = fs.openSync(temporaryPath, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporaryPath, storePath);
    committed = true;
    const directoryFd = fs.openSync(path.dirname(storePath), "r");
    try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
    return { ok: true, storeRevision: storeRevision(fs.readFileSync(storePath)) };
  } catch (error) {
    if (committed) {
      // Rename is the commit point. Returning failure would make callers restore
      // stale memory while other processes already see the new publication.
      // Stop this writer; the service supervisor reloads the disk authority.
      console.error("system_import_store_committed_durability_uncertain");
      process.exit(70);
    }
    console.warn(`[system-import] failed to persist system import store: ${error?.message || error}`);
    return { ok: false, error: cleanText(error?.message || error) };
  } finally {
    if (lockFd !== undefined) { fs.closeSync(lockFd); fs.rmSync(`${storePath}.lock`, { force: true }); }
    try { fs.rmSync(temporaryPath, { force: true }); } catch { /* A failed parent creation leaves no temporary file. */ }
  }
}

export function systemImportSnapshot({
  importJobs,
  skillEmployeeReviews,
  mvpSkillPublications,
  publishedBusinessSkills,
  runtimeSkillProjections,
  digitalEmployeeReviews,
  mvpDigitalEmployeeStates,
  catalogSkillReviewStates,
  skillAgentPreReview,
}) {
  const agentState = skillAgentPreReview.snapshot();
  return {
    importJobs: Object.fromEntries(importJobs.entries()),
    skillEmployeeReviews: Object.fromEntries(skillEmployeeReviews.entries()),
    mvpSkillPublications: Object.fromEntries(mvpSkillPublications.entries()),
    publishedBusinessSkills: Object.fromEntries(publishedBusinessSkills.entries()),
    runtimeSkillProjections: Object.fromEntries(runtimeSkillProjections.entries()),
    digitalEmployeeReviews: Object.fromEntries(digitalEmployeeReviews.entries()),
    mvpDigitalEmployeeStates: Object.fromEntries(mvpDigitalEmployeeStates.entries()),
    catalogSkillReviewStates: Object.fromEntries(catalogSkillReviewStates.entries()),
    agentPreReviewExecutions: agentState.executions,
    agentPreReviewQualityEvents: agentState.qualityEvents,
  };
}

export function restoreSystemImportSnapshot({
  snapshot = {},
  importJobs,
  skillEmployeeReviews,
  mvpSkillPublications,
  publishedBusinessSkills,
  runtimeSkillProjections,
  digitalEmployeeReviews,
  mvpDigitalEmployeeStates,
  catalogSkillReviewStates,
  skillAgentPreReview,
}) {
  replaceMap(importJobs, snapshot.importJobs);
  replaceMap(skillEmployeeReviews, snapshot.skillEmployeeReviews);
  replaceMap(mvpSkillPublications, snapshot.mvpSkillPublications);
  replaceMap(publishedBusinessSkills, snapshot.publishedBusinessSkills);
  replaceMap(runtimeSkillProjections, snapshot.runtimeSkillProjections);
  replaceMap(digitalEmployeeReviews, snapshot.digitalEmployeeReviews);
  replaceMap(mvpDigitalEmployeeStates, snapshot.mvpDigitalEmployeeStates);
  replaceMap(catalogSkillReviewStates, snapshot.catalogSkillReviewStates);
  skillAgentPreReview.restore({
    executions: snapshot.agentPreReviewExecutions || {},
    qualityEvents: snapshot.agentPreReviewQualityEvents || {},
  });
}

export function normalizeSystemImportStoreState(state = {}) {
  return {
    importJobs: plainObject(state.importJobs),
    skillEmployeeReviews: plainObject(state.skillEmployeeReviews),
    mvpSkillPublications: plainObject(state.mvpSkillPublications),
    publishedBusinessSkills: plainObject(state.publishedBusinessSkills),
    runtimeSkillProjections: plainObject(state.runtimeSkillProjections),
    digitalEmployeeReviews: plainObject(state.digitalEmployeeReviews),
    mvpDigitalEmployeeStates: plainObject(state.mvpDigitalEmployeeStates),
    catalogSkillReviewStates: plainObject(state.catalogSkillReviewStates),
    agentPreReviewExecutions: plainObject(state.agentPreReviewExecutions),
    agentPreReviewQualityEvents: plainObject(state.agentPreReviewQualityEvents),
  };
}

function plainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function replaceMap(target, values = {}) {
  target.clear();
  Object.entries(values || {}).forEach(([key, value]) => target.set(key, value));
}
