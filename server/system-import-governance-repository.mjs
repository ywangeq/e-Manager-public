import { createSkillAgentPreReviewService } from "./skill-agent-pre-review.mjs";
import { loadSystemImportStore, persistSystemImportStore, systemImportSnapshot, restoreSystemImportSnapshot } from "./system-import-state-store.mjs";

// One owner for governance state, rollback snapshots and its persistence revision.
// Storage remains the existing format; asset-level storage migration is separate.
export function createSystemImportGovernanceRepository({ storePath, initialSkills = [], cleanList, cleanText, draftId, getPreReviewWorkers }) {
  const loaded = loadSystemImportStore(storePath);
  let revision = loaded.storeRevision;
  const collections = Object.fromEntries([
    "importJobs", "skillEmployeeReviews", "mvpSkillPublications", "publishedBusinessSkills",
    "runtimeSkillProjections", "digitalEmployeeReviews", "mvpDigitalEmployeeStates", "catalogSkillReviewStates",
  ].map(name => [name, new Map(Object.entries(loaded[name] || {}))]));
  const governedSkillById = new Map(initialSkills.map(skill => [skill.id, skill]));
  collections.publishedBusinessSkills.forEach((skill, id) => governedSkillById.set(id, skill));
  const skillAgentPreReview = createSkillAgentPreReviewService({
    cleanList, cleanText, draftId, getPreReviewWorkers,
    initialExecutions: loaded.agentPreReviewExecutions || {},
    initialQualityEvents: loaded.agentPreReviewQualityEvents || {},
  });
  const state = { ...collections, skillAgentPreReview };
  return Object.freeze({
    ...state, governedSkillById,
    persist() {
      const result = persistSystemImportStore({ ...state, storePath, expectedRevision: revision, cleanText });
      if (result.ok) revision = result.storeRevision;
      return result;
    },
    snapshot() {
      return { ...systemImportSnapshot(state), governedSkills: Object.fromEntries(governedSkillById.entries()) };
    },
    restore(snapshot = {}) {
      restoreSystemImportSnapshot({ ...state, snapshot });
      governedSkillById.clear();
      Object.entries(snapshot.governedSkills || {}).forEach(([id, skill]) => governedSkillById.set(id, skill));
    },
  });
}
