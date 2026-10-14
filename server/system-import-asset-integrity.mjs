// Publishing/updating governed assets does not delete their existing identities.
// There is no asset-deletion contract in these import/review APIs.
const durableCollections = [
  "digitalEmployeeReviews", "mvpDigitalEmployeeStates", "mvpSkillPublications",
  "publishedBusinessSkills", "runtimeSkillProjections", "catalogSkillReviewStates",
];

export function assertGovernanceAssetsRetained(previous, next) {
  for (const collection of durableCollections) {
    if (Object.keys(previous[collection] || {}).some(id => !Object.hasOwn(next[collection] || {}, id))) {
      throw new Error("system_import_asset_removal_not_supported");
    }
  }
}
