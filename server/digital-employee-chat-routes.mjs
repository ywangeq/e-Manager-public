import { conversationSubmissionStatus } from "./digital-employee-chat/conversation-submission-status.mjs";
import { createFeishuAuthorizationTool } from "./feishu-authorization-tool.mjs";
import { FEISHU_AUTHORIZATION_TOOL_ID } from "../desktop-channel-mvp/shared/feishu-authorization-operation.mjs";
import { matchesLocalScheduleConfigContext } from "../desktop-channel-mvp/shared/local-schedule-config-scope.mjs";
import { createLocalPersonalAutomationTool } from "./local-personal-automation-tool.mjs";
import { normalizeAgentExecutionBudget } from "./agent-runtime/agent-execution-budget.mjs";
import { createTaskAuthorizationRoutes } from "./digital-employee-chat/task-authorization-routes.mjs";
import { createLocalTaskAuthorizationResolver } from "./agent-runtime/local-task-authorization-resolver.mjs";
import { createLocalSandboxWorkspaceAuthorization } from "./agent-runtime/local-sandbox-workspace-authorization.mjs";
import { LOCAL_DELETE_TOOL_NAME } from "./agent-runtime/local-sandbox-workspace-authorization.mjs";
import { approvedDeviceWorkspaceDescriptor, isApprovedDeviceWorkspaceContinuation, verifyApprovedDeviceWorkspaceContinuation } from "./agent-runtime/approved-device-workspace-continuation.mjs";
import { conciseWorkItemTitle } from "./work-item-display.mjs";
import { normalizedOutputFormat } from "./agent-runtime/agent-output-format.mjs";
import { createPersonalAutomationTool } from "./personal-automation-tool.mjs";
import crypto from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isSameDigitalEmployeeIdentity } from "./digital-employee-identity-compatibility.mjs";
import { digitalEmployeeResponseInstructions } from "./agent-runtime/digital-employee-agent-prompt.mjs";
import { createDigitalEmployeeAgentExecutionService } from "./agent-runtime/digital-employee-agent-execution-service.mjs";
import { assembleDigitalEmployeeDependencyContext } from "./agent-runtime/dependency-context.mjs";
import { runCodexCliRuntime } from "./agent-runtime/codex-cli-runtime-adapter.mjs";
import { createDefaultProviderAdapterRegistry } from "./agent-runtime/openai-responses-provider-adapter.mjs";
import { createResponsesAgentRunner } from "./agent-runtime/responses-agent-runner.mjs";
import { executeRuntimeToolActivity } from "./agent-runtime/runtime-tool-activity-executor.mjs";
import { createRuntimeAdapterRegistry } from "./agent-runtime/runtime-adapter-registry.mjs";
import { createAgentTurnDispatcher } from "./agent-runtime/turn-dispatcher.mjs";
import { createEmployeeToolExecutor } from "./agent-runtime/employee-tool-executor.mjs";
import { createGroupPublishedArtifactToolExecutor } from "./agent-runtime/group-published-artifact-tool-executor.mjs";
import { createReferenceTaskInteractionService, referenceTaskConfirmationContext } from "./agent-runtime/reference-task-interactions.mjs";
import {
  resolveSkillToolCompletionContract,
  skillToolCompletionPolicies,
} from "./agent-runtime/skill-tool-completion-policy.mjs";
import {
  createFxiaokeCrmReadonlyToolExecutor,
  fxiaokeCrmActorAccessCheck,
  fxiaokeCrmCredentialsConfigured,
  readFxiaokeCrmCredentials,
} from "./agent-runtime/fxiaoke-crm-readonly-tool-executor.mjs";
import { constrainProviderTimeoutPolicy } from "./agent-runtime/provider-timeout-policy.mjs";
import { confirmationContext, confirmationSubmissionStatus, createAcceptedExecutionVerifier, findConfirmationTask } from "./digital-employee-chat/tool-confirmation-admission.mjs";
import { createToolCallConfirmationService } from "./agent-runtime/tool-call-confirmation-service.mjs";
import { createDesktopMaterialIntakeService } from "./agent-runtime/desktop-material-intake-service.mjs";
import { createTaskMaterialSetRecoveryService } from "./agent-runtime/task-material-set-recovery-service.mjs";
import { createTaskInputForkMaterialAdapter } from "./agent-runtime/task-input-fork-material-adapter.mjs";
import { createDeviceWorkspaceInputMaterialBindingDescriptor, normalizeMaterialBindingDescriptors, normalizeTaskMaterialBindingDescriptor } from "./agent-runtime/task-material-binding.mjs";
import { createMaterialToolExecutor } from "./agent-runtime/material-tool-executor.mjs";
import {
  createManagedSandboxExecToolExecutor,
  managedSandboxBinding,
  managedSandboxToolInvocationCheck,
} from "./agent-runtime/managed-sandbox-exec-tool-executor.mjs";
import { resolveSkillRuntimeProjection } from "./agent-runtime/skill-runtime-projection.mjs";
import { createContextEngine } from "./agent-runtime/runtime-context-engine.mjs";
import { createManagedContextCompactor } from "./agent-runtime/managed-context-compactor.mjs";
import { normalizeModelInputText } from "./agent-runtime/context-assembler.mjs";
import { createTiktokenEstimatorRegistry } from "./agent-runtime/token-estimator-registry.mjs";
import {
  assembleRuntimeConversationHistory,
  assertRuntimeConversationContext,
  createSessionTurnQueue,
  prepareRuntimeContextSource,
  selectRuntimeTaskHistory,
  recordRuntimeConversationInput,
  recordRuntimeConversationTaskOutput,
  recordRuntimeConversationTurn,
  readRuntimeConversationResult,
  submitRuntimeToolParameterContinuation,
} from "./agent-runtime/runtime-context-session.mjs";
import { createRuntimeTaskExecutionInputResolver } from "./agent-runtime/runtime-task-execution-input-resolver.mjs";
import { publishTaskOutputArtifacts } from "./agent-runtime/task-artifact-publication.mjs";
import { taskOutputManifestFromPublishedArtifacts } from "./agent-runtime/task-output-manifest.mjs";
import { createSkillHarnessRunner } from "./skill-harness-runner.mjs";
import {
  normalizeToolParameterCardSubmission,
} from "./agent-runtime/tool-parameter-card.mjs";
import { createToolParameterCardRouteSupport } from "./digital-employee-chat/tool-parameter-card-routes.mjs";
import { createPendingInteractionRoutes } from "./digital-employee-chat/pending-interaction-routes.mjs";
import { createTaskArtifactRouteSupport } from "./digital-employee-chat/task-artifact-routes.mjs";
import { presentRuntimeTasks } from "./digital-employee-chat/runtime-task-presentation.mjs";
import { buildDigitalEmployeeReferenceContext, buildDigitalEmployeeSafeContext } from "./digital-employee-chat/prompt-context.mjs";
import { canManageDigitalEmployeeRuntimeTasks, digitalEmployeeSessionAccess, recordDigitalEmployeeRuntimeCall } from "./digital-employee-chat/access-support.mjs";
import {
  agentToolActivityStep,
  appendTaskToolProgress,
  authorizeDesktopMaterialToolCall,
  chunkText,
  cleanEmployeeId,
  cleanRequestId,
  confirmedExternalEffectStopResult,
  credentialEventsFromRuntime,
  currentUserToolExecutionIdentity,
  desktopMaterialContractsCurrent,
  employeeDisplayName,
  employeeRuntimeInvocationCheck,
  employeeToolInvocationCheck,
  executionTaskEventActivity,
  executionTaskWaitHandoffPresentation,
  extractRecentTaskOutputEvidence,
  normalizeSessionTurns,
  normalizeToolConfirmation,
  operationReceiptContextFor,
  providerBudgetedMaxOutputTokens,
  providerRouteForEmployee,
  requireAdmissionTaskMatch,
  requestedModel,
  resolveProviderLease,
  resolveRuntimeAdapter,
  runtimePermissionDigest,
  runtimeRecoveryError,
  runtimeScopeInstruction,
  runtimeManagementMode,
  runtimeSessionKey,
  runtimeTaskAgentEvidence,
  safeAgentRuntimeExecutionSummary,
  safeConversationSessionSummary,
  safeCredentialChallengeError,
  safeDependencyContextSummary,
  safeModelError,
  safeProviderConnectionSummary,
  safeRuntimeEventSummary,
  safeRuntimeTaskSummary,
  safeWorkerPoolSummary,
  sanitizeDesktopMaterialContext,
  sendJson,
  sendSseError,
  sendTaskEventReadError,
  settlementForRecoveredTurn,
  startSse,
  step,
  toolConfirmationRequestsFromRuntime,
  workerQuotaLabel,
  writeSse,
  writeSseWithId,
} from "./digital-employee-chat/route-support.mjs";
const ASSISTANT_EMPLOYEE_ID = "enterprise-ai-copilot";
const DEFAULT_MODEL = "gpt-5.5";
const DEFAULT_REASONING_EFFORT = "medium";
export const FOREGROUND_TASK_WAIT_MS = 4 * 60_000;
const RUNTIME_TASK_MONITOR_PAGE_SIZE = 50;
const RUNTIME_TASK_MONITOR_MAX_OFFSET = 10_000;
export function createDigitalEmployeeChatHandlers({
  authorizeReferenceTaskArtifact = null,
  aiProviderCredentials = [],
  aiProviderRoutes = [],
  aiProviderWorkerPools = [],
  basicSkills = [],
  businessSkills = [],
  canInvokeDigitalEmployee,
  getBusinessSkills,
  getDigitalEmployees,
  getAiProviderCredentials = () => aiProviderCredentials,
  getAiProviderRoutes = () => aiProviderRoutes,
  cleanText,
  checkpointRepository = null,
  contextCompactionPolicy = null,
  contextCompactor = null,
  contextEngine = null,
  currentUserToolCredentialLeaseService = null,
  currentUserToolCredentialChallengeBroker = null,
  digitalEmployees = [],
  fxiaokeCrmAccessCheck = null,
  fxiaokeCrmBaseUrl = process.env.FXIAOKE_CRM_BASE_URL || "https://open.fxiaoke.com",
  fxiaokeCrmCredentialConfigured = null,
  fxiaokeCrmCredentialProvider = null,
  fxiaokeCrmCredentialStore = null,
  fxiaokeCrmFetchImpl = globalThis.fetch,
  fxiaokeCrmRequestTimeoutMs = 10_000,
  fxiaokeCrmServiceClient = null,
  desktopMaterialIntakeService = null,
  desktopSandboxDeviceSessionRegistry = null,
  sandboxExecPrepareService = null,
  deviceExecutionRuntimeTools = null,
  bindDeviceExecutionTask = null,
  taskMaterialSetRecoveryService = null,
  reusableArtifactMaterialService = null,
  hasPermission = () => false,
  idempotentEffectService = null,
  executionContinuationRepository = null,
  getPersonalAutomationService = () => null,
  managedOpenApiTools = [],
  operationReceiptProjector = null,
  providerCredentialSecretStore,
  providerAdapterRegistry = null,
  providerRequestQueue,
  providerRetryPolicy,
  persistentTaskExecution = false,
  readJsonBody,
  requireSession,
  resolveRuntimeTaskActorDisplayName = null,
  runtimeTaskActorDisplayNameTimeoutMs = 450,
  runtimePerformanceObserver = null,
  resolveRuntimeTaskBusinessReference = null,
  resolveRuntimeTaskSourceDisplayName = null,
  resolveSessionRoute = null,
  resolveRecoverySession = null,
  resolveTaskInput = null,
  runtimeEventStore,
  runtimeActivityRecorder = null,
  runtimeEfficiencyRecorder = null,
  responsesAgentRunner = null,
  agentExecutionService = null,
  runtimeTaskService = null,
  sessionRepository = null,
  sessionTurnQueue = null,
  sleep,
  skillHarnessRunner = null,
  tokenEstimatorRegistry = null,
  toolConfirmationService = null,
  toolConfirmationRepository = null,
  toolParameterContinuationRepository = null,
  taskArtifactService = null,
  getGroupExecutionContext = () => null,
  getGroupTaskRepository = () => null,
  getGroupInteractionService = () => null,
}) {
  if (!sessionRepository || typeof resolveSessionRoute !== "function") {
    throw new TypeError("digital employee chat requires session foundation repository and route resolver");
  }
  const parameterCardRoutes = createToolParameterCardRouteSupport({ canInvokeDigitalEmployee, currentDigitalEmployees, repository: toolParameterContinuationRepository, requireSession, resolveSessionRoute, sessionRepository, sendJson, cleanEmployeeId });
  const taskAuthorizationRoutes = createTaskAuthorizationRoutes({ requireSession, sendJson, readJsonBody,
    currentDigitalEmployees, canInvokeDigitalEmployee, resolveSessionRoute, sessionRepository, permissionDigest: runtimePermissionDigest });
  const resolveLocalTaskAuthorization = createLocalTaskAuthorizationResolver({ sessionRepository, runtimeTaskService,
    resolveRecoverySession, resolveSessionRoute, currentDigitalEmployees, canInvokeDigitalEmployee, permissionDigest: runtimePermissionDigest,
    validateEmployee: employee => Boolean(managedSandboxBinding(employee)) });
  const taskArtifactRoutes = createTaskArtifactRouteSupport({
    authorizeReferenceTaskArtifact,
    canInvokeDigitalEmployee,
    cleanEmployeeId,
    currentDigitalEmployees,
    requireSession,
    resolveSessionRoute,
    sendJson,
    sessionRepository,
    reusableArtifactMaterialService,
    taskArtifactService,
  });
  const sessionAccess = (session) => digitalEmployeeSessionAccess(session, hasPermission);
  const canManageRuntimeTasks = (session = {}, employee = {}) => canManageDigitalEmployeeRuntimeTasks({ employee, hasPermission, session, cleanEmployeeId });
  const recordDigitalEmployeeRuntimeEvent = (input = {}) => recordDigitalEmployeeRuntimeCall({ ...input, runtimeEventStore, employeeDisplayName, resolveRuntimeAdapter });
  const effectiveSessionTurnQueue = sessionTurnQueue || createSessionTurnQueue();
  const effectiveTokenEstimatorRegistry = tokenEstimatorRegistry || createTiktokenEstimatorRegistry();
  const effectiveContextEngine = contextEngine || createContextEngine({ estimators: effectiveTokenEstimatorRegistry });
  const effectiveProviderAdapterRegistry = providerAdapterRegistry || createDefaultProviderAdapterRegistry();
  const effectiveToolConfirmationService = toolConfirmationService || createToolCallConfirmationService({ repository: toolConfirmationRepository, verifyAcceptedExecution: createAcceptedExecutionVerifier(runtimeTaskService) });
  const pendingInteractionRoutes = createPendingInteractionRoutes({requireSession,sendJson,currentDigitalEmployees,canInvokeDigitalEmployee,resolveSessionRoute,sessionRepository,
    parameterRepository:toolParameterContinuationRepository,confirmationService:effectiveToolConfirmationService,cleanEmployeeId,
    listReferenceInteractions:session=>getGroupInteractionService()?.listForSession(session)||[]});
  const effectiveDesktopMaterialIntakeService = desktopMaterialIntakeService || createDesktopMaterialIntakeService();
  const materialRecoveryAdapters = [
      {
        adapterId: "device-workspace-input.v1",
        delivery: "device_deferred",
        mountOrder: 0,
      },
      {
        adapterId: "desktop-material-intake.v1",
        mountOrder: 10,
        recover: ({ binding, taskId }) => effectiveDesktopMaterialIntakeService.recoverBoundIntake({ binding, taskId }),
      },
      {
        adapterId: "reusable-artifact-library.v1",
        mountOrder: 20,
        recover: ({ binding, taskId }) => reusableArtifactMaterialService?.recoverBoundMaterial?.({ binding, taskId }) || null,
      },
  ];
  const effectiveTaskMaterialSetRecoveryService = taskMaterialSetRecoveryService || createTaskMaterialSetRecoveryService({ adapters: materialRecoveryAdapters });
  const effectiveFxiaokeCrmCredentialConfigured = typeof fxiaokeCrmCredentialConfigured === "boolean"
    ? fxiaokeCrmCredentialConfigured
    : Boolean(fxiaokeCrmCredentialStore?.isConfigured?.() || fxiaokeCrmCredentialsConfigured(process.env));
  const effectiveFxiaokeCrmAccessCheck = fxiaokeCrmAccessCheck || ((context) => fxiaokeCrmActorAccessCheck(
    context,
    process.env,
    { credentialConfigured: effectiveFxiaokeCrmCredentialConfigured },
  ));
  const effectiveFxiaokeCrmCredentialProvider = fxiaokeCrmCredentialProvider || ((context) => (
    effectiveFxiaokeCrmAccessCheck(context).status === "allowed"
      ? fxiaokeCrmCredentialStore?.getCredentials?.() || readFxiaokeCrmCredentials(process.env)
      : null
  ));
  const effectiveSkillHarnessRunner = skillHarnessRunner || createSkillHarnessRunner({
    getPublishedSkills: (options = {}) => typeof getBusinessSkills === "function" ? getBusinessSkills(options) : businessSkills,
  });
  const effectiveResponsesAgentRunner = responsesAgentRunner || createResponsesAgentRunner({
    providerAdapterRegistry: effectiveProviderAdapterRegistry,
    ...(providerRequestQueue ? { providerRequestQueue } : {}),
    retryPolicy: providerRetryPolicy,
    isTaskCancellationRequested: (task) => runtimeTaskService?.isCancellationRequested?.(task) === true,
    ...(sleep ? { sleep } : {}),
  });
  const effectiveAgentExecutionService = agentExecutionService ||
    createDigitalEmployeeAgentExecutionService({ agentRunner: effectiveResponsesAgentRunner });
  const transientCredentialEventsByTaskId = new Map();
  const managedChatAdapterId = "managed-digital-employee-chat";
  const runtimeAdapterRegistry = createRuntimeAdapterRegistry({
    adapters: [{
      id: managedChatAdapterId,
      kind: "managed_digital_employee_chat",
      runTurn: runManagedEmployeeTurn,
    }],
    defaultAdapterId: managedChatAdapterId,
  });
  const turnDispatcher = createAgentTurnDispatcher({
    buildInvocationCheck: ({ employee = {} } = {}) => employeeRuntimeInvocationCheck(employee),
    buildToolInvocationCheck: ({ allOperations = [], employee = {}, operation = null, toolCall = {}, turn = {} } = {}) => employeeToolInvocationCheck({
      allOperations,
      confirmation: turn.toolConfirmation,
      confirmationContext: turn.confirmationContext,
      confirmationService: effectiveToolConfirmationService,
      employee,
      operation,
      toolCall,
      sandboxInvocationCheck: managedSandboxToolInvocationCheck,
    }),
    resolveDependencyContext: ({ connection = {}, employee = {}, runtimeTask = null } = {}) => assembleDigitalEmployeeDependencyContext({
      runtimeTask,
      businessSkills: [...basicSkills, ...currentBusinessSkillsList()],
      channel: {
        channel: connection.channelId || connection.channel,
        sourceSystemId: connection.sourceSystemId,
        status: connection.status,
        receiveMode: connection.receiveMode,
      },
      employee,
      getBusinessSkills: (options) => [...basicSkills, ...currentBusinessSkillsList(options)],
    }),
    runtimeAdapterRegistry,
  });
  const executionInputResolver = createRuntimeTaskExecutionInputResolver({
    sessionRepository,
    resolveByTaskType: resolveTaskInput,
    resolveEmployee: async (employeeId) => currentDigitalEmployees().find((item) => item.id === employeeId) || null,
  });
  return {
    async runInternalAgentTurn({ session, employeeId, message, outputFormat = null, requestId, signal = null, taskExecutionMaxMs = null, executionBudget = null, conversationScope = "" } = {}) {
      if (!session || !employeeId || !message || !requestId) throw runtimeRecoveryError("agent_turn_input_invalid");
      if (!persistentTaskExecution || !runtimeTaskService?.waitForConversationTask) throw runtimeRecoveryError("agent_turn_persistent_runtime_required");
      if (signal?.aborted) throw runtimeRecoveryError("agent_turn_canceled");
      const budget = normalizeAgentExecutionBudget(executionBudget);
      const format = outputFormat == null ? null : normalizedOutputFormat(outputFormat);
      let payload = "", taskId = "";
      const cancel = () => {
        if (taskId) runtimeTaskService.cancelTask({ actor: session, employeeId, taskId, reasonCode: "operator_requested" });
      };
      const response = {
        setHeader() {}, writeHead() {}, flushHeaders() {},
        write(chunk) {
          const text = String(chunk);
          payload += text;
          if (Buffer.byteLength(payload, "utf8") > 2 * 1024 * 1024) {
            cancel(); throw runtimeRecoveryError("agent_turn_output_too_large");
          }
          const meta = !taskId && payload.match(/event: meta\ndata: ([^\n]+)\n\n/);
          if (meta) { taskId = JSON.parse(meta[1]).taskId || ""; if (signal?.aborted) cancel(); }
        },
        end(chunk) { if (chunk) this.write(chunk); },
      };
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        await streamDigitalEmployeeChat({ method: "POST", headers: {} }, response, employeeId, {
          session, input: { message, outputFormat: format, executionBudget: budget, channelId: "management_console", requestId }, signal, taskExecutionMaxMs, conversationScope,
        });
        if (signal?.aborted) throw runtimeRecoveryError("agent_turn_canceled");
        const events = [...payload.matchAll(/event: (\w+)\ndata: ([^\n]+)/g)].map(match => ({ type: match[1], data: JSON.parse(match[2]) }));
        const done = events.findLast(event => event.type === "done")?.data;
        if (done?.followTask && taskId) {
          const pending = runtimeRecoveryError("agent_turn_pending");
          pending.taskId = taskId;
          throw pending;
        }
        if (!done?.ok) {
          const failure = events.findLast(event => event.type === "error")?.data;
          const jsonError = !events.length && payload ? JSON.parse(payload)?.error : null;
          throw runtimeRecoveryError(failure?.code || jsonError || "agent_turn_failed");
        }
        return Object.freeze({ text: events.filter(event => event.type === "delta").map(event => event.data.text || "").join(""),
          runtimeTask: done.runtimeTask, conversationSession: done.conversationSession });
      } finally { signal?.removeEventListener("abort", cancel); }
    },
    async handle(req, res, url) {
      if (req.method === "GET" && url.pathname === "/api/tool-credential-challenges/pending") {
        return pollCurrentUserToolCredentialChallenge(req, res, url);
      }
      const credentialChallengeResponseMatch = url.pathname.match(/^\/api\/tool-credential-challenges\/([^/]+)\/response$/);
      if (req.method === "POST" && credentialChallengeResponseMatch) {
        return submitCurrentUserToolCredentialChallenge(req, res, credentialChallengeResponseMatch[1]);
      }
      const desktopMaterialIntakeMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/desktop-material-intakes$/);
      if (req.method === "POST" && desktopMaterialIntakeMatch) {
        return createDesktopMaterialIntake(req, res, desktopMaterialIntakeMatch[1]);
      }
      const localPeriodicMatch=url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/local-periodic-task$/);
      if(req.method==="POST" && localPeriodicMatch)return streamDigitalEmployeeChat(req,res,localPeriodicMatch[1],null,true);
      const employeeChatMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/chat$/);
      const authorizationMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/task-authorization(?:\/(confirmation))?$/);
      if (authorizationMatch && ((req.method === "GET" || req.method === "PATCH") && !authorizationMatch[2] || req.method === "POST" && authorizationMatch[2])) {
        return taskAuthorizationRoutes.handle(req, res, cleanEmployeeId(authorizationMatch[1]), authorizationMatch[2] || "");
      }
      if (req.method === "POST" && employeeChatMatch) {
        return streamDigitalEmployeeChat(req, res, employeeChatMatch[1]);
      }
      if (req.method === "GET" && url.pathname === "/api/me/runtime-tasks") {
        return listCurrentUserRuntimeTasks(req, res);
      }
      if (req.method === "PATCH" && url.pathname === "/api/me/runtime-tasks/queue") {
        return reorderCurrentUserRuntimeTaskQueue(req, res);
      }
      const confirmationStatusMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/tool-confirmations\/([^/]+)\/submission$/);
      if (req.method === "GET" && confirmationStatusMatch) {
        return readToolConfirmationSubmission(req, res, url, confirmationStatusMatch[1], confirmationStatusMatch[2]);
      }
      const toolParameterCardsMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/tool-parameter-cards$/);
      if (req.method === "GET" && url.pathname === "/api/me/pending-interactions") return pendingInteractionRoutes.list(req,res);
      const pendingInteractionsMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/pending-interactions$/);
      if (req.method === "GET" && pendingInteractionsMatch) return pendingInteractionRoutes.list(req,res,pendingInteractionsMatch[1]);
      if (req.method === "GET" && toolParameterCardsMatch) {
        return parameterCardRoutes.list(req, res, toolParameterCardsMatch[1]);
      }
      const submissionStatusMatch=url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/conversation-submission$/);
      if(req.method==="GET" && submissionStatusMatch)return readConversationSubmission(req,res,url,submissionStatusMatch[1]);
      const runtimeTasksMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/runtime-tasks$/);
      if (req.method === "GET" && runtimeTasksMatch) {
        return listDigitalEmployeeRuntimeTasks(req, res, runtimeTasksMatch[1], url);
      }
      const runtimeTaskEventsMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/runtime-tasks\/([^/]+)\/events$/);
      if (req.method === "GET" && runtimeTaskEventsMatch) {
        return readDigitalEmployeeRuntimeTaskEvents(req, res, url, runtimeTaskEventsMatch[1], runtimeTaskEventsMatch[2]);
      }
      const runtimeTaskResultMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/runtime-tasks\/([^/]+)\/result$/);
      if (req.method === "GET" && runtimeTaskResultMatch) {
        return readDigitalEmployeeRuntimeTaskResult(req, res, runtimeTaskResultMatch[1], runtimeTaskResultMatch[2]);
      }
      const runtimeTaskArtifactContentMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/runtime-tasks\/([^/]+)\/artifacts\/([^/]+)\/content$/);
      if (req.method === "GET" && runtimeTaskArtifactContentMatch) {
        return taskArtifactRoutes.stream(req, res, runtimeTaskArtifactContentMatch[1], runtimeTaskArtifactContentMatch[2], runtimeTaskArtifactContentMatch[3]);
      }
      const reusableArtifactSaveMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/runtime-tasks\/([^/]+)\/artifacts\/([^/]+)\/reusable-material$/);
      if (req.method === "POST" && reusableArtifactSaveMatch) {
        return taskArtifactRoutes.saveReusable(req, res, reusableArtifactSaveMatch[1], reusableArtifactSaveMatch[2], reusableArtifactSaveMatch[3]);
      }
      const runtimeTaskArtifactMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/runtime-tasks\/([^/]+)\/artifacts\/([^/]+)$/);
      if (req.method === "GET" && runtimeTaskArtifactMatch) {
        return taskArtifactRoutes.describe(req, res, runtimeTaskArtifactMatch[1], runtimeTaskArtifactMatch[2], runtimeTaskArtifactMatch[3]);
      }
      const reusableMaterialsMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/reusable-materials$/);
      if (req.method === "GET" && reusableMaterialsMatch) {
        return taskArtifactRoutes.listReusable(req, res, reusableMaterialsMatch[1], { includeSource: url.searchParams.get("includeSource") === "1" });
      }
      const cancelTaskMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/runtime-tasks\/([^/]+)\/cancel$/);
      if (req.method === "POST" && cancelTaskMatch) {
        return cancelDigitalEmployeeRuntimeTask(req, res, cancelTaskMatch[1], cancelTaskMatch[2]);
      }
      const feedbackTaskMatch = url.pathname.match(/^\/api\/digital-employees\/([^/]+)\/runtime-tasks\/([^/]+)\/feedback$/);
      if (req.method === "POST" && feedbackTaskMatch) {
        return submitDigitalEmployeeRuntimeTaskFeedback(req, res, feedbackTaskMatch[1], feedbackTaskMatch[2]);
      }
      return undefined;
    },
    resolvePersistentTaskExecutor(task) {
      if (!["desktop", "management_console"].includes(task?.channelId)) return null;
      if (task.taskType === "desktop_material_chat") {
        return (ownership) => recoverPersistentTextTask(task, ownership, { materialRequired: true });
      }
      if (task.taskType !== "digital_employee_chat") return null;
      return (ownership) => recoverPersistentTextTask(task, ownership);
    },
    createReferenceTaskInteractions: options => createReferenceTaskInteractionService({...options,
      parameterRepository:toolParameterContinuationRepository,confirmationService:effectiveToolConfirmationService}),
    async createGroupToolExecutor({ employee, executionIdentity, dependencyContext, task, ownership, context, consultationToolExecutor = null } = {}) {
      if (!employee || !task || !dependencyContext) throw new TypeError("group_tool_executor_context_required");
      const reservedOutput = output => {
        const name = String(output?.relativePath || "").split(/[\\/]/).pop();
        return name === "group-result.md" || name.startsWith("group-consultation-");
      };
      const reservedOutputResult = () => ({ ok: false, status: "blocked", toolId: "workspace-files",
        error: "workspace_output_path_rejected", summary: "该文件名由平台用于任务结果或咨询证据，请另选交付文件名。" });
      const decision = {
        authorizationEmployee: employee,
        dependencyContext,
        connection: { channelId: task.channelId, sourceSystemId: task.sourceSystemId, status: "active", receiveMode: "group" },
        turn: { text: "", toolConfirmation: null, confirmationContext: referenceTaskConfirmationContext(task) },
      };
      const groupArtifacts = createGroupPublishedArtifactToolExecutor({
        contextResolver: getGroupExecutionContext(), taskArtifactService, taskRepository: getGroupTaskRepository(),
        authorizeSourceArtifact: consultationToolExecutor?.authorizePublishedArtifact,
        authorizeSourceStep: ({ step, session }) => {
          const source = currentDigitalEmployees().find(item => item.id === step.employeeId && String(item.version) === step.employeeVersion);
          return Boolean(source && typeof canInvokeDigitalEmployee === "function" && canInvokeDigitalEmployee({ channelId: "desktop", employee: source, session }));
        },
        actor: executionIdentity?.actor, session: executionIdentity?.session, task, context,
      });
      const materialBindings = runtimeTaskService?.readTaskMaterialBindings?.(task.taskId, {
        tenantScope: task.tenantScope,
      }) || [];
      const groupMaterialRecovery = taskMaterialSetRecoveryService || createTaskMaterialSetRecoveryService({
        adapters: [...materialRecoveryAdapters, createTaskInputForkMaterialAdapter({
          readTask: (id, options) => getGroupTaskRepository()?.get(id, options),
          readBindings: (id, options) => runtimeTaskService?.readTaskMaterialBindings?.(id, options) || [],
          recoverSource: ({ binding, taskId }) => effectiveTaskMaterialSetRecoveryService.recover({ bindings: [binding], taskId }),
          authorizeSource: async () => {
            if (ownership?.isCancellationRequested?.()) return false;
            const latest = await getGroupExecutionContext()?.resolve?.({ task, actor: executionIdentity?.actor, session: executionIdentity?.session });
            return latest?.taskId === context.taskId && latest?.runId === context.runId &&
              latest?.planId === context.planId && latest?.planRevision === context.planRevision && latest?.stepId === context.stepId;
          },
        })],
      });
      const materialIntake = materialBindings.length
        ? await groupMaterialRecovery.recover({ bindings: materialBindings, taskId: task.taskId })
        : null;
      const materialToolExecutor = materialIntake ? await createRecoveredMaterialToolExecutor({
        dependencyContext,
        employee,
        materialIntake,
        runtimeTask: ownership?.task || task,
      }) : null;
      const publishedMaterialOutputs = new WeakSet();
      const scopedMaterialToolExecutor = materialToolExecutor ? {
        ...materialToolExecutor,
        async execute(toolCall, options = {}) {
          if (options.signal?.aborted || ownership?.isCancellationRequested?.()) {
            return { ok: false, status: "blocked", error: "agent_turn_canceled" };
          }
          try {
            const current = await getGroupExecutionContext()?.resolve?.({
              task,
              actor: executionIdentity?.actor,
              session: executionIdentity?.session,
            });
            if (!current || current.taskId !== context.taskId || current.runId !== context.runId ||
              current.planId !== context.planId || current.planRevision !== context.planRevision ||
              current.stepId !== context.stepId) {
              return { ok: false, status: "blocked", error: "group_execution_context_changed" };
            }
          } catch {
            return { ok: false, status: "blocked", error: "group_execution_context_changed" };
          }
          if (toolCall.name === "write_workspace_text" && reservedOutput(toolCall.arguments)) return reservedOutputResult();
          const result = await materialToolExecutor.execute(toolCall, options);
          // Publish declared outputs while the producing lease is live. The
          // canonical Artifact repository survives dependency waits/restarts.
          for (const output of materialToolExecutor.availableOutputArtifacts?.() || []) {
            if (publishedMaterialOutputs.has(output)) continue;
            if (reservedOutput(output)) {
              publishedMaterialOutputs.add(output);
              return reservedOutputResult();
            }
            const latest = await getGroupExecutionContext()?.resolve?.({
              task, actor: executionIdentity?.actor, session: executionIdentity?.session,
            });
            if (latest?.taskId !== context.taskId || latest?.runId !== context.runId ||
                latest?.planRevision !== context.planRevision || latest?.stepId !== context.stepId) {
              throw new Error("group_execution_context_changed");
            }
            await publishTaskOutputArtifacts({ artifacts: [output], executionOwnership: ownership, taskArtifactService });
            publishedMaterialOutputs.add(output);
          }
          return result;
        },
      } : null;
      let toolExecutor;
      try {
        toolExecutor = await createEmployeeToolExecutor({
          additionalExecutors: [groupArtifacts, consultationToolExecutor, scopedMaterialToolExecutor, deviceExecutionRuntimeTools?.createForTask({
            employee, session: executionIdentity?.session, task, ownership,
            authorizeToolCall: (toolCall, operation, allOperations) => turnDispatcher.authorizeToolCall({ allOperations, decision, operation, toolCall }),
          })].filter(Boolean),
          authorizeToolCall: (toolCall, operation, allOperations) => turnDispatcher.authorizeToolCall({ allOperations, decision, operation, toolCall }),
          currentUserToolCredentialLeaseService,
          defaultOperationReceiptContext: operationReceiptContextFor(ownership),
          employee,
          executionIdentity: currentUserToolExecutionIdentity(executionIdentity?.session, executionIdentity?.actor),
          idempotentEffectService,
          managedOpenApiTools,
          materialInputs: materialIntake?.items || [],
          operationReceiptProjector,
          toolCompletionPolicies: skillToolCompletionPolicies(dependencyContext.callableSkills),
        });
      } catch (error) {
        await materialToolExecutor?.dispose?.().catch(() => {});
        throw error;
      }
      const composed = materialToolExecutor
        ? { ...toolExecutor,
          publishedArtifacts: () => getGroupTaskRepository()?.listArtifacts({ tenantScope: task.tenantScope, taskId: task.taskId }) || [],
          dispose: () => materialToolExecutor.dispose() }
        : toolExecutor;
      return getGroupInteractionService()?.wrap({task,executor:composed,setConfirmation:value=>{decision.turn.toolConfirmation=value;}}) || composed;
    },
  };

  async function createRecoveredMaterialToolExecutor({ dependencyContext, employee, materialIntake, runtimeTask, turnDecision = null } = {}) {
    const materialItemsById = new Map((materialIntake?.items || []).map((item) => [item.inputId, item]));
    const skillRuntimeProjection = await resolveSkillRuntimeProjection({
      skillHarnessRunner: effectiveSkillHarnessRunner,
      runtimeTask,
      skillScope: dependencyContext?.skillScope,
    });
    return createMaterialToolExecutor({
      authorizeToolCall: (toolCall) => authorizeDesktopMaterialToolCall(
        toolCall,
        dependencyContext?.skillScope,
        materialIntake.expiresAt,
        turnDecision ? {
          confirmation: turnDecision.turn?.toolConfirmation,
          confirmationContext: turnDecision.turn?.confirmationContext,
          confirmationService: effectiveToolConfirmationService,
        } : {},
      ),
      channelInputs: materialIntake.items.map((item) => ({
        inputId: item.inputId,
        name: item.fileName,
        sourceRef: item.sourceRef,
        contentDigest: item.contentDigest,
        ...(item.materialContract ? { materialContract: item.materialContract } : {}),
      })),
      channelMaterialIntakeAllowed: true,
      completionEvidenceCapabilities: skillRuntimeProjection?.completionEvidenceCapabilities,
      connection: { channelId: "desktop", sourceSystemId: "desktop-device-channel" },
      employee,
      prepareChannelInput: async ({ channelInput }) => {
        const item = materialItemsById.get(channelInput.inputId);
        return item ? {
          ok: true,
          status: "downloaded",
          temporaryFilePath: item.filePath,
          fileOwnership: "task_workspace",
          fileName: item.fileName,
          contentType: item.mimeType,
          sizeBytes: item.sizeBytes,
        } : { ok: false, status: "channel_input_not_found", summary: "当前 Desktop 输入不存在或已失效。" };
      },
      skillHarnessRunner: skillRuntimeProjection?.skillHarnessRunner || effectiveSkillHarnessRunner,
      skillScope: dependencyContext?.skillScope,
      verifiedHarnessSkillIds: skillRuntimeProjection?.verifiedHarnessSkillIds,
      workspace: materialIntake.workspace,
      workspaceManager: materialIntake.workspaceManager,
      workspaceTaskId: materialIntake.workspaceTaskId,
    });
  }

  async function approvalMaterialSource({ sourceTaskId, route, sessionId, employeeVersion, permissionDigest, depth = 0 }) {
    if (depth > 8) throw runtimeRecoveryError("tool_confirmation_source_unavailable");
    if (!sourceTaskId) return null;
    const sourceTask = runtimeTaskService.readCanonicalExecutionTask(sourceTaskId, { tenantScope: route.tenantScope });
    const sourceAdmission = runtimeTaskService.readExecutionAdmission(sourceTaskId);
    if (sourceTask && !sourceTask.cancelRequested && ["queued", "running", "waiting"].includes(sourceTask.status)) {
      throw runtimeRecoveryError("tool_confirmation_source_pending");
    }
    if (!sourceTask || !sourceAdmission || sourceTask.status !== "completed" || sourceTask.cancelRequested ||
      sourceTask.employeeVersion !== employeeVersion || sourceTask.sessionId !== sessionId ||
      sourceAdmission.permissionDigest !== permissionDigest ||
      ["tenantScope", "actorIssuer", "actorSubjectDigest", "employeeId", "channelId"].some(key => sourceTask[key] !== route[key]) ||
      sourceAdmission.routeBinding?.routeDigest !== route.routeDigest) {
      throw runtimeRecoveryError("tool_confirmation_source_unavailable");
    }
    requireAdmissionTaskMatch(sourceAdmission, sourceTask);
    await executionInputResolver.resolve(sourceTask);
    const allBindings = runtimeTaskService.readTaskMaterialBindings(sourceTaskId, { tenantScope: route.tenantScope });
    const nativeContinuation = allBindings.find(isApprovedDeviceWorkspaceContinuation);
    if (nativeContinuation) {
      const original = await approvalMaterialSource({ sourceTaskId: nativeContinuation.sourceTaskId, route, sessionId,
        employeeVersion, permissionDigest, depth: depth + 1 });
      return verifyApprovedDeviceWorkspaceContinuation(nativeContinuation, original);
    }
    const nativeBinding = allBindings.find(binding => binding.sourceKind === "device_workspace_input");
    if (nativeBinding) {
      requireDesktopMaterialBindingMatch(nativeBinding, { admission: sourceAdmission, task: sourceTask });
      if (Date.parse(nativeBinding.expiresAt) <= Date.now()) throw runtimeRecoveryError("tool_confirmation_source_unavailable");
    }
    const bindings = allBindings.filter(binding => binding.sourceKind !== "device_workspace_input");
    if (sourceTask.taskType === "desktop_material_chat" && !bindings.length) {
      throw runtimeRecoveryError("tool_confirmation_source_unavailable");
    }
    for (const binding of bindings) {
      requireDesktopMaterialBindingMatch(binding, { admission: sourceAdmission, task: sourceTask });
      if (Date.parse(binding.expiresAt) <= Date.now()) throw runtimeRecoveryError("tool_confirmation_source_unavailable");
    }
    if (bindings.some(binding => binding.sourceKind === "approved_workspace_continuation")) {
      const original = await approvalMaterialSource({ sourceTaskId: bindings[0].sourceTaskId,
        route, sessionId, employeeVersion, permissionDigest, depth: depth + 1 });
      const witnesses = bindings.map(binding => normalizeTaskMaterialBindingDescriptor({
        contractVersion: "task-material-binding-descriptor.v1", sourceKind: binding.sourceKind,
        adapterId: binding.adapterId, sourceTaskId: binding.sourceTaskId, sourceBindingDigest: binding.sourceBindingDigest,
        sourceIdentityDigest: binding.sourceIdentityDigest, expiresAt: binding.expiresAt,
      }));
      if (!original || !isDeepStrictEqual(normalizeMaterialBindingDescriptors(witnesses), original.descriptors)) throw runtimeRecoveryError("tool_confirmation_source_unavailable");
      return original;
    }
    const descriptors = bindings.length ? normalizeMaterialBindingDescriptors(bindings.map(binding => normalizeTaskMaterialBindingDescriptor({
      contractVersion: "task-material-binding-descriptor.v1", sourceKind: "approved_workspace_continuation",
      adapterId: "approved-workspace-continuation.v1", sourceTaskId, sourceBindingDigest: binding.bindingDigest,
      sourceIdentityDigest: crypto.createHash("sha256").update(JSON.stringify([
        "approved-workspace-continuation.v1", sourceTaskId, binding.bindingDigest,
      ])).digest("hex"), expiresAt: binding.expiresAt,
    }))) : [];
    return { taskId: sourceTaskId, bindings, descriptors, nativeBinding };
  }

  async function recoverPersistentTextTask(task, ownership, { materialRequired = false } = {}) {
    if (typeof resolveRecoverySession !== "function") throw runtimeRecoveryError("execution_task_identity_revalidation_unavailable");
    const admission = runtimeTaskService?.readExecutionAdmission?.(task.taskId);
    if (!admission) throw runtimeRecoveryError("execution_task_admission_unavailable");
    requireAdmissionTaskMatch(admission, task);
    const session = await resolveRecoverySession(admission.actorLocator, { sessionId: task.sessionId });
    if (!session) throw runtimeRecoveryError("execution_task_identity_revalidation_failed");
    if (runtimePermissionDigest(session) !== admission.permissionDigest) throw runtimeRecoveryError("execution_task_permission_changed");
    let expectedRoute = resolveSessionRoute({ channelId: task.channelId, employeeId: task.employeeId, session });
    const binding = admission.routeBinding;
    if (["tenantScope", "actorIssuer", "actorSubjectDigest", "employeeId"].some(field => expectedRoute[field] !== binding[field]) || expectedRoute.channelId !== task.channelId) {
      throw runtimeRecoveryError("execution_task_identity_route_mismatch");
    }
    if (expectedRoute.routeDigest !== binding.routeDigest) {
      // A server-owned conversation scope may deliberately produce a route
      // distinct from the default employee conversation. It is accepted only
      // when the persisted route exactly matches the immutable admission binding.
      const scopedRoute = await sessionRepository.readVerifiedRoute(task.sessionId);
      if (!scopedRoute || scopedRoute.routeDigest !== binding.routeDigest ||
        ["tenantScope", "actorIssuer", "actorSubjectDigest", "employeeId"].some(field => scopedRoute[field] !== binding[field]) || scopedRoute.channelId !== task.channelId) {
        throw runtimeRecoveryError("execution_task_identity_route_mismatch");
      }
      expectedRoute = scopedRoute;
    }
    const currentEmployee = currentDigitalEmployees().find((item) => item.id === task.employeeId);
    if (!currentEmployee || String(currentEmployee.version || "") !== task.employeeVersion) {
      throw runtimeRecoveryError("execution_task_input_employee_version_changed");
    }
    if (typeof canInvokeDigitalEmployee === "function" && !canInvokeDigitalEmployee({ channelId: task.channelId, employee: currentEmployee, session })) {
      throw runtimeRecoveryError("execution_task_entitlement_revoked");
    }
    if (ownership.isCancellationRequested()) throw runtimeRecoveryError("agent_turn_canceled");
    const currentSession = await sessionRepository.readCurrentSession(expectedRoute);
    if (currentSession?.sessionId !== task.sessionId) throw runtimeRecoveryError("execution_task_session_rotated");
    const resolved = await executionInputResolver.resolve(task);
    if(task.sourceSystemId==="local-personal-automation")await getPersonalAutomationService().authorizeLocalScheduleTask(session,task);
    const contextSource = selectRuntimeTaskHistory(await prepareRuntimeContextSource({
      checkpointRepository,
      excludeEntryId: task.executionInputRef.refId,
      expectedSessionId: task.sessionId,
      route: resolved.route,
      sessionRepository,
    }), resolved.contextProjection);
    const existingResult = await readRuntimeConversationResult({ expectedSessionId: task.sessionId, source: contextSource, taskId: task.taskId });
    if (existingResult?.message?.role === "assistant") {
      if (!ownership.appendResultAvailable?.()) throw runtimeRecoveryError("execution_task_ownership_lost");
      return { settlement: { status: "completed", resultSummary: "Persistent text result already existed in Session Foundation." } };
    }
    if (resolveRuntimeAdapter(resolved.employee) === "codex_cli") {
      throw runtimeRecoveryError("persistent_codex_cli_execution_blocked");
    }
    const persistedMaterialBindings = task.channelId === "desktop"
      ? runtimeTaskService?.readTaskMaterialBindings?.(task.taskId, { tenantScope: task.tenantScope }) || []
      : [];
    const materialBindings = materialRequired
      ? persistedMaterialBindings
      : persistedMaterialBindings.filter((binding) => binding?.sourceKind === "device_workspace_input" || isApprovedDeviceWorkspaceContinuation(binding));
    if (materialRequired && !materialBindings.length) throw runtimeRecoveryError("task_material_binding_unavailable");
    materialBindings.forEach((binding) => requireDesktopMaterialBindingMatch(binding, { admission, task }));
    // The task's encrypted bindings retain this witness after the one-use
    // approval is consumed. Recovery must not depend on a pending card.
    const workspaceContinuations = materialBindings.filter(binding => binding.sourceKind === "approved_workspace_continuation");
    let approvedSource = null;
    if (workspaceContinuations.length) {
      approvedSource = await approvalMaterialSource({ sourceTaskId: workspaceContinuations[0].sourceTaskId,
        route: resolved.route, sessionId: task.sessionId, employeeVersion: task.employeeVersion,
        permissionDigest: admission.permissionDigest });
      const actualDescriptors = workspaceContinuations.map(binding => normalizeTaskMaterialBindingDescriptor({
        contractVersion: "task-material-binding-descriptor.v1", sourceKind: binding.sourceKind,
        adapterId: binding.adapterId, sourceTaskId: binding.sourceTaskId, sourceBindingDigest: binding.sourceBindingDigest,
        sourceIdentityDigest: binding.sourceIdentityDigest, expiresAt: binding.expiresAt,
      }));
      if (!approvedSource?.bindings.length || materialBindings.length !== workspaceContinuations.length ||
        !isDeepStrictEqual(normalizeMaterialBindingDescriptors(actualDescriptors), approvedSource.descriptors)) {
        throw runtimeRecoveryError("tool_confirmation_source_unavailable");
      }
    }
    const nativeContinuation = materialBindings.find(isApprovedDeviceWorkspaceContinuation);
    const nativeSource = nativeContinuation ? verifyApprovedDeviceWorkspaceContinuation(nativeContinuation,
      await approvalMaterialSource({ sourceTaskId: nativeContinuation.sourceTaskId, route: resolved.route, sessionId: task.sessionId,
        employeeVersion: task.employeeVersion, permissionDigest: admission.permissionDigest })) : null;
    const hasRecoverableMaterialBinding = materialBindings.some((binding) => binding?.sourceKind !== "device_workspace_input" && !isApprovedDeviceWorkspaceContinuation(binding));
    const materialIntake = hasRecoverableMaterialBinding
      ? await effectiveTaskMaterialSetRecoveryService.recover({
        bindings: approvedSource?.bindings.length ? approvedSource.bindings : materialBindings,
        taskId: approvedSource?.bindings.length ? approvedSource.taskId : task.taskId,
      })
      : null;
    if (materialRequired && !materialIntake) throw runtimeRecoveryError("desktop_material_intake_expired");
    const executionTask = ownership?.task || task;
    const runtimeTask = {
      id: executionTask.taskId,
      employeeId: executionTask.employeeId,
      executionDeadlineAt: executionTask.executionDeadlineAt,
      inputDigest: executionTask.inputDigest,
      providerTimeoutPolicy: executionTask.providerTimeoutPolicy,
    };
    const sandboxExecutionContext = sandboxExecutionContextFor({
      nativeSource,
      bindings: materialBindings,
      deviceSessionRegistry: desktopSandboxDeviceSessionRegistry,
      runtimeTask,
      session,
    });
    if (hasDeviceWorkspaceMaterialBinding(materialBindings) && !sandboxExecutionContext) {
      throw runtimeRecoveryError(sandboxExecutionContextFailureCode({
        bindings: materialBindings,
        deviceSessionRegistry: desktopSandboxDeviceSessionRegistry,
        runtimeTask,
        session,
      }));
    }
    const providerRoute = providerRouteForEmployee(resolved.employee, getAiProviderRoutes());
    const providerCredential = getAiProviderCredentials().find((item) => item.id === providerRoute.credentialId) || {};
    const providerCredentialSecret = providerCredentialSecretStore?.getSecret?.(providerCredential.id) || null;
    const lease = resolveProviderLease(resolved.employee, providerRoute, providerCredential, providerCredentialSecret);
    if (!lease) throw runtimeRecoveryError("provider_connection_lease_missing");
    const recoveredParameterContinuation = toolParameterContinuationRepository?.continuationForExecutionInput?.(
      task.executionInputRef.refId,
      {
        employeeId: task.employeeId,
        routeDigest: resolved.route.routeDigest,
        sessionId: task.sessionId,
      },
    ) || null;
    const input = {
      message: resolved.userText,
      outputFormat: resolved.entry.message.outputFormat || null,
      executionBudget: resolved.entry.message.executionBudget || null,
      localScheduleSourceTaskId:resolved.entry.message.localScheduleContext?.sourceTaskId,localScheduleAuthorization:resolved.entry.message.localScheduleContext?.token,
      channelId: task.channelId,
      activeViewLabel: "恢复任务",
      toolParameterContinuation: recoveredParameterContinuation,
    };
    const decision = turnDispatcher.prepareTurn({
      runtimeTask: task,
      connection: { channelId: task.channelId, sourceSystemId: task.sourceSystemId, status: "connected", receiveMode: "persistent_worker_recovery" },
      employee: resolved.employee,
      turn: {
        text: resolved.userText, hasMaterial: Boolean(materialIntake), messageType: materialIntake ? "file" : "text",
        confirmationContext: persistentToolConfirmationContext(resolved.route, task.sessionId, task.taskId),
        toolConfirmation: effectiveToolConfirmationService.approvalForExecutionInput?.({
          context: persistentToolConfirmationContext(resolved.route, task.sessionId, task.taskId),
          executionInputId: task.executionInputRef.refId,
        }) || null,
      },
    });
    if (!decision.runtimeEligible) throw runtimeRecoveryError(decision.invocationCheck?.reason || "execution_task_invocation_blocked");
    if (!ownership.appendProgress?.({
      eventKey: "provider:started",
      stage: "provider",
      status: "running",
      code: "provider_started",
    })) throw runtimeRecoveryError("execution_task_ownership_lost");
    const turnResult = await turnDispatcher.runTurn({
      decision,
      runtimeContext: {
        conversationHistory: [],
        currentTurn: { text: resolved.userText },
        safeContext: { dependencyContext: decision.dependencyContext },
      },
      runtimeInput: {
        access: sessionAccess(session),
        contextSource,
        employee: resolved.employee,
        executionIdentity: currentUserToolExecutionIdentity(session, resolved.route),
        executionOwnership: ownership,
        input,
        lease,
        materialIntake,
        providerRoute,
        res: null,
        runtimeTask,
        session,
        sessionKey: resolved.route.routeDigest,
        sandboxExecutionContext,
        signal: ownership.signal,
        turnDecision: decision,
      },
    });
    retainTransientCredentialEvents(task.taskId, credentialEventsFromRuntime({ toolCalls: turnResult?.toolCalls }));
    if (ownership.isCancellationRequested()) throw runtimeRecoveryError("agent_turn_canceled");
    if (!turnResult?.ok) return { turnResult, settlement: settlementForRecoveredTurn(turnResult) };
    if (!ownership.appendProgress?.({
      eventKey: "provider:completed",
      stage: "provider",
      status: "completed",
      code: "provider_completed",
    })) throw runtimeRecoveryError("execution_task_ownership_lost");
    await recordRuntimeConversationTurn({
      commitGuard: () => !ownership.isCancellationRequested(),
      expectedSessionId: task.sessionId,
      source: contextSource,
      turnId: task.taskId,
      turn: {
        assistantText: turnResult.text,
        taskId: task.taskId,
        toolCalls: turnResult.toolCalls,
      },
    });
    await recordRuntimeConversationTaskOutput({
      commitGuard: () => !ownership.isCancellationRequested(),
      expectedSessionId: task.sessionId,
      source: contextSource,
      taskId: task.taskId,
      taskOutputManifest: turnResult.taskOutputManifest,
    });
    parameterCardRoutes.persistDrafts({
      employee: resolved.employee,
      route: resolved.route,
      sessionId: task.sessionId,
      sourceTaskId: task.taskId,
      toolCalls: turnResult.toolCalls,
    });
    if (ownership.isCancellationRequested()) throw runtimeRecoveryError("agent_turn_canceled");
    if (!ownership.appendResultAvailable?.()) throw runtimeRecoveryError("execution_task_ownership_lost");
    return { turnResult, settlement: { status: "completed", resultSummary: "Persistent text task completed after current authorization revalidation." } };
  }

  function retainTransientCredentialEvents(taskId, events = []) {
    const id = String(taskId || "").trim();
    pruneTransientCredentialEvents();
    if (!id || !events.length) return;
    transientCredentialEventsByTaskId.set(id, Object.freeze(events.slice(0, 4)));
    while (transientCredentialEventsByTaskId.size > 100) {
      transientCredentialEventsByTaskId.delete(transientCredentialEventsByTaskId.keys().next().value);
    }
  }

  function consumeTransientCredentialEvents(taskId) {
    const id = String(taskId || "").trim();
    pruneTransientCredentialEvents();
    const events = transientCredentialEventsByTaskId.get(id) || [];
    transientCredentialEventsByTaskId.delete(id);
    return events;
  }

  function pruneTransientCredentialEvents() {
    const at = Date.now();
    for (const [taskId, events] of transientCredentialEventsByTaskId) {
      const validUntil = Math.max(...events.map((event) => Date.parse(event.authorizationAction?.expiresAt || "")), 0);
      if (!Number.isFinite(validUntil) || validUntil <= at) transientCredentialEventsByTaskId.delete(taskId);
    }
  }

  async function pollCurrentUserToolCredentialChallenge(req, res, url) {
    if (!currentUserToolCredentialChallengeBroker) return sendJson(res, 404, { ok: false, error: "tool_credential_challenge_broker_unavailable" });
    const session = requireSession(req, res);
    if (!session) return null;
    if (url.searchParams.get("channelId") !== "desktop") {
      return sendJson(res, 422, { ok: false, error: "tool_credential_challenge_channel_invalid" });
    }
    const actorSubjectDigest = currentCredentialChallengeActorDigest(session);
    try {
      const challenge = await currentUserToolCredentialChallengeBroker.pollPending({
        actorSubjectDigest,
        waitMs: Math.min(25_000, Math.max(0, Number(url.searchParams.get("waitMs") || 25_000))),
      });
      return sendJson(res, 200, {
        contractVersion: "current-user-tool-credential-challenge-poll.v1",
        challenge,
      });
    } catch (error) {
      return sendJson(res, 422, { ok: false, error: safeCredentialChallengeError(error) });
    }
  }

  async function submitCurrentUserToolCredentialChallenge(req, res, requestedChallengeId) {
    if (!currentUserToolCredentialChallengeBroker) return sendJson(res, 404, { ok: false, error: "tool_credential_challenge_broker_unavailable" });
    const session = requireSession(req, res);
    if (!session) return null;
    const challengeId = decodeURIComponent(String(requestedChallengeId || ""));
    try {
      const response = await readJsonBody(req, 12 * 1024);
      const result = currentUserToolCredentialChallengeBroker.submitResponse({
        actorSubjectDigest: currentCredentialChallengeActorDigest(session),
        challengeId,
        response,
      });
      return sendJson(res, 202, { ok: true, ...result });
    } catch (error) {
      const code = safeCredentialChallengeError(error);
      const status = ["current_user_tool_credential_challenge_actor_mismatch", "current_user_tool_credential_challenge_not_found"].includes(code) ? 404 : 422;
      return sendJson(res, status, { ok: false, error: status === 404 ? "tool_credential_challenge_not_found" : code });
    }
  }

  function currentCredentialChallengeActorDigest(session) {
    return resolveSessionRoute({
      channelId: "desktop",
      employeeId: "current-user-tool-credential-broker",
      session,
      sessionKey: "current-user-tool-credential-broker",
    }).actorSubjectDigest;
  }

  async function createDesktopMaterialIntake(req, res, requestedEmployeeId = "") {
    const session = requireSession(req, res);
    if (!session) return null;
    const employeeId = cleanEmployeeId(requestedEmployeeId);
    const employee = currentDigitalEmployees().find((item) => cleanEmployeeId(item.id) === employeeId);
    if (!employee) return sendJson(res, 404, { ok: false, error: "digital_employee_not_found" });
    if (typeof canInvokeDigitalEmployee === "function" && !canInvokeDigitalEmployee({ channelId: "desktop", employee, session })) {
      return sendJson(res, 403, { ok: false, error: "digital_employee_access_required" });
    }
    try {
      const input = await readJsonBody(req, 12 * 1024 * 1024);
      if (input.contractVersion !== "desktop-material-bridge.v1") {
        return sendJson(res, 422, { ok: false, error: "desktop_material_bridge_contract_invalid" });
      }
      const dependencyContext = assembleDigitalEmployeeDependencyContext({
        businessSkills: [...basicSkills, ...currentBusinessSkillsList()],
        channel: { channel: "desktop", sourceSystemId: "desktop-device-channel" },
        employee,
      });
      const currentContracts = await effectiveSkillHarnessRunner.materialInputContracts(dependencyContext.skillScope.callableSkillIds);
      if (!desktopMaterialContractsCurrent(input.items, currentContracts)) {
        return sendJson(res, 409, { ok: false, error: "desktop_material_skill_contract_stale" });
      }
      const intake = await effectiveDesktopMaterialIntakeService.createIntake({
        employeeId: employee.id,
        items: input.items,
        manifestDigest: input.manifestDigest,
        sessionKey: runtimeSessionKey({ channelId: "desktop", employeeId: employee.id, session }),
      });
      return sendJson(res, 201, { ok: true, ...intake });
    } catch (error) {
      return sendJson(res, 422, { ok: false, error: cleanText(error?.code || error?.message || "desktop_material_intake_failed") });
    }
  }

  function cleanInternalConversationScope(value = "") {
    const text = String(value || "").trim();
    return /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,239}$/.test(text) ? text : "";
  }

  async function streamDigitalEmployeeChat(req, res, requestedEmployeeId = "", internal = null, requireLocalSchedule = false) {
    const session = internal?.session || requireSession(req, res);
    if (!session) return null;

    const input = internal?.input || await readJsonBody(req, 96 * 1024);
    if(requireLocalSchedule && !input.localScheduleSourceTaskId)return sendSseError(res,422,"personal_automation_authorization_changed","本地定时缺少原授权引用，任务未提交。");
    // Only a server-owned caller selects the result schema; public JSON cannot.
    input.outputFormat = internal?.input.outputFormat || null;
    input.executionBudget = internal?.input.executionBudget || null;
    const parameterSubmission = normalizeToolParameterCardSubmission(input.toolParameterCard);
    if (input.toolParameterCard && !parameterSubmission) {
      return sendSseError(res, 422, "tool_parameter_card_invalid", "参数卡格式无效，请重新生成后再提交。");
    }
    const message = normalizeModelInputText(input.message);
    if (!message) {
      return sendSseError(res, 400, "empty_message", "请输入要处理的任务或问题。");
    }

    const configuredEmployees = currentDigitalEmployees();
    const targetEmployeeId = cleanEmployeeId(requestedEmployeeId);
    const employee = configuredEmployees.find((item) => cleanEmployeeId(item.id) === targetEmployeeId);
    if (!employee) {
      return sendSseError(res, 404, "digital_employee_not_found", "未找到该数字员工。");
    }
    const channelId = input.channelId === "desktop" ? "desktop" : "management_console";
    const submittedApproval = normalizeToolConfirmation(input.toolConfirmation);
    if (input.toolConfirmation && !submittedApproval) return sendSseError(res, 422, "tool_confirmation_invalid", "操作确认格式无效，请重新审核。");
    if (!submittedApproval && cleanRequestId(input.requestId).startsWith("tool-confirmation:")) {
      return sendSseError(res, 422, "request_id_reserved", "请求标识无效。");
    }
    const requestId = submittedApproval?.decision === "approved" ? `tool-confirmation:${submittedApproval.id}`
      : cleanRequestId(input.requestId) || `request-${crypto.randomUUID()}`;
    if (typeof canInvokeDigitalEmployee === "function" && !canInvokeDigitalEmployee({ channelId, employee, session })) {
      return sendSseError(res, 403, "digital_employee_access_required", "当前身份无权使用该数字员工。");
    }
    let localScheduleSource=null;
    if(input.localScheduleSourceTaskId!==undefined){
      try{if(channelId!=="desktop" || typeof input.localScheduleSourceTaskId!=="string")throw Error();
        const source=await getPersonalAutomationService().authorizeLocalScheduleSource(session,input.localScheduleSourceTaskId,input.localScheduleAuthorization);
        localScheduleSource=source;
        if(source.employeeId!==employee.id || source.employeeVersion!==employee.version)throw Error();
      }catch{return sendSseError(res,403,"personal_automation_authorization_changed","本地定时原授权已变化，任务未提交。请核对后重新设置。");}
    }
    const conversationScope = internal ? cleanInternalConversationScope(internal.conversationScope) : "";
    if (internal?.conversationScope && !conversationScope) throw runtimeRecoveryError("agent_turn_conversation_scope_invalid");
    const sessionKey = runtimeSessionKey({ channelId, employeeId: employee.id, session, conversationScope });
    input.toolParameterCard = parameterSubmission;
    const currentRoute = resolveSessionRoute({ channelId, employeeId: employee.id, session, sessionKey });
    let approvalSession = null;
    let approvalInputSnapshot = null;
    let knownApprovalTask = null;
    if (submittedApproval) {
      if (!persistentTaskExecution || !runtimeTaskService?.readCanonicalExecutionTask) {
        return sendSseError(res, 503, "tool_confirmation_persistent_runtime_required", "操作确认服务暂不可用，请稍后重试。");
      }
      approvalSession = await sessionRepository.readCurrentSession(currentRoute);
      if (!approvalSession?.sessionId) return sendSseError(res, 410, "tool_confirmation_unavailable", "操作确认已失效，请重新审核。");
      knownApprovalTask = findConfirmationTask({ runtimeTaskService, route: currentRoute, sessionId: approvalSession.sessionId, requestId });
      const acceptedInput = !knownApprovalTask && effectiveToolConfirmationService.acceptedInputSnapshot?.({
        confirmation: submittedApproval, context: confirmationContext(currentRoute, approvalSession.sessionId), requestId,
      });
      if (!knownApprovalTask && acceptedInput) {
        approvalInputSnapshot = acceptedInput.snapshot;
        if (!approvalInputSnapshot || approvalInputSnapshot.channelId !== channelId ||
          approvalInputSnapshot.employeeVersion !== employee.version ||
          approvalInputSnapshot.materialBindings.some(binding => Date.parse(binding.expiresAt) <= Date.now())) {
          return sendSseError(res, 410, "tool_confirmation_input_unavailable", "原操作确认的输入已失效，请重新审核；操作未执行。");
        }
      }
    }
    if (submittedApproval && !knownApprovalTask && !approvalInputSnapshot) {
      try {
        const source = await approvalMaterialSource({
          sourceTaskId: effectiveToolConfirmationService.approvedSourceTaskId?.({
            confirmation: submittedApproval, context: confirmationContext(currentRoute, approvalSession.sessionId),
          }), route: currentRoute,
          sessionId: approvalSession.sessionId, employeeVersion: employee.version, permissionDigest: runtimePermissionDigest(session) });
        const nativeApproval = effectiveToolConfirmationService.approvedToolCall?.({ confirmation: submittedApproval,
          context: confirmationContext(currentRoute, approvalSession.sessionId) })?.name === LOCAL_DELETE_TOOL_NAME;
        if (nativeApproval && source?.nativeBinding) {
          approvalInputSnapshot = { contractVersion: "tool-confirmation-input-snapshot.v1", channelId,
            employeeVersion: employee.version, taskType: "digital_employee_chat", materialBindings: [approvedDeviceWorkspaceDescriptor(source)] };
        } else if (source?.bindings.length) {
          approvalInputSnapshot = { contractVersion: "tool-confirmation-input-snapshot.v1", channelId,
            employeeVersion: employee.version, taskType: "desktop_material_chat", materialBindings: source.descriptors };
        }
      } catch (error) {
        if (error?.code === "tool_confirmation_source_pending") {
          return sendSseError(res, 503, "tool_confirmation_source_pending", "原审批上下文正在保存，请稍后重试。操作未执行。");
        }
        return sendSseError(res, 410, "tool_confirmation_source_unavailable", "原操作确认的工作区已失效，请重新审核；操作未执行。");
      }
    }
    const reuseApprovedMaterials = Boolean(knownApprovalTask || approvalInputSnapshot);
    const desktopIntakeId = channelId === "desktop" ? cleanText(input.desktopMaterial?.intakeId || "") : "";
    const reusableMaterialGrantId = channelId === "desktop" ? cleanReusableArtifactGrantId(input.reusableMaterialGrantId) : "";
    if (!reuseApprovedMaterials && channelId === "desktop" && input.reusableMaterialGrantId && !reusableMaterialGrantId) {
      return sendSseError(res, 400, "reusable_artifact_reference_invalid", "所选个人材料引用无效，请重新选择。");
    }
    const materialIntakeVerified = desktopIntakeId && !reuseApprovedMaterials
      ? await effectiveDesktopMaterialIntakeService.verifyIntake({
        employeeId: employee.id,
        intakeId: desktopIntakeId,
        manifestDigest: input.desktopMaterial?.manifest?.contentDigest,
        sessionKey,
      })
      : false;
    if (!reuseApprovedMaterials && desktopIntakeId && !materialIntakeVerified) {
      return sendSseError(res, 410, "desktop_material_intake_expired", "本轮临时材料已过期、已使用或与当前员工不匹配，请重新发送文件。");
    }
    let deviceWorkspaceMaterialDescriptor = null;
    let desktopSandboxDeviceSessionId = "";
    const nativeContinuation = approvalInputSnapshot?.materialBindings.find(isApprovedDeviceWorkspaceContinuation);
    const nativeSource = nativeContinuation ? verifyApprovedDeviceWorkspaceContinuation(nativeContinuation,
      await approvalMaterialSource({ sourceTaskId: nativeContinuation.sourceTaskId, route: currentRoute,
        sessionId: approvalSession.sessionId, employeeVersion: employee.version, permissionDigest: runtimePermissionDigest(session) })) : null;
    if (nativeSource) {
      desktopSandboxDeviceSessionId = desktopSandboxDeviceSessionIdFor(req, session, desktopSandboxDeviceSessionRegistry);
      if (!desktopSandboxDeviceSessionId) return sendSseError(res, 409, "desktop_sandbox_device_session_unavailable", "本机审批续接需要当前设备会话；操作未执行。");
    }
    if (input.deviceWorkspaceMaterial && !reuseApprovedMaterials) {
      if (channelId !== "desktop") {
        return sendSseError(res, 400, "device_workspace_material_not_available", "本地 Sandbox 工作区只能由 Desktop Channel 提交。");
      }
      try {
        deviceWorkspaceMaterialDescriptor = createDeviceWorkspaceInputMaterialBindingDescriptor(input.deviceWorkspaceMaterial);
        desktopSandboxDeviceSessionId = desktopSandboxDeviceSessionIdFor(req, session, desktopSandboxDeviceSessionRegistry);
      } catch {
        return sendSseError(res, 400, "device_workspace_material_invalid", "本地 Sandbox 材料引用无效，请重新选择文件。" );
      }
      if (!desktopSandboxDeviceSessionId) {
        return sendSseError(res, 409, "desktop_sandbox_device_session_unavailable",
          "本地 Sandbox 设备会话未就绪。请等待桌面端完成身份刷新后重试；任务未创建。");
      }
    }
    let reusableMaterialDescriptor = null;
    if (reusableMaterialGrantId && !reuseApprovedMaterials) {
      if (!reusableArtifactMaterialService?.materialBindingDescriptorForGrant) {
        return sendSseError(res, 503, "reusable_artifact_material_service_unavailable", "个人材料服务暂不可用，请稍后重试。");
      }
      try {
        reusableMaterialDescriptor = await reusableArtifactMaterialService.materialBindingDescriptorForGrant({
          tenantScope: currentRoute.tenantScope,
          actorIssuer: currentRoute.actorIssuer,
          actorSubjectDigest: currentRoute.actorSubjectDigest,
          grantId: reusableMaterialGrantId,
        });
      } catch (error) {
        const code = error?.code === "reusable_artifact_integrity_invalid"
          ? "reusable_artifact_integrity_failed"
          : "reusable_artifact_unavailable";
        return sendSseError(res, error?.code === "reusable_artifact_integrity_invalid" ? 422 : 410, code,
          error?.code === "reusable_artifact_integrity_invalid"
            ? "所选个人材料完整性校验失败，任务未创建。"
            : "所选个人材料已过期、无权访问或不存在，请重新选择。");
      }
    }
    let hasDesktopMaterial = approvalInputSnapshot
      ? approvalInputSnapshot.taskType === "desktop_material_chat"
      : !knownApprovalTask && Boolean(desktopIntakeId || reusableMaterialGrantId);
    if ((hasDesktopMaterial || deviceWorkspaceMaterialDescriptor || approvalInputSnapshot?.materialBindings.length) && (!persistentTaskExecution || !runtimeTaskService?.waitForConversationTask)) {
      return sendSseError(res, 503, "desktop_material_persistent_runtime_required", "Desktop 材料任务必须由持久化 Worker 执行，当前运行时未就绪。");
    }
    const prepareTurnDecision = () => turnDispatcher.prepareTurn({
      connection: {
        channelId,
        receiveMode: "authenticated_chat",
        sourceSystemId: localScheduleSource ? "local-personal-automation" : channelId === "desktop" ? "desktop-device-channel" : "digital-workforce-management",
        status: "connected",
      },
      employee,
      turn: {
        hasMaterial: hasDesktopMaterial,
        messageType: hasDesktopMaterial ? "file" : "text",
        text: message,
        toolConfirmation: normalizeToolConfirmation(input.toolConfirmation),
        confirmationContext: { sessionKey, employeeId: employee.id },
      },
    });
    let turnDecision = prepareTurnDecision();
    const access = sessionAccess(session);
    const providerRoute = providerRouteForEmployee(employee, getAiProviderRoutes());
    const providerCredential = getAiProviderCredentials().find((credential) => credential.id === providerRoute.credentialId) || {};
    const providerCredentialSecret = providerCredentialSecretStore?.getSecret?.(providerCredential.id) || null;
    const workerPool = aiProviderWorkerPools.find((pool) => pool.id === providerRoute.workerPoolId) || null;
    const lease = resolveProviderLease(employee, providerRoute, providerCredential, providerCredentialSecret);

    if (!turnDecision.runtimeEligible) {
      startSse(res);
      writeChatMeta(null);
      writeSse(res, "step", step("scope", "done", `已确认 ${session.name || "当前用户"} / ${session.department || "未映射部门"} 权限边界`, "governance"));
      const runtimeTask = null;
      const runtimeEvent = recordDigitalEmployeeRuntimeEvent({
        channelId,
        employee,
        outcome: "blocked",
        reasonCode: turnDecision.invocationCheck?.reason || "invocation_blocked",
        session,
      });
      writeSse(res, "step", step("runtime", "blocked", turnDecision.invocationCheck?.nextGate || "该数字员工当前不可调用", "governance"));
      writeSse(res, "error", {
        code: turnDecision.invocationCheck?.reason || "digital_employee_invocation_blocked",
        message: turnDecision.invocationCheck?.nextGate || "该数字员工当前不可调用。",
      });
      writeSse(res, "done", { ok: false, runtimeEvent: safeRuntimeEventSummary(runtimeEvent), runtimeTask: safeRuntimeTaskSummary(runtimeTask) });
      return res.end();
    }

    if (!lease) {
      startSse(res);
      writeChatMeta(null);
      writeSse(res, "step", step("scope", "done", `已确认 ${session.name || "当前用户"} / ${session.department || "未映射部门"} 权限边界`, "governance"));
      const runtimeTask = null;
      const runtimeEvent = recordDigitalEmployeeRuntimeEvent({
        channelId,
        employee,
        outcome: "blocked",
        reasonCode: "provider_connection_lease_missing",
        session,
      });
      writeSse(res, "step", step("lease", "blocked", `${providerRoute.name || providerRoute.id || "默认模型连接"} 尚无可用服务端凭证`, "governance"));
      writeSse(res, "error", {
        code: "provider_connection_unavailable",
        message: `${providerRoute.name || "默认模型连接"} 尚不能签发运行租约。请由管理员在「模型供应商与连接」检查 Route endpoint 和服务端 Credential。`,
      });
      writeSse(res, "done", { ok: false, runtimeEvent: safeRuntimeEventSummary(runtimeEvent), runtimeTask: safeRuntimeTaskSummary(runtimeTask) });
      return res.end();
    }

    const readTurnMaterialBindings = async () => [deviceWorkspaceMaterialDescriptor, reusableMaterialDescriptor, desktopIntakeId
      ? await effectiveDesktopMaterialIntakeService.materialBindingDescriptorForIntake({
        employeeId: employee.id, intakeId: desktopIntakeId,
        manifestDigest: input.desktopMaterial?.manifest?.contentDigest, sessionKey,
      }) : null].filter(Boolean);
    if (submittedApproval) {
      if (!persistentTaskExecution || !runtimeTaskService?.readCanonicalExecutionTask) {
        return sendSseError(res, 503, "tool_confirmation_persistent_runtime_required", "操作确认服务暂不可用，请稍后重试。");
      }
      approvalSession = await sessionRepository.readCurrentSession(currentRoute);
      if (!approvalSession?.sessionId) return sendSseError(res, 410, "tool_confirmation_unavailable", "操作确认已失效，请重新审核。");
      const previousTask = findConfirmationTask({ runtimeTaskService, route: currentRoute, sessionId: approvalSession.sessionId, requestId });
      if (previousTask) {
        startSse(res);
        writeChatMeta({ id: previousTask.taskId, status: previousTask.status }, approvalSession);
        writeSse(res, "done", { ok: true, followTask: true, runtimeTask: { id: previousTask.taskId, employeeId: employee.id, status: previousTask.status } });
        return res.end();
      }
      if (!approvalInputSnapshot) {
        approvalInputSnapshot = {
          contractVersion: "tool-confirmation-input-snapshot.v1", channelId, employeeVersion: employee.version,
          taskType: hasDesktopMaterial ? "desktop_material_chat" : "digital_employee_chat",
          materialBindings: await readTurnMaterialBindings(),
        };
        if (hasDesktopMaterial && !approvalInputSnapshot.materialBindings.length) {
          return sendSseError(res, 410, "desktop_material_intake_expired", "本轮临时材料已失效，请重新发送文件。");
        }
      }
      if (!effectiveToolConfirmationService.acceptApproval?.({ confirmation: submittedApproval,
        context: confirmationContext(currentRoute, approvalSession.sessionId), requestId,
        inputSnapshot: approvalInputSnapshot,
        providerTimeoutPolicy: constrainProviderTimeoutPolicy(lease.timeoutPolicy, localScheduleSource?.taskExecutionMaxMs ?? internal?.taskExecutionMaxMs ?? null) })) {
        return sendSseError(res, 410, "tool_confirmation_unavailable", "操作确认已失效，请重新审核。");
      }
      // Concurrent first deliveries may have prepared different bodies. The
      // atomically accepted snapshot, never the later caller's body, wins.
      const acceptedInput = effectiveToolConfirmationService.acceptedInputSnapshot?.({
        confirmation: submittedApproval, context: confirmationContext(currentRoute, approvalSession.sessionId), requestId,
      });
      approvalInputSnapshot = acceptedInput?.snapshot;
      if (!approvalInputSnapshot || approvalInputSnapshot.channelId !== channelId ||
        approvalInputSnapshot.employeeVersion !== employee.version ||
        approvalInputSnapshot.materialBindings.some(binding => Date.parse(binding.expiresAt) <= Date.now())) {
        return sendSseError(res, 410, "tool_confirmation_input_unavailable", "原操作确认的输入已失效，请重新审核；操作未执行。");
      }
      hasDesktopMaterial = approvalInputSnapshot.taskType === "desktop_material_chat";
      if (approvalInputSnapshot.materialBindings.length && !runtimeTaskService?.waitForConversationTask) {
        return sendSseError(res, 503, "desktop_material_persistent_runtime_required", "Desktop 材料任务必须由持久化 Worker 执行，当前运行时未就绪。");
      }
      turnDecision = prepareTurnDecision();
    }

    try {
      const queuedTurn = await effectiveSessionTurnQueue.enqueueSessionTurn(sessionKey, async () => {
        if (internal?.signal?.aborted) throw runtimeRecoveryError("agent_turn_canceled");
        if (submittedApproval) {
          const duplicateTask = findConfirmationTask({ runtimeTaskService, route: currentRoute, sessionId: approvalSession.sessionId, requestId });
          if (duplicateTask) return { duplicateTask };
        }
        if (hasDesktopMaterial && resolveRuntimeAdapter(employee) !== "responses_api") {
          throw new Error("desktop_material_runtime_adapter_unsupported");
        }
        const route = currentRoute;
        const contextSource = await prepareRuntimeContextSource({
          checkpointRepository,
          route,
          sessionRepository,
        });
        const executionInput = await recordRuntimeConversationInput({
          source: contextSource,
          turnId: requestId,
          expectedSessionId: approvalSession?.sessionId || "",
          userText: message,
          outputFormat: input.outputFormat,
          executionBudget: input.executionBudget,
          localScheduleContext:localScheduleSource ? {sourceTaskId:input.localScheduleSourceTaskId,token:input.localScheduleAuthorization}:null,
        });
        turnDecision.turn.confirmationContext = persistentToolConfirmationContext(route, executionInput.session.sessionId);
        if (turnDecision.turn.toolConfirmation && persistentTaskExecution &&
          !effectiveToolConfirmationService.bindApprovalToExecutionInput?.({
            confirmation: turnDecision.turn.toolConfirmation,
            context: turnDecision.turn.confirmationContext,
            executionInputId: executionInput.entry.entryId,
            requestId,
          })) throw runtimeRecoveryError("tool_confirmation_continuation_invalid");
        const submittedParameterState = await submitRuntimeToolParameterContinuation({
          employeeId: employee.id,
          executionInput,
          repository: toolParameterContinuationRepository,
          source: contextSource,
          submission: parameterSubmission,
        });
        const resolvedParameterContinuation = submittedParameterState?.continuation || null;
        if (submittedParameterState) contextSource.session = submittedParameterState.session;
        const durableMaterialBindings = approvalInputSnapshot?.materialBindings || await readTurnMaterialBindings();
        if (hasDesktopMaterial && !durableMaterialBindings.length) {
          throw runtimeRecoveryError("desktop_material_intake_expired");
        }
        input.toolParameterContinuation = resolvedParameterContinuation;
        contextSource.session = executionInput.session;
        const runtimeTask = runtimeTaskService?.createConversationTask?.({
          actorLocator: {
            identitySource: String(session.identitySource || session.authorization?.identitySource || "center").trim(),
            subjectId: String(session.feishuUserId || session.employeeId || session.email || "").trim(),
            subjectIdType: session.feishuUserId ? "feishu_id" : session.employeeId ? "employee_id" : "email",
          },
          channelId,
          // A local Sandbox task does not require an uploaded material. Bind
          // every Desktop task to the authenticated device session so the
          // Codex-style no-input execution path has a valid workspace.
          beforeWorkerWake: (canonicalTask, submission) => {
            if (desktopSandboxDeviceSessionId) desktopSandboxDeviceSessionRegistry?.bindTask?.({
              deviceSessionId: desktopSandboxDeviceSessionId, runtimeTask: canonicalTask, session,
            });
            bindDeviceExecutionTask?.({ task: canonicalTask, session, req, created: submission?.created === true });
          },
          commitSubmission: submittedApproval ? (submission, submit) => {
            if (!effectiveToolConfirmationService.bindApprovalToTask?.({ confirmation: submittedApproval,
              context: turnDecision.turn.confirmationContext, executionInputId: executionInput.entry.entryId,
              taskId: submission.taskId, inputDigest: submission.inputDigest })) {
              throw runtimeRecoveryError("tool_confirmation_task_binding_invalid");
            }
            return submit();
          } : null,
          employee,
          taskExecutionMaxMs: localScheduleSource?.taskExecutionMaxMs ?? internal?.taskExecutionMaxMs ?? null,
          executionInput,
          materialBindings: durableMaterialBindings,
          model: lease.model,
          requestId,
          route,
          permissionDigest: runtimePermissionDigest(session),
          session,
          sourceSystemId: localScheduleSource ? "local-personal-automation" : channelId === "desktop" ? "desktop-device-channel" : "digital-workforce-management",
          taskType: approvalInputSnapshot?.taskType || (hasDesktopMaterial ? "desktop_material_chat" : "digital_employee_chat"),
          turnDecision,
        }) || null;
        turnDecision.turn.confirmationContext.taskId = runtimeTask?.id || "";
        if (submittedApproval) {
          turnDecision.turn.toolConfirmation = effectiveToolConfirmationService.approvalForExecutionInput({
            context: turnDecision.turn.confirmationContext, executionInputId: executionInput.entry.entryId,
          });
        }
        startSse(res);
        writeChatMeta(runtimeTask, executionInput.session);
        if (deviceWorkspaceMaterialDescriptor && runtimeTask) {
          const canonicalTask = runtimeTaskService?.readCanonicalExecutionTask?.(runtimeTask.id, { tenantScope: currentRoute.tenantScope });
          if (!/^[a-f0-9]{64}$/.test(String(canonicalTask?.inputDigest || ""))) {
            throw runtimeRecoveryError("device_workspace_material_task_binding_unavailable");
          }
          writeSse(res, "device-sandbox-binding", {
            contractVersion: "device-sandbox-task-material-binding.v1",
            taskId: runtimeTask.id,
            taskInputDigest: canonicalTask.inputDigest,
            workspaceInputDigest: deviceWorkspaceMaterialDescriptor.payload.workspaceInputDigest,
          });
        }
        if (nativeSource && runtimeTask) {
          const canonical = runtimeTaskService.readCanonicalExecutionTask(runtimeTask.id, { tenantScope: currentRoute.tenantScope });
          writeSse(res, "device-sandbox-binding", { contractVersion: "device-sandbox-task-material-binding.v2", taskId: canonical.taskId,
            taskInputDigest: canonical.inputDigest, workspaceInputDigest: nativeSource.nativeBinding.payload.workspaceInputDigest, sourceTaskId: nativeSource.taskId });
        }
        writeSse(res, "step", step("scope", "done", `已确认 ${session.name || "当前用户"} / ${session.department || "未映射部门"} 权限边界`, "governance"));
        writeSse(res, "step", step("lease", "done", `已通过 ${lease.providerRouteId} 签发服务端租约，${workerQuotaLabel(lease)}`, "governance"));
        writeSse(res, "step", step("model", "running", `连接 ${lease.model} / ${lease.reasoningEffort}`, "model"));
        if (persistentTaskExecution && runtimeTaskService?.waitForConversationTask && runtimeTask) {
          return {
            conversationSession: executionInput.session,
            persistentHandoff: { contextSource },
            runtimeTask,
            turnResult: null,
          };
        }
        let materialIntake = null;
        try {
          materialIntake = desktopIntakeId
            ? await effectiveDesktopMaterialIntakeService.claimIntake({
              employeeId: employee.id,
              intakeId: desktopIntakeId,
              manifestDigest: input.desktopMaterial?.manifest?.contentDigest,
              sessionKey,
              taskId: runtimeTask?.id,
            })
            : null;
        } catch (error) {
          runtimeTaskService?.failConversationTask?.(runtimeTask, error?.code || error?.message || "desktop_material_intake_failed");
          throw error;
        }
        if (desktopIntakeId && !materialIntake) {
          runtimeTaskService?.failConversationTask?.(runtimeTask, "desktop_material_intake_expired");
          throw new Error("desktop_material_intake_expired");
        }
        const executeTurn = async (ownership = null) => {
          const turnResult = await turnDispatcher.runTurn({
            decision: turnDecision,
            runtimeContext: {
              conversationHistory: [],
              currentTurn: { text: message },
              safeContext: { dependencyContext: turnDecision.dependencyContext },
            },
            runtimeInput: { access, contextSource, employee, executionIdentity: currentUserToolExecutionIdentity(session, route), executionOwnership: ownership, input, lease, materialIntake, providerRoute, res, runtimeTask, sandboxExecutionContext: null, session, sessionKey, signal: ownership?.signal || null, turnDecision },
          });
          const settledTask = runtimeTaskService?.settleConversationTask?.(runtimeTask, turnResult) || runtimeTask;
          const conversationSession = await recordRuntimeConversationTurn({
            source: contextSource,
            turnId: requestId,
            turn: {
              userText: message,
              assistantText: turnResult?.text,
              taskId: settledTask?.id,
              turnIntent: turnDecision.turnIntent,
              toolCalls: turnResult?.toolCalls,
            },
          });
          const outputRecord = settledTask?.id && turnResult?.taskOutputManifest
            ? await recordRuntimeConversationTaskOutput({
              source: contextSource,
              taskId: settledTask.id,
              taskOutputManifest: turnResult.taskOutputManifest,
            })
            : null;
          return { conversationSession: outputRecord?.session || conversationSession, runtimeTask: settledTask, turnResult };
        };
        if (runtimeTaskService?.runConversationTask && runtimeTask) {
          const execution = await runtimeTaskService.runConversationTask(runtimeTask, async (ownership) => {
            const value = await executeTurn(ownership);
            return { ...value, turnResult: value.turnResult };
          });
          return { ...execution.value, runtimeTask: execution.task };
        }
        return executeTurn();
      });
      if (queuedTurn.duplicateTask) {
        const task = queuedTurn.duplicateTask;
        startSse(res);
        writeChatMeta({ id: task.taskId, status: task.status }, approvalSession);
        writeSse(res, "done", { ok: true, followTask: true, runtimeTask: { id: task.taskId, employeeId: employee.id, status: task.status } });
        return res.end();
      }
      let { conversationSession, runtimeTask, turnResult } = queuedTurn;
      if (queuedTurn.persistentHandoff) {
        const settledTask = await runtimeTaskService.waitForConversationTask(runtimeTask, {
          onEvent: (event) => {
            const activity = executionTaskEventActivity(event);
            if (activity) writeSse(res, "step", activity);
          },
          timeoutMs: FOREGROUND_TASK_WAIT_MS,
        });
        const resultEntry = await readRuntimeConversationResult({
          source: queuedTurn.persistentHandoff.contextSource,
          taskId: runtimeTask.id,
        });
        if (!resultEntry?.message?.content) throw runtimeRecoveryError("execution_task_result_unavailable");
        writeSse(res, "step", step("model", "done", "后台 Worker 已完成模型调用", "model"));
        writeSse(res, "step", step("stream", "running", "正在回传任务结果", "stream"));
        for (const chunk of chunkText(resultEntry.message.content, 96)) writeSse(res, "delta", { text: chunk });
        writeSse(res, "step", step("stream", "done", "已接收完整回复", "stream"));
        conversationSession = await sessionRepository.readCurrentSession(currentRoute);
        runtimeTask = settledTask;
        turnResult = {
          ok: true,
          status: "agent_reply_ready",
          reason: "persistent_execution_task",
          text: resultEntry.message.content,
          safeSummary: {},
        };
      }
      const credentialEvents = [
        ...credentialEventsFromRuntime({ toolCalls: turnResult?.toolCalls }),
        ...consumeTransientCredentialEvents(runtimeTask?.id),
      ];
      credentialEvents.forEach((event) => writeSse(res, "credential", event));
      let toolParameterCards = parameterCardRoutes.persistDrafts({
        employee,
        route: await sessionRepository.readVerifiedRoute(conversationSession.sessionId),
        sessionId: conversationSession.sessionId,
        sourceTaskId: runtimeTask?.id,
        toolCalls: turnResult?.toolCalls,
      });
      if (!toolParameterCards.length && toolParameterContinuationRepository && runtimeTask?.id) {
        const cardRoute = await sessionRepository.readVerifiedRoute(conversationSession.sessionId);
        toolParameterCards = toolParameterContinuationRepository.listDrafts({
          employeeId: employee.id,
          routeDigest: cardRoute.routeDigest,
          sessionId: conversationSession.sessionId,
          sourceTaskId: runtimeTask.id,
        });
      }
      writeSse(res, "step", step("final", "done", "任务回复已回传"));
      const runtimeEvent = recordDigitalEmployeeRuntimeEvent({ channelId, employee, outcome: "completed", session, lease });
      writeSse(res, "done", {
        ok: true,
        agentRuntime: safeAgentRuntimeExecutionSummary(turnResult?.safeSummary?.agentRuntime),
        contextAssembly: turnResult?.safeSummary?.contextAssembly || null,
        toolConfirmations: effectiveToolConfirmationService.pendingRequests?.(persistentToolConfirmationContext(currentRoute, conversationSession.sessionId, runtimeTask?.id)) || toolConfirmationRequestsFromRuntime({ toolCalls: turnResult?.toolCalls }),
        toolParameterCards,
        runtimeTask: safeRuntimeTaskSummary(runtimeTask),
        runtimeEvent: safeRuntimeEventSummary(runtimeEvent),
        runtimeUsage: runtimeEventStore?.buildEmployeeRuntimeUsage?.(employee.id) || null,
        conversationSession: safeConversationSessionSummary(conversationSession),
      });
      return res.end();
    } catch (error) {
      const waitHandoff = executionTaskWaitHandoffPresentation(error);
      if (waitHandoff) {
        writeSse(res, "step", waitHandoff.activity);
        writeSse(res, "done", waitHandoff.done);
        return res.end();
      }
      const runtimeEvent = recordDigitalEmployeeRuntimeEvent({
        channelId,
        employee,
        outcome: "failed",
        reasonCode: error?.code || "digital_employee_model_invocation_failed",
        session,
        lease,
      });
      // Internal callers own their safe public error projection. Preserve the
      // canonical failure code instead of replacing it with the chat envelope.
      if (internal) throw runtimeRecoveryError(error?.code || "agent_turn_failed");
      writeSse(res, "step", step("model", "blocked", "模型调用失败，已阻断为安全错误", "model"));
      writeSse(res, "error", {
        code: "digital_employee_model_invocation_failed",
        message: safeModelError(error),
      });
      writeSse(res, "done", { ok: false, runtimeEvent: safeRuntimeEventSummary(runtimeEvent) });
      return res.end();
    }

    function writeChatMeta(runtimeTask, conversationSession = null) {
      writeSse(res, "meta", {
        contractVersion: "digital-employee-chat-stream.v1",
        employeeId: employee.id,
        employeeName: employeeDisplayName(employee),
        taskId: runtimeTask?.id || "",
        taskStatus: runtimeTask?.status || "",
        conversationSession: safeConversationSessionSummary(conversationSession),
        model: lease?.model || requestedModel(employee),
        reasoningEffort: lease?.reasoningEffort || employee.modelBinding?.modelLevelId || DEFAULT_REASONING_EFFORT,
        credentialVisibleToBrowser: false,
        providerConnection: safeProviderConnectionSummary(providerRoute, providerCredential, lease),
        managementMode: runtimeManagementMode(employee),
        capabilityGate: employee.managementCapabilityPlan?.requiredGate || employee.reviewGate || "digital employee capability requires RBAC and review gate",
        runtimeAdapter: resolveRuntimeAdapter(employee),
        dependencyContext: safeDependencyContextSummary(turnDecision.dependencyContext),
        workerPool: safeWorkerPoolSummary(employee, workerPool, lease),
        leaseRef: lease?.leaseRef || "",
      });
    }
  }

  async function runManagedEmployeeTurn({ access, contextSource, employee, executionIdentity = null, executionOwnership = null, input, lease, materialIntake, providerRoute, res, runtimeTask, sandboxExecutionContext = null, session, sessionKey, signal = null, turnDecision }) {
    const modelRun = await streamDigitalEmployeeModelResponse({
      access,
      contextSource,
      dependencyContext: turnDecision.dependencyContext,
      employee,
      executionIdentity,
      executionOwnership,
      input,
      lease,
      materialIntake,
      providerRoute,
      res,
      runtimeTask,
      sandboxExecutionContext,
      session,
      sessionKey,
      signal,
      turnDecision,
    });
    const partial = Boolean(modelRun?.partial);
    return {
      ok: !partial,
      status: partial ? "agent_partial_ready" : "agent_reply_ready",
      reason: modelRun?.reason || "managed_digital_employee_chat",
      text: modelRun?.text || "",
      taskOutputManifest: modelRun?.taskOutputManifest || null,
      toolCalls: modelRun?.agentRuntime?.toolCalls || [],
      safeSummary: {
        employeeId: employee.id,
        agentRuntime: runtimeTaskAgentEvidence(modelRun?.agentRuntime, lease),
        contextAssembly: modelRun?.contextAssembly || null,
        responsePolicy: turnDecision.responsePolicy,
        turnIntent: turnDecision.turnIntent,
      },
    };
  }

  async function streamDigitalEmployeeModelResponse(args) {
    const runtimeAdapter = resolveRuntimeAdapter(args.employee);
    if (runtimeAdapter === "codex_cli") {
      if (args.materialIntake) throw new Error("desktop_material_runtime_adapter_unsupported");
      return streamCodexCliResponse({ ...args, adapterSelectionReason: "runtimeAdapter=codex_cli" });
    }
    if (runtimeAdapter !== "responses_api") throw new Error("digital_employee_runtime_adapter_not_registered");
    return streamOpenAiResponse(args);
  }

  async function streamOpenAiResponse({ res, input, session, employee, executionIdentity = null, access, contextSource, dependencyContext, executionOwnership = null, lease, materialIntake, providerRoute, runtimeTask, sandboxExecutionContext = null, sessionKey, signal = null, turnDecision }) {
    const executionSignal = executionOwnership?.signal || signal;
    const executionRuntimeTask = executionOwnership?.task || runtimeTask;
    await effectiveAgentExecutionService.recordProvenance?.({
      dependencyContext,
      runtimeTask: executionRuntimeTask,
    });
    let authorizationDecision = turnDecision;
    const materialToolExecutor = materialIntake ? await createRecoveredMaterialToolExecutor({
      dependencyContext,
      employee,
      materialIntake,
      runtimeTask: executionRuntimeTask,
      turnDecision,
    }) : null;
    const authorizeTaskToolCall=async(toolCall,operation,allOperations)=>{
      if(executionRuntimeTask?.sourceSystemId==="local-personal-automation"){
        try{await getPersonalAutomationService().authorizeLocalScheduleSource(session,input.localScheduleSourceTaskId,input.localScheduleAuthorization);}catch{return {status:"blocked",reason:"personal_automation_authorization_changed"};}
      }
      return turnDispatcher.authorizeToolCall({allOperations,decision:authorizationDecision,operation,toolCall});
    };
    const crmToolExecutor = createFxiaokeCrmReadonlyToolExecutor({
      authorizeToolCall: authorizeTaskToolCall,
      employee,
      accessCheck: effectiveFxiaokeCrmAccessCheck,
      accessContext: {
        actorId: String(session.employeeId || session.email || session.feishuUserId || session.employeeNo || "").trim(),
        actorIssuer: String(session.identitySource || session.authorization?.identitySource || "").trim(),
        departmentId: String(session.departmentId || "").trim(),
        taskId: String(executionRuntimeTask?.id || "").trim(),
      },
      baseUrl: fxiaokeCrmBaseUrl,
      credentialConfigured: effectiveFxiaokeCrmCredentialConfigured,
      credentialProvider: effectiveFxiaokeCrmCredentialProvider,
      fetchImpl: fxiaokeCrmFetchImpl,
      requestTimeoutMs: fxiaokeCrmRequestTimeoutMs,
      serviceClient: fxiaokeCrmServiceClient,
    });
    const managedSandboxToolExecutor = createManagedSandboxExecToolExecutor({
      authorizeLocalWorkspaceCall: createLocalSandboxWorkspaceAuthorization({
        resolveAuthorization: () => {
          if (Date.parse(sandboxExecutionContext?.expiresAt || "") <= Date.now()) throw runtimeRecoveryError("desktop_sandbox_workspace_binding_expired");
          return resolveLocalTaskAuthorization({ runtimeTask: executionRuntimeTask });
        },
        confirmationService: effectiveToolConfirmationService, confirmation: turnDecision.turn?.toolConfirmation,
        confirmationContext: turnDecision.turn?.confirmationContext,
      }),
      authorizeToolCall: authorizeTaskToolCall,
      deviceSessionId: sandboxExecutionContext?.deviceSessionId,
      employee,
      prepareService: sandboxExecPrepareService,
      runtimeTask: executionRuntimeTask,
      session,
      taskOwnership: executionOwnership,
      workspaceInputDigest: sandboxExecutionContext?.workspaceInputDigest,
    });
    const automationTaskId = executionRuntimeTask?.taskId || executionRuntimeTask?.id;
    const automationTask = automationTaskId && contextSource?.session?.sessionId
      ? runtimeTaskService?.readCanonicalExecutionTask?.(automationTaskId, {
        tenantScope: (await sessionRepository.readVerifiedRoute(contextSource.session.sessionId)).tenantScope,
      }) : null;
    const localAutomationExecutor = deviceExecutionRuntimeTools?.createForTask({employee,session,task:executionRuntimeTask,ownership:executionOwnership,platformOnly:true,
      authorizeToolCall:async()=>({status:"blocked"}),authorizePlatformOperation:async({call,task:current})=>{
        try {await getPersonalAutomationService().authorizeConversation(session,current.taskId);
          if (call.toolId === FEISHU_AUTHORIZATION_TOOL_ID) return {status:current.sourceSystemId === "local-personal-automation" ? "blocked" : "allowed"};
          await getPersonalAutomationService().authorizeLocalScheduleTask(session,current);
          if(call.arguments?.callerEmployeeId){
            if(!matchesLocalScheduleConfigContext(call.arguments,currentDigitalEmployees().find(item=>item.id===current.employeeId)))return {status:"blocked"};
            if(call.arguments.employeeId && !currentDigitalEmployees().some(item=>item.id===call.arguments.employeeId && canInvokeDigitalEmployee?.({channelId:"desktop",employee:item,session})))return {status:"blocked"};
          }else if(call.arguments?.action==="create" && call.arguments.employeeId!==current.employeeId)return {status:"blocked"};
          return {status:"allowed"};}catch{return {status:"blocked"};}
      }});
    const localAutomationTool=createLocalPersonalAutomationTool({executor:localAutomationExecutor,task:automationTask,service:getPersonalAutomationService(),session,
      resolveCaller:()=>currentDigitalEmployees().find(item=>item.id===automationTask?.employeeId),
      availableTargets:()=>currentDigitalEmployees().filter(item=>canInvokeDigitalEmployee?.({channelId:"desktop",employee:item,session}))});
    const personalAutomationTool = localAutomationTool || createPersonalAutomationTool({
      service: getPersonalAutomationService(), session, task: automationTask, idempotentEffectService, operationReceiptProjector,allowCreation:false,
    });
    const toolExecutor = await createEmployeeToolExecutor({
      additionalExecutors: [crmToolExecutor, materialToolExecutor, managedSandboxToolExecutor, personalAutomationTool,
        createFeishuAuthorizationTool({executor:localAutomationExecutor,task:automationTask}),
        deviceExecutionRuntimeTools?.createForTask({ employee, session, task: executionRuntimeTask, ownership: executionOwnership,
          authorizeToolCall: authorizeTaskToolCall,
        })],
      authorizeToolCall: authorizeTaskToolCall,
      currentUserToolCredentialLeaseService,
      employee,
      executionIdentity,
      idempotentEffectService,
      managedOpenApiTools,
      materialInputs: materialIntake?.items || [],
      operationReceiptProjector,
      toolCompletionPolicies: skillToolCompletionPolicies(dependencyContext?.callableSkills),
      toolCredentials: input.toolCredentials,
    });
    const submittedToolParameterCard = input.toolParameterContinuation
      ? toolExecutor.validateParameterCardSubmission(input.toolParameterContinuation)
      : null;
    if (submittedToolParameterCard && !submittedToolParameterCard.ok) {
      await materialToolExecutor?.dispose?.();
      return {
        text: "这张参数卡对应的 Tool 合同已经变化，或参数不再符合当前合同。请重新生成参数卡。",
        agentRuntime: {
          adapter: "responses_api_tool_loop",
          realModelRequested: false,
          status: submittedToolParameterCard.error || "tool_parameter_card_invalid",
          requestCount: 0,
          toolCallCount: 0,
          toolCalls: [],
          usage: {},
        },
      };
    }
    const operationReceiptContext = operationReceiptContextFor(executionOwnership);
    let approvedToolCall = effectiveToolConfirmationService.approvedToolCall?.({
      confirmation: turnDecision.turn?.toolConfirmation,
      context: turnDecision.turn?.confirmationContext,
    });
    const pendingToolParameterDrafts = submittedToolParameterCard?.ok
      ? []
      : pendingParameterCardPromptDrafts(toolParameterContinuationRepository?.listDrafts?.({
          employeeId: employee.id,
          routeDigest: contextSource?.route?.routeDigest,
          sessionId: contextSource?.session?.sessionId,
        }) || []);
    const promptInputs = {
      input,
      session,
      employee,
      access,
      dependencyContext,
      lease,
      providerRoute,
      confirmedToolExecution: null,
      pendingToolParameterDrafts,
      toolParameterContinuation: submittedToolParameterCard?.value || null,
      toolRuntimeStatus: toolExecutor.runtimeStatus(),
      toolDefinitions: toolExecutor.toolDefinitions(),
      availableTools: toolExecutor.safeToolCatalog(),
      materialToolExecutor,
      toolExecutor,
    };
    const budgetProbe = buildResponsesPayload({
      ...promptInputs,
      contextAssembly: { contractVersion: "runtime-context-assembly.v1", status: "budgeting" },
      conversationHistory: [],
    });
    let body = budgetProbe;
    let contextSelection;
    let modelRun;
    let taskOutputManifest = null;
    let continuationOptions = {};
    let completedCallIncluded = false;
    let agentRuntimeTask = executionRuntimeTask;
    let confirmedToolExecution = null;
    try {
      continuationOptions = await prepareExecutionContinuation({
        approvedToolCall, body: budgetProbe, promptForSave: () => body,
        contextForSave: () => contextSelection.summary,
        contextSource, executionOwnership, executionRuntimeTask, lease, session,
      });
      approvedToolCall = continuationOptions.confirmedToolCall || approvedToolCall;
      if (approvedToolCall) {
        if (persistentTaskExecution && typeof runtimeActivityRecorder !== "function") {
          throw new TypeError("persistent confirmed Tool execution requires canonical activity recorder");
        }
        if (persistentTaskExecution && typeof runtimeEfficiencyRecorder !== "function") {
          throw new TypeError("persistent confirmed Tool execution requires canonical efficiency recorder");
        }
        const activityExecution = await executeRuntimeToolActivity({
          activitySnapshot: executionRuntimeTask?.activitySnapshot || null,
          confirmedToolCall: true,
          ...(continuationOptions.recoverConfirmedToolCall ? {recoverRecordedResult:true,recoverySequence:1} : {}),
          onActivity: (activity) => writeSse(res, "step", agentToolActivityStep(activity)),
          operationReceiptContext,
          ...(runtimeActivityRecorder ? {
            persistActivity: ({ activitySnapshot }) => runtimeActivityRecorder({
              activitySnapshot,
              runtimeTask: executionRuntimeTask,
            }),
          } : {}),
          ...(runtimeEfficiencyRecorder ? {
            persistEfficiency: ({ activity, executorRetryCount, repeatThreshold, result, toolCall }) =>
              runtimeEfficiencyRecorder({
                mutation: {
                  type: "tool_call_terminal",
                  repeatThreshold,
                  activity,
                  executorRetryCount,
                  result,
                  toolCall,
                },
                runtimeTask: executionRuntimeTask,
              }),
          } : {}),
          runtimeTask: executionRuntimeTask,
          signal: executionSignal,
          timeoutMs: lease.toolExecutionTimeoutMs || 300_000,
          toolCall: approvedToolCall,
          toolExecutor,
        });
        confirmedToolExecution = activityExecution.result;
        await continuationOptions.saveConfirmedExecution?.(confirmedToolExecution);
        if (activityExecution.efficiency?.analysis?.breakerTriggered === true) {
          return {
            partial: true,
            reason: "agent_tool_loop_no_progress",
            text: "检测到连续完全重复且无进展的 Tool 调用，任务已安全停止。",
            agentRuntime: {
              adapter: "responses_api_tool_loop",
              realModelRequested: false,
              status: "agent_tool_loop_no_progress",
              blockedReason: "agent_tool_loop_no_progress",
              requestCount: 0,
              toolCallCount: activityExecution.activitySnapshot.activities.length,
              toolCalls: [],
              usage: {},
            },
          };
        }
        agentRuntimeTask = Object.freeze({
          ...(persistentTaskExecution ? executionOwnership.refreshCurrentLease() : executionRuntimeTask),
          id: executionRuntimeTask?.id || executionRuntimeTask?.taskId,
          activitySnapshot: activityExecution.activitySnapshot,
        });
      }
      if (approvedToolCall) {
        authorizationDecision = {
          ...turnDecision,
          turn: { ...turnDecision.turn, toolConfirmation: null },
        };
      }
      const confirmedEffectStop = confirmedExternalEffectStopResult(confirmedToolExecution, approvedToolCall);
      if (confirmedEffectStop) {
        return confirmedEffectStop;
      }
      promptInputs.confirmedToolExecution = confirmedToolExecution;
      if (confirmedToolExecution) body = buildResponsesPayload({...promptInputs,
        contextAssembly:{contractVersion:"runtime-context-assembly.v1",status:"budgeting"},conversationHistory:[]});
      completedCallIncluded = Boolean(confirmedToolExecution && persistentTaskExecution && executionOwnership);
      // Restoring an original loop must not compact history or call a Provider
      // before its saved identity, contract and budget have been validated.
      contextSelection = continuationOptions.executionContinuation
        ? { summary: continuationOptions.recoveredContextAssembly, conversationHistory: [] }
        : await assembleRuntimeConversationHistory({
          capability: lease.contextCapability,
          compactionPolicy: contextCompactionPolicy,
          contextCompactor: contextCompactor || managedContextCompactor({ lease, runtimeAdapter: "responses_api", runtimeTask: executionRuntimeTask, signal: executionSignal }),
          contextEngine: effectiveContextEngine,
          currentTurnItems: body.input,
          fixedItems: [{ type: "instructions", content: body.instructions }],
          source: contextSource,
          toolDefinitions: body.tools || [],
        });
      if (!continuationOptions.executionContinuation) assertRuntimeConversationContext(contextSelection);
      body = buildResponsesPayload({
        ...promptInputs,
        contextAssembly: contextSelection.summary,
        conversationHistory: contextSelection.conversationHistory,
      });
      modelRun = await effectiveAgentExecutionService.execute({
        ...continuationOptions,
        ...(completedCallIncluded && !continuationOptions.executionContinuation ? {
          initialCompletedToolCall:{toolCall:approvedToolCall,result:confirmedToolExecution},
        } : {}),
        lease,
        onToolActivity: (activity) => {
          writeSse(res, "step", agentToolActivityStep(activity));
          appendTaskToolProgress(executionOwnership, activity);
        },
        prompt: body,
        operationReceiptContext,
        runtimeTask: agentRuntimeTask,
        signal: executionSignal,
        toolExecutor,
      });
      const publishedArtifacts = await publishTaskOutputArtifacts({
        artifacts: materialToolExecutor?.availableOutputArtifacts?.() || [],
        executionOwnership,
        taskArtifactService,
      });
      taskOutputManifest = taskOutputManifestFromPublishedArtifacts({
        publishedArtifacts,
        resultAvailable: true,
        taskId: executionRuntimeTask?.id,
      });
    } finally {
      await materialToolExecutor?.dispose?.();
    }
    if (confirmedToolExecution && !completedCallIncluded) {
      modelRun.agentRuntime = {
        ...modelRun.agentRuntime,
        toolCallCount: Number(modelRun.agentRuntime?.toolCallCount || 0) + 1,
        toolCalls: [{
          callId: approvedToolCall.callId,
          name: approvedToolCall.name,
          arguments: {},
          result: confirmedToolExecution,
          status: cleanText(confirmedToolExecution.status || "completed"),
        }, ...(modelRun.agentRuntime?.toolCalls || [])],
      };
    }
    writeSse(res, "step", step("model", "done", "模型连接成功", "model"));
    writeSse(res, "step", step("stream", "running", "正在流式生成回复", "stream"));
    for (const chunk of chunkText(modelRun.text, 96)) writeSse(res, "delta", { text: chunk });
    writeSse(res, "step", step("stream", "done", "已接收完整回复", "stream"));
    return { ...modelRun, contextAssembly: contextSelection.summary, taskOutputManifest };
  }

  async function prepareExecutionContinuation({ approvedToolCall, body, promptForSave, contextForSave, contextSource,
    executionOwnership, executionRuntimeTask, lease, session }) {
    if (!persistentTaskExecution || !executionContinuationRepository || !executionOwnership) return {};
    const task = executionRuntimeTask;
    const recovered = task.attemptCount > 1 || task.recoveryCount > 0;
    const binding = effectiveAgentExecutionService.continuationBinding(body);
    // Special completion evaluators still need their owning evidence restoration.
    if (!binding.supported) {
      if (recovered) throw runtimeRecoveryError("agent_loop_continuation_completion_boundary_unsupported");
      return {};
    }
    const admission = runtimeTaskService.readExecutionAdmission(task.taskId);
    requireAdmissionTaskMatch(admission, task);
    const route = await sessionRepository.readVerifiedRoute(task.sessionId);
    const routeMatches = value => value && value.routeDigest === admission.routeBinding.routeDigest &&
      value.routeDigest === contextSource.route.routeDigest &&
      ["tenantScope", "actorIssuer", "actorSubjectDigest", "employeeId", "channelId"].every(field => value[field] === task[field]);
    if (!routeMatches(route)) throw runtimeRecoveryError("execution_task_identity_route_mismatch");
    const identity = Object.fromEntries(["tenantScope", "taskId", "actorIssuer", "actorSubjectDigest", "employeeId",
      "sessionId", "inputDigest", "executionDeadlineAt"].map(field => [field, task[field]]));
    identity.routeDigest = route.routeDigest;
    identity.executionBindingDigest = crypto.createHash("sha256").update(JSON.stringify({
      digest: binding.digest,
      provider: Object.fromEntries(["providerRouteId", "providerCredentialId", "baseUrl", "provider", "apiProtocol",
        "authMode", "upstreamDialect", "compat", "capabilityProfileVersion", "contextCapability", "timeoutPolicy",
        "retryCount", "fallbackRouteId", "model", "reasoningEffort"].map(field => [field, lease[field]])),
    })).digest("hex");
    const ownership = Object.fromEntries(["leaseId", "workerIdDigest", "fencingToken"].map(field => [field, executionOwnership.lease[field]]));
    const assertCurrent = async () => {
      executionOwnership.refreshCurrentLease();
      if (runtimePermissionDigest(session) !== admission.permissionDigest ||
        !routeMatches(await sessionRepository.readVerifiedRoute(task.sessionId)) ||
        (await sessionRepository.readCurrentSession(route))?.sessionId !== task.sessionId) {
        throw runtimeRecoveryError("execution_task_identity_revalidation_failed");
      }
      const employee = currentDigitalEmployees().find(value => value.id === task.employeeId);
      if (!employee || String(employee.version || "") !== task.employeeVersion ||
        (typeof canInvokeDigitalEmployee === "function" && !canInvokeDigitalEmployee({ channelId: task.channelId, employee, session }))) {
        throw runtimeRecoveryError("execution_task_entitlement_revoked");
      }
    };
    await assertCurrent();
    let head = executionContinuationRepository.load({ identity, ownership,
      requireExisting: recovered || Number(task.runtimeEvidence?.requestCount || 0) > 0 || Boolean(task.activitySnapshot?.activities?.length) });
    if (head && (head.state.contractVersion !== "digital-employee-execution-continuation.v1" ||
      head.state.bindingDigest !== binding.digest ||
      (head.state.loop ? !head.state.prompt : !head.state.confirmedToolCall || head.state.prompt !== null) ||
      (approvedToolCall && JSON.stringify(head.state.confirmedToolCall) !== JSON.stringify(approvedToolCall)))) {
      throw runtimeRecoveryError("agent_loop_continuation_invalid");
    }
    if (head && head.fencingToken !== ownership.fencingToken) {
      head = executionContinuationRepository.adopt({ identity, ownership, expected: head });
    }
    const saveState = async state => {
      await assertCurrent();
      head = executionContinuationRepository.save({identity,ownership,expectedRevision:head?.revision || 0,state});
      await assertCurrent();
    };
    // Persist the exact approved call before its once-only confirmation is consumed.
    // On recovery this is data for owning receipt lookup, never approval to execute.
    if (!head && approvedToolCall) await saveState({
      contractVersion:"digital-employee-execution-continuation.v1",bindingDigest:binding.digest,
      confirmedToolCall:approvedToolCall,confirmedToolExecution:null,prompt:null,contextAssembly:null,loop:null,
    });
    const restoredHead = head;
    return {
      ...(head?.state.loop ? { executionContinuation: head.state.loop, recoveredPrompt: head.state.prompt,
        recoveredBindingDigest: head.state.bindingDigest,
        recoveredContextAssembly: head.state.contextAssembly || { contractVersion: "runtime-context-assembly.v1", status: "recovered" } } : {}),
      ...(head?.state.confirmedToolCall ? {
        confirmedToolCall:head.state.confirmedToolCall,recoverConfirmedToolCall:recovered,
        saveConfirmedExecution:async result => saveState({...head.state,confirmedToolExecution:result}),
      } : {}),
      onExecutionContinuation: async loop => {
        const originalPrompt = restoredHead?.state.prompt || promptForSave();
        if (effectiveAgentExecutionService.continuationBinding(promptForSave()).digest !== binding.digest) {
          throw runtimeRecoveryError("agent_loop_continuation_invalid");
        }
        await saveState({ contractVersion: "digital-employee-execution-continuation.v1", bindingDigest: binding.digest,
          ...(head?.state.confirmedToolCall ? {confirmedToolCall:head.state.confirmedToolCall,
            confirmedToolExecution:head.state.confirmedToolExecution} : {}),
          prompt: originalPrompt, contextAssembly: restoredHead?.state.contextAssembly || contextForSave(), loop });
      },
    };
  }

  async function streamCodexCliResponse({ res, input, session, employee, access, contextSource, dependencyContext, executionOwnership = null, lease, providerRoute, runtimeTask, signal = null, adapterSelectionReason }) {
    const executionSignal = executionOwnership?.signal || signal;
    const executionRuntimeTask = executionOwnership?.task || runtimeTask;
    if (executionSignal?.aborted || runtimeTaskService?.isCancellationRequested?.(executionRuntimeTask)) {
      return {
        partial: true,
        reason: "agent_turn_canceled",
        text: "任务已取消，运行已在安全边界停止。",
        agentRuntime: {
          adapter: "codex_cli",
          status: "agent_turn_canceled",
          realModelRequested: false,
          requestCount: 0,
          toolCallCount: 0,
          toolCalls: [],
        },
      };
    }
    writeSse(res, "step", step("codex_cli", "running", "直连 API 受账号策略限制，切换 Codex CLI 官方客户端", "model"));
    writeSse(res, "thought", {
      text: "直连 Responses API 未通过账号策略，正在用本机 Codex CLI 官方客户端保持同一 Agent/Worker 运行边界。\n",
    });

    const promptInputs = { input, session, employee, access, dependencyContext, lease, providerRoute, adapterSelectionReason };
    const budgetProbe = buildCodexCliPrompt({
      ...promptInputs,
      contextAssembly: { contractVersion: "runtime-context-assembly.v1", status: "budgeting" },
      conversationHistory: [],
    });
    const contextSelection = await assembleRuntimeConversationHistory({
      capability: lease.contextCapability,
      compactionPolicy: contextCompactionPolicy,
      contextCompactor: contextCompactor || managedContextCompactor({ lease, runtimeAdapter: "codex_cli", runtimeTask: executionRuntimeTask, signal: executionSignal }),
      contextEngine: effectiveContextEngine,
      currentTurnItems: [{ type: "codex_cli_prompt", content: budgetProbe }],
      source: contextSource,
    });
    assertRuntimeConversationContext(contextSelection);
    const prompt = buildCodexCliPrompt({
      ...promptInputs,
      contextAssembly: contextSelection.summary,
      conversationHistory: contextSelection.conversationHistory,
    });
    const result = await runCodexCliRuntime({
      model: lease.model,
      reasoningEffort: lease.reasoningEffort,
      prompt,
      signal: executionSignal,
    });

    writeSse(res, "step", step("codex_cli", "done", `Codex CLI 官方客户端已返回，usage input ${result.usage?.input_tokens || 0} / output ${result.usage?.output_tokens || 0}`, "model"));
    writeSse(res, "step", step("stream", "running", "正在回传 CLI 执行结果", "stream"));
    for (const chunk of chunkText(result.text, 96)) {
      writeSse(res, "delta", { text: chunk });
    }
    writeSse(res, "step", step("stream", "done", "已接收完整回复", "stream"));
    return {
      text: result.text,
      contextAssembly: contextSelection.summary,
      agentRuntime: {
        adapter: "codex_cli",
        realModelRequested: true,
        status: "model_response_received",
        requestCount: 1,
        toolCallCount: 0,
        toolCalls: [],
        usage: result.usage || {},
      },
    };
  }

  function managedContextCompactor({ lease, runtimeAdapter, runtimeTask = null, signal = null }) {
    return createManagedContextCompactor({
      capability: lease.contextCapability,
      estimatorRegistry: effectiveTokenEstimatorRegistry,
      onDiagnostic:event=>console.info("[context-compaction]",JSON.stringify(event)),
      runPrompt: async (prompt) => {
        if (runtimeAdapter === "codex_cli") {
          const result = await runCodexCliRuntime({
            model: lease.model,
            reasoningEffort: lease.reasoningEffort,
            prompt: `${prompt.instructions}\n\n${prompt.input[0].content}`,
            signal,
          });
          if (signal?.aborted) throw runtimeRecoveryError("agent_turn_canceled");
          return result.text;
        }
        const requestCountBefore=Number(runtimeTask?.runtimeEvidence?.requestCount || 0);
        const result = await effectiveResponsesAgentRunner.run({
          lease,
          persistRuntimeEvidence: false,
          prompt: {
            ...prompt,
            model: lease.model,
            stream: true,
            store: false,
            max_output_tokens: Math.min(prompt.max_output_tokens, lease.contextCapability.reserve.outputTokens),
          },
          runtimeTask,
          signal,
        });
        const requestCount=Math.max(1,Number(result.agentRuntime?.requestCount || 1)-requestCountBefore);
        if (signal?.aborted || result.reason === "agent_turn_canceled" || result.partial===true) {
          const error=runtimeRecoveryError(signal?.aborted || result.reason === "agent_turn_canceled"?"agent_turn_canceled":"context_compaction_provider_failed");
          error.attempts=requestCount;throw error;
        }
        return {text:result.text,requestCount};
      },
    });
  }

  function buildResponsesPayload({ input, session, employee, access, contextAssembly = null, conversationHistory = [], dependencyContext, lease, materialToolExecutor = null, providerRoute, confirmedToolExecution = null, pendingToolParameterDrafts = [], toolParameterContinuation = null, toolExecutor }) {
    const recentMessages = normalizeSessionTurns(conversationHistory);
    const taskOutputEvidence = extractRecentTaskOutputEvidence(recentMessages);
    const safeContext = buildDigitalEmployeeSafeContext({
      session,
      employee,
      access,
      activeViewLabel: input.activeViewLabel,
      dependencyContext,
      desktopMaterial: input.channelId === "desktop" ? input.desktopMaterial : null,
      desktopMaterialRuntimeReady: Boolean(materialToolExecutor),
      contextAssembly,
      taskOutputEvidence,
      providerRoute,
      cleanText,
      runtimeScopeInstruction,
      sanitizeDesktopMaterialContext,
    });
    const referenceContext = buildDigitalEmployeeReferenceContext({ basicSkills, businessSkills: currentBusinessSkillsList(), digitalEmployees: currentDigitalEmployees(), employee });
    return effectiveAgentExecutionService.buildPrompt({
      completionContract: resolveSkillToolCompletionContract({
        callableSkills: dependencyContext?.callableSkills,
        userText: normalizeModelInputText(input.message),
      }),
      conversationHistory: recentMessages,
      dependencyContext,
      employeeIdentity: {
        id: employee.id,
        name: employeeDisplayName(employee),
        title: employee.title,
        objective: employee.objective,
        configuredFunctions: employee.configuredFunctions,
        identityBoundaries: employee.identityBoundaries,
      },
      references: [referenceContext],
      runtimeContext: { currentTurn: { text: normalizeModelInputText(input.message) }, confirmedToolExecution, pendingToolParameterDrafts, toolParameterContinuation },
      safeContext,
      toolExecutor,
      lease,
      maxOutputTokens: providerBudgetedMaxOutputTokens(employee, lease),
      outputFormat: input.outputFormat || null,
      executionBudget: input.executionBudget || null,
      stream: true,
    });
  }

  function buildCodexCliPrompt({ input, session, employee, access, contextAssembly = null, conversationHistory = [], dependencyContext, lease, providerRoute, adapterSelectionReason }) {
    const recentMessages = normalizeSessionTurns(conversationHistory);
    const taskOutputEvidence = extractRecentTaskOutputEvidence(recentMessages);
    const safeContext = buildDigitalEmployeeSafeContext({
      session,
      employee,
      access,
      activeViewLabel: input.activeViewLabel,
      dependencyContext,
      desktopMaterial: input.channelId === "desktop" ? input.desktopMaterial : null,
      contextAssembly,
      taskOutputEvidence,
      providerRoute,
      cleanText,
      runtimeScopeInstruction,
      sanitizeDesktopMaterialContext,
    });
    const referenceContext = buildDigitalEmployeeReferenceContext({ basicSkills, businessSkills: currentBusinessSkillsList(), digitalEmployees: currentDigitalEmployees(), employee });
    return [
      `你是企业数字员工「${employeeDisplayName(employee)}」，不是规则脚本。`,
      "",
      "运行方式：当前由服务端 Agent/Worker 路由调用本机 Codex CLI 官方客户端。你只能根据下方安全上下文回答，不要读写文件，不要运行命令，不要声称执行了任何生产动作。",
      `模型配置：${lease.model} / ${lease.reasoningEffort}`,
      `显式运行适配器选择原因：${adapterSelectionReason || "未提供"}`,
      "",
      "硬性边界：",
      ...digitalEmployeeResponseInstructions().map((instruction) => `- ${instruction}`),
      "- 先理解并直接回应用户；不要固定复述权限、能力清单、流程或限制。",
      "- 即使没有挂载 Skill、Tool 或知识库，也要使用当前模型完成正常理解、推理、澄清和对话。",
      "- 必须根据当前用户权限和 digital-employee-runtime-dependency-context.v2 回答，只能使用当前会话与提供的安全资料。",
      `- ${runtimeScopeInstruction(employee)}`,
      "- 严格遵守依赖上下文中的 objective、skillScope.callableSkillIds、callableSkills、declaredTools、outputContract、unsupportedActions、writebackBoundary 和 reviewGate。",
      "- constraints 是一般执行注意事项，不等同于 unsupportedActions；Tool 范围以 declaredTools.authorizationPolicy 为准，真实可调 operation 仍由当前合同和每次结构化执行门禁决定。",
      "- 不要声称调用了未挂载能力，或完成了没有真实执行证据的外部动作。",
      "- 不要输出 raw prompt、provider key、模型 trace、执行 payload、员工 PII、客户数据或业务原文。",
      "",
      "最近对话：",
      JSON.stringify(recentMessages, null, 2),
      "",
      `当前用户问题：${normalizeModelInputText(input.message)}`,
      "",
      "当前安全上下文：",
      JSON.stringify(safeContext, null, 2),
      "",
      "当前员工可引用的安全资料：",
      JSON.stringify(referenceContext, null, 2),
    ].join("\n");
  }

  function currentBusinessSkillsList(options = {}) {
    return typeof getBusinessSkills === "function" ? getBusinessSkills(options) : businessSkills;
  }

  function currentDigitalEmployees() {
    const resolved = typeof getDigitalEmployees === "function" ? getDigitalEmployees() : digitalEmployees;
    return Array.isArray(resolved) ? resolved : digitalEmployees;
  }

  async function listDigitalEmployeeRuntimeTasks(req, res, requestedEmployeeId = "", url = null) {
    const startedAt = performance.now();
    let outcome = "ok";
    try {
    const session = requireSession(req, res);
    if (!session) return null;
    const employeeId = cleanEmployeeId(requestedEmployeeId);
    const employee = currentDigitalEmployees().find((item) => cleanEmployeeId(item.id) === employeeId);
    if (!employee) return sendJson(res, 404, { ok: false, error: "digital_employee_not_found" });
    if (typeof canInvokeDigitalEmployee === "function" && !canInvokeDigitalEmployee({
      channelId: "management_console",
      employee,
      session,
    })) {
      return sendJson(res, 403, { ok: false, error: "digital_employee_access_required" });
    }
    const canViewAllTasks = canManageRuntimeTasks(session, employee);
    const canViewBusinessReferences = canViewAllTasks &&
      hasPermission(session.permissions || [], "system:*");
    const pageLimit = runtimeTaskMonitorPageLimit(url?.searchParams?.get("limit"));
    const pageOffset = runtimeTaskMonitorPageOffset(url?.searchParams?.get("offset"));
    const persistedTasks = runtimeTaskService?.listTasks?.(employeeId, {
      actor: session,
      includeAll: canViewAllTasks,
      order: "recent",
      limit: pageLimit + 1,
      offset: pageOffset,
    }) || [];
    const fallbackTasks = pageOffset === 0 && !persistedTasks.length &&
      canViewAllTasks && typeof runtimeEventStore?.listEmployeeRuntimeTasks === "function"
      ? runtimeEventStore.listEmployeeRuntimeTasks(employeeId)
      : persistedTasks;
    const orderedTasks = Array.isArray(fallbackTasks) ? fallbackTasks : [];
    const hasMore = orderedTasks.length > pageLimit;
    const tasks = orderedTasks.slice(0, pageLimit);
    const presentedTasks = await presentRuntimeTasks({
      tasks,
      session,
      runtimeTaskService,
      resolveRuntimeTaskActorDisplayName,
      resolveRuntimeTaskBusinessReference: canViewBusinessReferences
        ? resolveRuntimeTaskBusinessReference
        : null,
      resolveRuntimeTaskSourceDisplayName,
      actorDisplayNameTimeoutMs: runtimeTaskActorDisplayNameTimeoutMs,
      cleanText,
    });
    return sendJson(res, 200, {
      ok: true,
      contractVersion: "digital-employee-runtime-tasks.v2",
      employee: { id: employee.id, name: employeeDisplayName(employee), version: employee.version },
      runtime: {
        canCancelTasks: Boolean(runtimeTaskService) && canViewAllTasks,
        canViewBusinessReferences,
        canSubmitTaskFeedback: Boolean(runtimeTaskService),
        source: persistedTasks.length || pageOffset > 0 ? "center_runtime_task_service" : "digital_employee_runtime_events",
      },
      tasks: presentedTasks,
      page: {
        limit: pageLimit,
        offset: pageOffset,
        hasMore,
      },
      privacyBoundary: "仅返回任务调用安全元数据和经认证账号或身份目录解析的展示名；system:* 管理员可额外看到独立加密展示投影中的业务编号。不返回用户原话、回复正文、模型 trace、执行 payload、凭证、合同正文或其他员工信息。",
    });
    } catch (error) {
      outcome = "error";
      throw error;
    } finally {
      runtimePerformanceObserver?.record?.({
        durationMs: performance.now() - startedAt,
        metricId: "digital_employee_runtime_task_list",
        outcome,
      });
    }
  }

  function runtimeTaskMonitorPageLimit(value) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0
      ? Math.min(RUNTIME_TASK_MONITOR_PAGE_SIZE, parsed)
      : RUNTIME_TASK_MONITOR_PAGE_SIZE;
  }

  function runtimeTaskMonitorPageOffset(value) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0
      ? Math.min(RUNTIME_TASK_MONITOR_MAX_OFFSET, parsed)
      : 0;
  }

  function currentUserTaskEmployees(session) {
    return currentDigitalEmployees().filter((employee) =>
      typeof canInvokeDigitalEmployee !== "function" || canInvokeDigitalEmployee({
        channelId: "desktop",
        employee,
        session,
      })
    );
  }

  async function listCurrentUserRuntimeTasks(req, res) {
    const session = requireSession(req, res);
    if (!session) return null;
    if (!runtimeTaskService?.listCurrentUserTasks) {
      return sendJson(res, 501, { ok: false, error: "runtime_task_queue_service_unavailable" });
    }
    try {
      const page = runtimeTaskService.listCurrentUserTasks({
        actor: session,
        employees: currentUserTaskEmployees(session),
        limit: 100,
        excludedTaskTypes: ["group_step"],
      });
      // A page can contain many tasks from one encrypted session. Reuse reads
      // only for this authenticated request; each task retains its own fences.
      const routes = new Map(), transcripts = new Map();
      const once = (cache, key, read) => {
        if (!cache.has(key)) cache.set(key, Promise.resolve().then(read));
        return cache.get(key);
      };
      const tasks = await Promise.all(page.tasks.map(async projected => {
        try {
          const expected = resolveSessionRoute({ channelId: "desktop", employeeId: projected.employeeId, session });
          const task = runtimeTaskService.readCanonicalExecutionTask?.(projected.id, { tenantScope: expected.tenantScope });
          if (!task || task.executionInputRef?.kind !== "transcript_entry" || ["tenantScope", "actorIssuer", "actorSubjectDigest"].some(key => task[key] !== expected[key])) return projected;
          const routeKey = JSON.stringify([expected.tenantScope, expected.actorIssuer, expected.actorSubjectDigest, projected.employeeId, expected.channelId, task.sessionId]);
          const route = await once(routes, routeKey, () => sessionRepository.readVerifiedRoute(task.sessionId));
          if (!route || ["tenantScope", "actorIssuer", "actorSubjectDigest", "employeeId", "channelId"].some(key => route[key] !== task[key])) return projected;
          const transcriptKey = JSON.stringify([routeKey, route.routeDigest, route.channelId]);
          const entries = await once(transcripts, transcriptKey, async () => {
            const transcript = await sessionRepository.readTranscript(task.sessionId);
            const entries = new Map();
            for (const entry of transcript) {
              if (entry.type === "message" && entry.message?.role === "user" && !entries.has(entry.entryId)) entries.set(entry.entryId, entry);
            }
            return entries;
          });
          const entry = entries.get(task.executionInputRef.refId);
          const title = conciseWorkItemTitle(entry?.message?.content);
          return title ? { ...projected, taskTitle: title } : projected;
        } catch { return projected; }
      }));
      return sendJson(res, 200, { ok: true, ...page, tasks });
    } catch (error) {
      return sendJson(res, runtimeTaskQueueErrorStatus(error), {
        ok: false,
        error: error?.code || "runtime_task_queue_projection_failed",
      });
    }
  }

  async function reorderCurrentUserRuntimeTaskQueue(req, res) {
    const session = requireSession(req, res);
    if (!session) return null;
    if (!runtimeTaskService?.reorderCurrentUserQueue) {
      return sendJson(res, 501, { ok: false, error: "runtime_task_queue_service_unavailable" });
    }
    try {
      const request = await readJsonBody(req, 16 * 1024);
      const page = runtimeTaskService.reorderCurrentUserQueue({
        actor: session,
        employees: currentUserTaskEmployees(session),
        request,
        excludedTaskTypes: ["group_step"],
      });
      return sendJson(res, 200, { ok: true, ...page });
    } catch (error) {
      return sendJson(res, runtimeTaskQueueErrorStatus(error), {
        ok: false,
        error: error?.code || "runtime_task_queue_reorder_failed",
      });
    }
  }

  function readDigitalEmployeeRuntimeTaskEvents(req, res, url, requestedEmployeeId = "", encodedTaskId = "") {
    const session = requireSession(req, res);
    if (!session) return null;
    if (!runtimeTaskService?.readTaskEvents) {
      return sendJson(res, 501, { ok: false, error: "runtime_task_event_service_unavailable" });
    }
    const employeeId = cleanEmployeeId(requestedEmployeeId);
    const employee = currentDigitalEmployees().find((item) => cleanEmployeeId(item.id) === employeeId);
    if (!employee) return sendJson(res, 404, { ok: false, error: "digital_employee_not_found" });
    let taskId;
    try {
      taskId = decodeURIComponent(encodedTaskId);
    } catch {
      return sendJson(res, 400, { ok: false, error: "runtime_task_id_invalid" });
    }
    const task = runtimeTaskService.findTask?.(employeeId, taskId, { actor: session });
    if (!task) return sendJson(res, 404, { ok: false, error: "runtime_task_not_found" });
    const channelId = ["desktop", "management_console"].includes(task.trigger?.channel)
      ? task.trigger.channel
      : "management_console";
    if (typeof canInvokeDigitalEmployee === "function" && !canInvokeDigitalEmployee({ channelId, employee, session })) {
      return sendJson(res, 403, { ok: false, error: "digital_employee_access_required" });
    }
    const includeAll = canManageRuntimeTasks(session, employee);
    const requestedAfterSeq = url.searchParams.has("afterSeq")
      ? url.searchParams.get("afterSeq")
      : req.headers?.["last-event-id"] || 0;
    const requestedLimit = url.searchParams.get("limit") || 100;
    let page;
    try {
      page = runtimeTaskService.readTaskEvents({
        actor: session,
        employeeId,
        taskId,
        afterSeq: requestedAfterSeq,
        limit: requestedLimit,
        includeAll,
      });
    } catch (error) {
      return sendTaskEventReadError(res, error);
    }
    if (page.resetRequired) {
      return sendJson(res, 410, {
        ok: false,
        error: "task_event_cursor_expired",
        requestedAfterSeq: Number(requestedAfterSeq),
        earliestAvailableSeq: page.minAvailableSeq,
        latestSeq: page.latestSeq,
        taskStatus: page.task.status,
        recovery: "refresh_conversation_history",
      });
    }
    const acceptsSse = String(req.headers?.accept || "").toLowerCase().includes("text/event-stream");
    if (!acceptsSse) return sendJson(res, 200, { ok: true, ...page });
    startSse(res);
    let afterSeq = Number(requestedAfterSeq || 0);
    let latestSeq = page.latestSeq;
    let closed = false;
    let pollTimer = null;
    let heartbeatTimer = null;
    let connectionTimer = null;
    const finish = () => {
      if (closed) return;
      closed = true;
      if (pollTimer) clearInterval(pollTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (connectionTimer) clearTimeout(connectionTimer);
      if (!res.writableEnded) res.end();
    };
    const writePage = (current) => {
      for (const event of current.events) {
        if (event.seq <= afterSeq) continue;
        writeSseWithId(res, event.seq, "task-event", event);
        afterSeq = event.seq;
      }
      latestSeq = current.latestSeq;
      if (current.terminal && afterSeq >= current.latestSeq) finish();
    };
    writePage(page);
    if (closed) return null;
    pollTimer = setInterval(() => {
      if (closed) return;
      try {
        const current = runtimeTaskService.readTaskEvents({
          actor: session,
          employeeId,
          taskId,
          afterSeq,
          limit: 200,
          includeAll,
        });
        if (current.resetRequired) {
          writeSse(res, "error", { code: "task_event_cursor_expired", recovery: "refresh_conversation_history" });
          return finish();
        }
        writePage(current);
      } catch (error) {
        writeSse(res, "error", { code: safeTaskEventErrorCode(error) });
        finish();
      }
    }, 500);
    heartbeatTimer = setInterval(() => {
      if (!closed && typeof res.write === "function") {
        res.write(`: ${JSON.stringify({ contractVersion: "task-event-heartbeat.v1", taskId, latestSeq, emittedAt: new Date().toISOString() })}\n\n`);
      }
    }, 15_000);
    connectionTimer = setTimeout(finish, 25_000);
    res.on?.("close", finish);
    return null;
  }

  async function readConversationSubmission(req,res,url,employeeId) {
    const session=requireSession(req,res);if(!session)return null;
    const employee=currentDigitalEmployees().find(item=>cleanEmployeeId(item.id)===cleanEmployeeId(employeeId));
    if(!employee)return sendJson(res,404,{ok:false,error:"digital_employee_not_found"});
    if(typeof canInvokeDigitalEmployee==="function" && !canInvokeDigitalEmployee({channelId:"desktop",employee,session}))return sendJson(res,403,{ok:false,error:"digital_employee_access_required"});
    const requestId=url.searchParams.get("requestId");
    if(typeof requestId!=="string" || !/^[A-Za-z0-9_.:-]{1,240}$/.test(requestId))return sendJson(res,400,{ok:false,error:"conversation_submission_request_invalid"});
    if(!runtimeTaskService?.readCanonicalExecutionTask)return sendJson(res,503,{ok:false,error:"runtime_task_service_unavailable"});
    const route=resolveSessionRoute({channelId:"desktop",employeeId:employee.id,session,sessionKey:runtimeSessionKey({channelId:"desktop",employeeId:employee.id,session})});
    try{return sendJson(res,200,{ok:true,contractVersion:"conversation-submission-status.v1",...await conversationSubmissionStatus({runtimeTaskService,sessionRepository,route,requestId})});}
    catch{return sendJson(res,503,{ok:false,error:"conversation_submission_unavailable"});}
  }

  async function readToolConfirmationSubmission(req, res, url, employeeId, encodedId) {
    const session = requireSession(req, res);
    if (!session) return null;
    const employee = currentDigitalEmployees().find(item => cleanEmployeeId(item.id) === cleanEmployeeId(employeeId));
    if (!employee) return sendJson(res, 404, { ok: false, error: "digital_employee_not_found" });
    const channelId = url.searchParams.get("channelId") === "management_console" ? "management_console" : "desktop";
    if (typeof canInvokeDigitalEmployee === "function" && !canInvokeDigitalEmployee({ channelId, employee, session })) {
      return sendJson(res, 403, { ok: false, error: "digital_employee_access_required" });
    }
    let id;
    try { id = decodeURIComponent(encodedId); } catch { return sendJson(res, 400, { ok: false, error: "tool_confirmation_invalid" }); }
    const confirmation = normalizeToolConfirmation({ contractVersion: "tool-call-confirmation.v1", id, decision: "approved" });
    if (!confirmation) return sendJson(res, 400, { ok: false, error: "tool_confirmation_invalid" });
    const route = resolveSessionRoute({ channelId, employeeId: employee.id, session });
    const current = await sessionRepository.readCurrentSession(route);
    const result = current?.sessionId ? confirmationSubmissionStatus({ service: effectiveToolConfirmationService,
      runtimeTaskService, route, sessionId: current.sessionId, confirmation, requestId: `tool-confirmation:${id}` }) : { status: "unavailable" };
    return sendJson(res, 200, { ok: true, contractVersion: "tool-confirmation-submission.v1", ...result });
  }

  async function readDigitalEmployeeRuntimeTaskResult(req, res, requestedEmployeeId = "", encodedTaskId = "") {
    const session = requireSession(req, res);
    if (!session) return null;
    if (!runtimeTaskService?.readTaskResultReference) {
      return sendJson(res, 501, { ok: false, error: "runtime_task_result_service_unavailable" });
    }
    const employeeId = cleanEmployeeId(requestedEmployeeId);
    const employee = currentDigitalEmployees().find((item) => cleanEmployeeId(item.id) === employeeId);
    if (!employee) return sendJson(res, 404, { ok: false, error: "digital_employee_not_found" });
    let taskId;
    try {
      taskId = decodeURIComponent(encodedTaskId);
    } catch {
      return sendJson(res, 400, { ok: false, error: "runtime_task_id_invalid" });
    }
    let reference;
    try {
      reference = runtimeTaskService.readTaskResultReference({ actor: session, employeeId, taskId });
    } catch (error) {
      const status = error?.code === "runtime_task_result_not_available" ? 409 : 404;
      return sendJson(res, status, { ok: false, error: status === 409 ? error.code : "runtime_task_not_found" });
    }
    if (typeof canInvokeDigitalEmployee === "function" && !canInvokeDigitalEmployee({
      channelId: reference.channelId,
      employee,
      session,
    })) {
      return sendJson(res, 403, { ok: false, error: "digital_employee_access_required" });
    }
    const route = await sessionRepository.readVerifiedRoute(reference.sessionId).catch(() => null);
    if (!route || !isSameDigitalEmployeeIdentity(route.employeeId, employeeId) || route.channelId !== reference.channelId ||
      route.actorIssuer !== reference.actorIssuer || route.actorSubjectDigest !== reference.actorSubjectDigest) {
      return sendJson(res, 404, { ok: false, error: "runtime_task_result_not_found" });
    }
    const entry = await readRuntimeConversationResult({
      expectedSessionId: reference.sessionId,
      source: { authority: "session_foundation", route, sessionRepository },
      taskId,
    }).catch(() => null);
    if (!entry?.entryId || entry.message?.role !== "assistant") {
      return sendJson(res, 404, { ok: false, error: "runtime_task_result_not_found" });
    }
    const toolParameterCards = toolParameterContinuationRepository?.listDrafts?.({
      employeeId: reference.executionEmployeeId || employeeId,
      routeDigest: route.routeDigest,
      sessionId: reference.sessionId,
      sourceTaskId: taskId,
    }) || [];
    const activeSession = await sessionRepository.readCurrentSession(route);
    return sendJson(res, 200, {
      ok: true,
      contractVersion: "digital-employee-task-result.v1",
      employeeId,
      taskId,
      conversationSession: { sessionId: reference.sessionId },
      toolParameterCards,
      toolConfirmations: activeSession?.sessionId === reference.sessionId
        ? effectiveToolConfirmationService.pendingRequests?.(persistentToolConfirmationContext(route, reference.sessionId, taskId)) || []
        : [],
      result: {
        entryId: entry.entryId,
        seq: entry.seq,
        role: "assistant",
        text: entry.message.content,
        createdAt: entry.createdAt,
      },
    });
  }

  async function cancelDigitalEmployeeRuntimeTask(req, res, requestedEmployeeId = "", taskId = "") {
    const context = authorizedRuntimeTaskContext(req, res, requestedEmployeeId);
    if (!context) return null;
    if (!runtimeTaskService) return sendJson(res, 501, { ok: false, error: "runtime_task_service_unavailable" });
    const task = runtimeTaskService.findTask?.(context.employee.id, decodeURIComponent(taskId));
    if (task && !canManageRuntimeTasks(context.session, context.employee) && !runtimeTaskService.isTaskOwnedBy?.(task, context.session)) {
      return sendJson(res, 403, { ok: false, error: "runtime_task_cancel_governance_required" });
    }
    const input = await readJsonBody(req, 4 * 1024);
    const result = runtimeTaskService.cancelTask({
      actor: context.session,
      employeeId: context.employee.id,
      reasonCode: input.reasonCode,
      taskId: decodeURIComponent(taskId),
    });
    return sendJson(res, result.statusCode, { ...result, contractVersion: "digital-employee-runtime-task.v2" });
  }

  async function submitDigitalEmployeeRuntimeTaskFeedback(req, res, requestedEmployeeId = "", taskId = "") {
    const context = authorizedRuntimeTaskContext(req, res, requestedEmployeeId);
    if (!context) return null;
    if (!runtimeTaskService) return sendJson(res, 501, { ok: false, error: "runtime_task_service_unavailable" });
    const input = await readJsonBody(req, 16 * 1024);
    const task = runtimeTaskService.findTask?.(context.employee.id, decodeURIComponent(taskId));
    if (task && !canManageRuntimeTasks(context.session, context.employee) && !runtimeTaskService.isTaskOwnedBy?.(task, context.session)) {
      return sendJson(res, 403, { ok: false, error: "runtime_task_feedback_access_required" });
    }
    const result = runtimeTaskService.submitFeedback({
      actor: context.session,
      employee: context.employee,
      expectedRevision: input.expectedRevision,
      idempotencyKey: input.idempotencyKey,
      rating: input.rating,
      reasonCode: input.reasonCode,
      sourceChannel: input.channelId === "desktop" ? "desktop" : "management_console",
      taskId: decodeURIComponent(taskId),
    });
    return sendJson(res, result.statusCode, { ...result, contractVersion: "digital-employee-runtime-task.v2" });
  }

  function authorizedRuntimeTaskContext(req, res, requestedEmployeeId = "") {
    const session = requireSession(req, res);
    if (!session) return null;
    const employeeId = cleanEmployeeId(requestedEmployeeId);
    const employee = currentDigitalEmployees().find((item) => cleanEmployeeId(item.id) === employeeId);
    if (!employee) {
      sendJson(res, 404, { ok: false, error: "digital_employee_not_found" });
      return null;
    }
    if (typeof canInvokeDigitalEmployee === "function" && !canInvokeDigitalEmployee({ channelId: "management_console", employee, session })) {
      sendJson(res, 403, { ok: false, error: "digital_employee_access_required" });
      return null;
    }
    return { employee, session };
  }
}

function runtimeTaskQueueErrorStatus(error) {
  const code = String(error?.code || "");
  if ([
    "runtime_task_queue_contract_unsupported",
    "runtime_task_queue_employee_id_invalid",
    "runtime_task_queue_order_duplicate",
    "runtime_task_queue_order_invalid",
    "runtime_task_queue_request_field_unsupported",
    "runtime_task_queue_request_invalid",
    "runtime_task_queue_revision_invalid",
  ].includes(code)) return 400;
  if (code === "runtime_task_queue_employee_not_found") return 404;
  if (code.includes("conflict") || [
    "runtime_task_queue_lane_too_large",
    "runtime_task_queue_employee_identity_conflict",
  ].includes(code)) return 409;
  return 500;
}

function requireDesktopMaterialBindingMatch(binding = {}, { admission = {}, task = {} } = {}) {
  const supportedAdapter = (binding.sourceKind === "channel_resource" && binding.adapterId === "desktop-material-intake.v1") ||
    (binding.sourceKind === "device_workspace_input" && binding.adapterId === "device-workspace-input.v1") ||
    (binding.sourceKind === "reusable_artifact_grant" && binding.adapterId === "reusable-artifact-library.v1") ||
    (binding.sourceKind === "approved_workspace_continuation" && binding.adapterId === "approved-workspace-continuation.v1");
  const matches = binding.contractVersion === "task-material-binding.v1" &&
    supportedAdapter &&
    binding.taskId === task.taskId &&
    binding.tenantScope === task.tenantScope &&
    binding.actorIssuer === task.actorIssuer &&
    binding.actorSubjectDigest === task.actorSubjectDigest &&
    binding.employeeId === task.employeeId &&
    binding.employeeVersion === task.employeeVersion &&
    binding.sessionId === task.sessionId &&
    binding.channelId === task.channelId &&
    binding.routeDigest === admission.routeBinding?.routeDigest &&
    binding.transcriptEntryId === task.executionInputRef?.refId;
  if (!matches) throw runtimeRecoveryError("task_material_binding_scope_mismatch");
}

function sandboxExecutionContextFor({ bindings = [], deviceSessionRegistry = null, runtimeTask = null, session = null, nativeSource = null } = {}) {
  const deviceBinding = Array.isArray(bindings)
    ? bindings.find((binding) => binding?.sourceKind === "device_workspace_input" && binding?.adapterId === "device-workspace-input.v1")
    : null;
  const workspaceInputDigest = String((nativeSource?.nativeBinding || deviceBinding)?.payload?.workspaceInputDigest || "").trim().toLowerCase();
  const deviceSession = deviceSessionRegistry?.resolveTask?.({ runtimeTask, session });
  if (!/^[a-f0-9]{64}$/.test(workspaceInputDigest) || !/^dws_[a-f0-9]{32}$/.test(String(deviceSession?.deviceSessionId || ""))) {
    return null;
  }
  return Object.freeze({
    deviceSessionId: deviceSession.deviceSessionId,
    workspaceInputDigest,
    expiresAt: (nativeSource?.nativeBinding || deviceBinding)?.expiresAt || "",
  });
}

function hasDeviceWorkspaceMaterialBinding(bindings = []) {
  return Array.isArray(bindings) && bindings.some((binding) =>
    binding?.sourceKind === "device_workspace_input" && binding?.adapterId === "device-workspace-input.v1" || isApprovedDeviceWorkspaceContinuation(binding));
}

function sandboxExecutionContextFailureCode({ bindings = [], deviceSessionRegistry = null, runtimeTask = null, session = null } = {}) {
  const deviceBinding = Array.isArray(bindings)
    ? bindings.find((binding) => binding?.sourceKind === "device_workspace_input" && binding?.adapterId === "device-workspace-input.v1")
    : null;
  const workspaceInputDigest = String(deviceBinding?.payload?.workspaceInputDigest || "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(workspaceInputDigest)) return "desktop_sandbox_workspace_binding_invalid";
  const status = String(deviceSessionRegistry?.resolveTaskStatus?.({ runtimeTask, session }) || "").trim();
  return /^[-_a-z0-9]{1,80}$/.test(status) && status !== "bound"
    ? `desktop_sandbox_${status}`
    : "desktop_sandbox_task_binding_unavailable";
}

function desktopSandboxDeviceSessionIdFor(req = null, session = null, registry = null) {
  const header = req?.headers?.["x-digital-workforce-device-session"];
  const deviceSessionId = Array.isArray(header) ? "" : String(header || "").trim().toLowerCase();
  return /^dws_[a-f0-9]{32}$/.test(deviceSessionId) && registry?.isBound?.({ deviceSessionId, session })
    ? deviceSessionId
    : "";
}

function persistentToolConfirmationContext(route, sessionId, taskId = "") {
  if (!route?.routeDigest || !route.employeeId || !route.actorSubjectDigest || !sessionId) throw runtimeRecoveryError("tool_confirmation_context_invalid");
  return confirmationContext(route, sessionId, taskId);
}

function cleanReusableArtifactGrantId(value) {
  const text = String(value || "").trim();
  return /^material_[a-f0-9]{64}$/.test(text) ? text : "";
}

function pendingParameterCardPromptDrafts(cards = []) {
  return (Array.isArray(cards) ? cards : []).flatMap((card) => {
    if (card?.contractVersion !== "tool-parameter-card.v2" || card.status !== "draft") return [];
    const toolId = String(card.toolId || "").trim();
    const operationId = String(card.operationId || "").trim();
    if (!toolId || !operationId) return [];
    return [{
      contractVersion: "tool-parameter-draft-summary.v1",
      toolId,
      operationId,
      title: String(card.title || operationId).trim().slice(0, 160),
    }];
  }).slice(0, 4);
}

export {
  appendTaskToolProgress,
  confirmedExternalEffectStopResult,
  desktopMaterialContractsCurrent,
  executionTaskEventActivity,
  executionTaskWaitHandoffPresentation,
  pendingParameterCardPromptDrafts,
  runtimeSessionKey,
  runtimeTaskAgentEvidence,
  sanitizeDesktopMaterialContext,
};
