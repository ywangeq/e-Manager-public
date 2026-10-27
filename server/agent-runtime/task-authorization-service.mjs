import crypto from "node:crypto";
import { taskAuthorizationProjection } from "./task-authorization-contract.mjs";

function createTaskAuthorizationService({ sessionRepository, now = () => Date.now() } = {}) {
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");
  const conflict = () => { throw Object.assign(new Error("task_authorization_conflict"), { code: "task_authorization_conflict" }); };
  const project = (session, route, permissionDigest) => ({ ...taskAuthorizationProjection(session.taskAuthorization,
    { actorDigest: route.actorSubjectDigest, permissionDigest }), sessionId: session.sessionId });

  async function current({ route, permissionDigest, open = false }) {
    const session = open ? await sessionRepository.openSession({ route }) : await sessionRepository.readCurrentSession(route);
    if (!session || session.routeDigest !== route.routeDigest) throw Object.assign(new Error("task_authorization_session_unavailable"), { code: "task_authorization_session_unavailable" });
    return project(session, route, permissionDigest);
  }

  async function prepareConfirmation({ route, sessionId, permissionDigest, expectedRevision }) {
    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(now() + 60_000).toISOString();
    await sessionRepository.updateTaskAuthorization({ route, sessionId, update: state => {
      if (state.revision !== expectedRevision) return conflict();
      return { ...state, confirmation: { tokenDigest: digest(token), permissionDigest, expiresAt } };
    } });
    return { token, expiresAt, sessionId, expectedRevision };
  }

  async function change({ route, sessionId, permissionDigest, mode, expectedRevision, token = "" }) {
    if (!["ask_user", "full_access"].includes(mode)) throw Object.assign(new Error("task_authorization_mode_unavailable"), { code: "task_authorization_mode_unavailable" });
    const updated = await sessionRepository.updateTaskAuthorization({ route, sessionId, update: state => {
      if (state.revision !== expectedRevision) return conflict();
      if (mode === "full_access" && (!/^[a-f0-9]{64}$/.test(token) || state.confirmation?.tokenDigest !== digest(token) ||
        state.confirmation.permissionDigest !== permissionDigest || Date.parse(state.confirmation.expiresAt) <= now())) {
        throw Object.assign(new Error("task_authorization_confirmation_required"), { code: "task_authorization_confirmation_required" });
      }
      const { confirmation, ...previous } = state;
      return { ...previous, mode, revision: state.revision + 1,
        ...(mode === "full_access" ? { actorDigest: route.actorSubjectDigest, permissionDigest, confirmedAt: new Date(now()).toISOString() } : {}) };
    } });
    return project(updated, route, permissionDigest);
  }
  return Object.freeze({ current, prepareConfirmation, change });
}
export { createTaskAuthorizationService };
