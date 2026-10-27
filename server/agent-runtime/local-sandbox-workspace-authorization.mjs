import { managedSandboxToolAuthorizationContract } from "./managed-sandbox-execution-v1.mjs";
import { TASK_AUTHORIZATION_SCOPE } from "./task-authorization-contract.mjs";

const LOCAL_DELETE_TOOL_NAME = "managed_sandbox__delete_workspace_path";

function createLocalSandboxWorkspaceAuthorization({ resolveAuthorization, confirmationService, confirmation, confirmationContext, now = () => Date.now() } = {}) {
  return async toolCall => {
    const state = await resolveAuthorization();
    if (toolCall.name !== LOCAL_DELETE_TOOL_NAME) return { status: "blocked" };
    let decision;
    if (state.mode === "full_access" && state.scope === TASK_AUTHORIZATION_SCOPE) {
      decision = { status: "allowed", reason: "local_task_full_access" };
    } else {
      decision = confirmationService.authorizeOrRequest({ confirmation, context: confirmationContext,
        toolCall: { name: LOCAL_DELETE_TOOL_NAME, arguments: { relativePath: toolCall.arguments?.relativePath },
          toolId: "managed-sandbox-exec", operationId: "sandbox.workspace.delete", action: "delete",
          risk: "high", scope: ["current_task_workspace"], writebackBoundary: "none", displayName: "删除本机任务工作区内容" } });
    }
    if (decision.status !== "allowed") return decision;
    return { ...decision, toolContract: managedSandboxToolAuthorizationContract(), revalidateBeforeSubmit: async () => {
      const latest = await resolveAuthorization();
      if (decision.reason === "tool_call_confirmation_verified") return now() < Date.parse(decision.approvalValidBefore);
      return latest.mode === "full_access" && latest.scope === TASK_AUTHORIZATION_SCOPE;
    } };
  };
}
export { LOCAL_DELETE_TOOL_NAME, createLocalSandboxWorkspaceAuthorization };
