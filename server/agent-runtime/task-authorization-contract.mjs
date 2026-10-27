const TASK_AUTHORIZATION_CONTRACT = "task-local-authorization.v1";
const TASK_AUTHORIZATION_SCOPE = "current_session_device_task_workspace";
const MODES = new Set(["ask_user", "full_access"]);
const DIGEST = /^[a-f0-9]{64}$/;

function normalizeTaskAuthorization(value) {
  if (value == null) return { contractVersion: TASK_AUTHORIZATION_CONTRACT, scope: TASK_AUTHORIZATION_SCOPE, mode: "ask_user", revision: 0 };
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    value.contractVersion !== TASK_AUTHORIZATION_CONTRACT || value.scope !== TASK_AUTHORIZATION_SCOPE ||
    !MODES.has(value.mode) || !Number.isSafeInteger(value.revision) || value.revision < 0) throw error("task_authorization_invalid");
  if (value.mode === "full_access" && (!DIGEST.test(value.actorDigest || "") || !DIGEST.test(value.permissionDigest || "") ||
    !Number.isFinite(Date.parse(value.confirmedAt || "")))) throw error("task_authorization_invalid");
  if (value.confirmation && (!DIGEST.test(value.confirmation.tokenDigest || "") || !DIGEST.test(value.confirmation.permissionDigest || "") ||
    !Number.isFinite(Date.parse(value.confirmation.expiresAt || "")))) throw error("task_authorization_invalid");
  return structuredClone(value);
}

function taskAuthorizationProjection(value, { actorDigest, permissionDigest } = {}) {
  const state = normalizeTaskAuthorization(value);
  const invalidated = state.mode === "full_access" && (state.actorDigest !== actorDigest || state.permissionDigest !== permissionDigest);
  return { contractVersion: TASK_AUTHORIZATION_CONTRACT, scope: TASK_AUTHORIZATION_SCOPE,
    mode: invalidated ? "ask_user" : state.mode, revision: state.revision,
    reason: invalidated ? "identity_or_permission_changed" : "", autoReviewAvailable: false };
}

function error(code) { return Object.assign(new Error(code), { code }); }

export { TASK_AUTHORIZATION_CONTRACT, TASK_AUTHORIZATION_SCOPE, normalizeTaskAuthorization, taskAuthorizationProjection };
