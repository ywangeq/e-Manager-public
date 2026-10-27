import { taskAuthorizationProjection } from "./task-authorization-contract.mjs";

// Reads current authority, never a model/Skill/turn-supplied mode. Only task-local
// workspace callers use this resolver; it does not authorize business Tools.
function createLocalTaskAuthorizationResolver({ sessionRepository, runtimeTaskService, resolveRecoverySession,
  resolveSessionRoute, currentDigitalEmployees, canInvokeDigitalEmployee, permissionDigest, validateEmployee = () => true } = {}) {
  return async function resolve({ runtimeTask, session } = {}) {
    const taskId = runtimeTask?.taskId || runtimeTask?.id;
    const admission = taskId && runtimeTaskService?.readExecutionAdmission?.(taskId);
    const sessionId = admission?.routeBinding?.sessionId || runtimeTask?.sessionId;
    const stored = sessionId ? await sessionRepository.readSession(sessionId) : null;
    const deny = () => { throw Object.assign(new Error("task_authorization_execution_denied"), { code: "task_authorization_execution_denied" }); };
    if (sessionId && !stored) return deny();
    if (!admission || typeof resolveRecoverySession !== "function") return deny();
    const actor = await resolveRecoverySession(admission.actorLocator, { sessionId });
    if (!actor || permissionDigest(actor) !== admission.permissionDigest) return deny();
    const route = resolveSessionRoute({ channelId: admission.channelId, employeeId: stored.employeeId, session: actor });
    const latest = await sessionRepository.readCurrentSession(route);
    if (route.routeDigest !== admission.routeBinding.routeDigest || route.routeDigest !== stored.routeDigest ||
      latest?.sessionId !== sessionId) return deny();
    const employee = currentDigitalEmployees().find(item => item.id === stored.employeeId);
    if (!employee || employee.version !== admission.employeeVersion || !canInvokeDigitalEmployee?.({ channelId: admission.channelId, employee, session: actor }) || validateEmployee(employee) !== true) return deny();
    return { ...taskAuthorizationProjection(latest.taskAuthorization, { actorDigest: route.actorSubjectDigest, permissionDigest: permissionDigest(actor) }), legacy: !latest.taskAuthorization };
  };
}
export { createLocalTaskAuthorizationResolver };
