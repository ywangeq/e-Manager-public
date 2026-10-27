import { createTaskAuthorizationService } from "../agent-runtime/task-authorization-service.mjs";

function createTaskAuthorizationRoutes({ requireSession, sendJson, readJsonBody, currentDigitalEmployees,
  canInvokeDigitalEmployee, resolveSessionRoute, sessionRepository, permissionDigest } = {}) {
  const service = createTaskAuthorizationService({ sessionRepository });
  async function handle(req, res, employeeId, action = "") {
    const actor = requireSession(req, res);
    if (!actor) return null;
    const employee = currentDigitalEmployees().find(item => item.id === employeeId);
    if (!employee) return sendJson(res, 404, { ok: false, error: "digital_employee_not_found" });
    if (!canInvokeDigitalEmployee?.({ channelId: "desktop", employee, session: actor })) return sendJson(res, 403, { ok: false, error: "digital_employee_access_required" });
    const route = resolveSessionRoute({ channelId: "desktop", employeeId, session: actor });
    const actorPermissionDigest = permissionDigest(actor);
    try {
      if (req.method === "GET" && !action) return sendJson(res, 200, { ok: true,
        authorization: await service.current({ route, permissionDigest: actorPermissionDigest, open: true }) });
      const input = await readJsonBody(req, 4096);
      const keys = action === "confirmation" ? ["sessionId", "expectedRevision"] : ["sessionId", "expectedRevision", "mode", "token"];
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key)) ||
        typeof input.sessionId !== "string" || !input.sessionId || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
        return sendJson(res, 422, { ok: false, error: "task_authorization_input_invalid" });
      }
      const currentActor = requireSession(req, res);
      if (!currentActor) return null;
      const currentRoute = resolveSessionRoute({ channelId: "desktop", employeeId, session: currentActor });
      const currentEmployee = currentDigitalEmployees().find(item => item.id === employeeId);
      if (currentRoute.routeDigest !== route.routeDigest || permissionDigest(currentActor) !== actorPermissionDigest ||
        !currentEmployee || !canInvokeDigitalEmployee?.({ channelId: "desktop", employee: currentEmployee, session: currentActor })) {
        return sendJson(res, 403, { ok: false, error: "task_authorization_identity_changed" });
      }
      const parameters = { ...input, route, permissionDigest: actorPermissionDigest };
      return action === "confirmation"
        ? sendJson(res, 200, { ok: true, confirmation: await service.prepareConfirmation(parameters) })
        : sendJson(res, 200, { ok: true, authorization: await service.change(parameters) });
    } catch (error) {
      const code = String(error?.code || "");
      const known = ["task_authorization_conflict", "task_authorization_mode_unavailable", "task_authorization_confirmation_required", "session_route_mismatch"];
      return sendJson(res, known.includes(code) ? 409 : 503, { ok: false, error: known.includes(code) ? code : "task_authorization_unavailable" });
    }
  }
  return Object.freeze({ handle });
}
export { createTaskAuthorizationRoutes };
