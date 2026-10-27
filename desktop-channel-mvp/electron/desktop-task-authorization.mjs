const ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,159}$/;

function registerDesktopTaskAuthorizationIpc({ ipcMain, assertSender, actorContext, isExpectedActor, desktopFetch }) {
  ipcMain.handle("desktop:task-authorization", async (event, request = {}) => {
    assertSender(event);
    const actor = actorContext();
    if (!actor?.key) return { ok: false, error: "authentication_required" };
    try {
      if (!request || Object.keys(request).some(key => !["employeeId", "action", "input"].includes(key)) ||
        !ID.test(request.employeeId || "") || !["read", "confirmation", "change"].includes(request.action)) throw Error();
      const input = request.input;
      if (request.action !== "read" && (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).some(key => !(request.action === "confirmation" ? ["sessionId", "expectedRevision"] : ["sessionId", "expectedRevision", "mode", "token"]).includes(key)) ||
        !ID.test(input.sessionId || "") || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 || JSON.stringify(input).length > 2048)) throw Error();
      if (!isExpectedActor(actor.key, actor.version)) throw Error();
      const response = await desktopFetch(`/api/digital-employees/${encodeURIComponent(request.employeeId)}/task-authorization${request.action === "confirmation" ? "/confirmation" : ""}`, {
        method: { read: "GET", confirmation: "POST", change: "PATCH" }[request.action],
        headers: { Accept: "application/json", ...(request.action !== "read" ? { "Content-Type": "application/json" } : {}) },
        ...(request.action !== "read" ? { body: JSON.stringify(input) } : {}),
      });
      const data = await response.json();
      if (!isExpectedActor(actor.key, actor.version)) return { ok: false, error: "desktop_actor_changed" };
      if (!response.ok || !data?.ok) return { ok: false, error: /^task_authorization_[a-z_]+$/.test(data?.error || "") ? data.error : "task_authorization_unavailable" };
      if (request.action === "confirmation") {
        const proof = data.confirmation;
        if (!/^[a-f0-9]{64}$/.test(proof?.token || "") || !ID.test(proof?.sessionId || "") ||
          proof.sessionId !== input.sessionId || proof.expectedRevision !== input.expectedRevision || !Number.isFinite(Date.parse(proof.expiresAt))) throw Error();
        return { ok: true, confirmation: { token: proof.token, sessionId: proof.sessionId, expectedRevision: proof.expectedRevision, expiresAt: proof.expiresAt } };
      }
      const value = data.authorization;
      if (value?.contractVersion !== "task-local-authorization.v1" || value.scope !== "current_session_device_task_workspace" ||
        !["ask_user", "full_access"].includes(value.mode) || !ID.test(value.sessionId || "") || !Number.isSafeInteger(value.revision) || value.revision < 0 || value.autoReviewAvailable !== false) throw Error();
      return { ok: true, authorization: { contractVersion: value.contractVersion, scope: value.scope, mode: value.mode,
        revision: value.revision, sessionId: value.sessionId, autoReviewAvailable: false,
        reason: value.reason === "identity_or_permission_changed" ? value.reason : "" } };
    } catch { return { ok: false, error: "task_authorization_unavailable" }; }
  });
}
export { registerDesktopTaskAuthorizationIpc };
