import { createSystemImportPersistence } from "./system-import-persistence.mjs";
import { createSkillAgentPreReviewService } from "./skill-agent-pre-review.mjs";
import { systemImportSnapshot, restoreSystemImportSnapshot } from "./system-import-state-store.mjs";

// One owner for governance state, rollback snapshots and its persistence revision.
// Backend selection is explicit; live state and handler Map identities stay here.
export function createSystemImportGovernanceRepository({ storePath, persistence = createSystemImportPersistence({ storePath }), initialSkills = [], cleanList, cleanText, draftId, getPreReviewWorkers }) {
  const loaded = persistence.load();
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
    ...state, governedSkillById, persistenceDescriptor: persistence.descriptor,
    persist() {
      const result = persistence.persist({ ...state, expectedRevision: revision, cleanText });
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
