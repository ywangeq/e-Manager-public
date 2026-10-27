import { isDeviceExecutionFailureCode } from "../../desktop-channel-mvp/shared/device-operation-failures.mjs";
import { isDeepStrictEqual } from "node:util";
import { governedOpenApiToolCall } from "./openapi-contract.mjs";
import {
  boundedDeviceExecutionResult,
  deviceExecutionAdapterDigest,
  deviceExecutionOperationDigest,
} from "../../desktop-channel-mvp/shared/device-execution-operation-v1.mjs";

const ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const CONTEXT_FIELDS = ["taskId", "taskInputDigest", "actorDigest", "deviceSessionDigest", "leaseFenceDigest"];

// Composition boundary only: the injected canonical dispatcher owns durable
// claim/CAS, current actor/Device/lease checks and terminal evidence. No IPC,
// credential, queue, replay or production capability is created here.
export function createDeviceExecutionToolExecutor({ employee = {}, operations = [], context = null,
  authorizeToolCall = null, validateLiveContext = null, dispatchOperation = null,
  idempotentEffectService = null, operationReceiptProjector = null, receiptContext = null, platformToolIds = [] } = {}) {
  const bindings = employee.toolBindings || employee.tools || [];
  const registry = new Map();
  const names = new Set();
  for (const entry of operations) {
    if (!validId(entry?.name) || !validId(entry?.descriptor?.toolId) ||
      !validId(entry?.descriptor?.operationId) || !validId(entry?.descriptor?.credentialMode) || entry?.operation?.action !== "read" ||
      entry?.operation?.risk !== "read_only" || entry?.operation?.writebackBoundary !== "none" ||
      entry.operation.toolId !== entry.descriptor.toolId || entry.operation.operationId !== entry.descriptor.operationId ||
      !validIds(entry.operation.scope) || !validIds(entry.operation.capabilities) ||
      typeof entry.descriptor.normalizeInput !== "function" || typeof entry.descriptor.normalizeResult !== "function" ||
      (entry.descriptor.inputErrorCodes !== undefined && (!Array.isArray(entry.descriptor.inputErrorCodes) ||
        entry.descriptor.inputErrorCodes.some(code => typeof code !== 'string' || !/^[a-z][a-z0-9_]{0,95}$/.test(code)))))
      throw new TypeError("device_execution_registration_invalid");
    if (names.has(entry.name)) throw new TypeError("device_execution_registration_conflict");
    names.add(entry.name);
    const descriptor = Object.freeze({ ...entry.descriptor,
      inputSchema: freeze(structuredClone(entry.descriptor.inputSchema)),
      resultSchema: freeze(structuredClone(entry.descriptor.resultSchema)),
      ...(entry.descriptor.inputErrorCodes ? {inputErrorCodes:Object.freeze([...entry.descriptor.inputErrorCodes])} : {}) });
    const adapterDigest = deviceExecutionAdapterDigest(descriptor);
    const operation = freeze({ ...structuredClone(entry.operation), toolName: entry.name, contractDigest: adapterDigest,
      sideEffectFree: true, confirmationPolicy: "not_required", operationIdSource: "contract" });
    if ((entry.platformBuiltin === true && platformToolIds.includes(descriptor.toolId)) || bindings.some(binding => (binding.toolId || binding.id) === descriptor.toolId &&
      binding.enabled === true && binding.credentialMode === descriptor.credentialMode))
      registry.set(entry.name, Object.freeze({ name: entry.name, descriptor, operation, adapterDigest }));
  }
  const identity = context && Object.getPrototypeOf(context) === Object.prototype &&
    Object.keys(context).length === CONTEXT_FIELDS.length && CONTEXT_FIELDS.every(key => Object.hasOwn(context, key)) &&
    typeof context.taskId === "string" && ID.test(context.taskId) &&
    CONTEXT_FIELDS.slice(1).every(key => typeof context[key] === "string" && DIGEST.test(context[key]))
    ? Object.freeze({ ...context }) : null;
  const available = Boolean(identity && typeof authorizeToolCall === "function" &&
    typeof validateLiveContext === "function" && typeof dispatchOperation === "function");
  const privateResults = new WeakMap();
  const failure = (error, status = "blocked") => Object.freeze({ ok: false, status, error });

  async function execute(call = {}, { signal } = {}) {
    if (signal?.aborted) return failure("agent_turn_canceled", "canceled");
    const entry = registry.get(call.name);
    if (!entry || !available) return failure("device_execution_context_unavailable");
    if (!validId(call.callId)) return failure("device_execution_call_id_invalid");
    let input;
    try {
      input = structuredClone(call.arguments);
      if (!isDeepStrictEqual(entry.descriptor.normalizeInput(structuredClone(input)), input)) throw new Error();
      // Canonical digest also rejects non-JSON values before any authorization.
      deviceExecutionOperationDigest({ input });
      freeze(input);
    } catch (error) {
      // Only registered, constant codes may leave a normalizer. Never expose
      // arbitrary exception messages or the private input that caused them.
      return failure(entry.descriptor.inputErrorCodes?.includes(error?.message) ? error.message : "tool_arguments_invalid");
    }
    const operation = entry.descriptor.resolveOperation ? freeze({ ...entry.descriptor.resolveOperation(input), toolName: entry.name }) : entry.operation;
    const binding = Object.freeze({ ...identity, toolCallId: call.callId,
      toolId: entry.descriptor.toolId, operationId: entry.descriptor.operationId,
      adapterDigest: entry.adapterDigest, inputDigest: deviceExecutionOperationDigest({ input }) });
    let authorized = false;
    const allowed = async () => {
      if (signal?.aborted || await validateLiveContext(binding, { signal }) !== true) return false;
      const decision = authorized && operation.confirmationPolicy === "explicit_per_call" ? {status:"allowed"} : await authorizeToolCall(governedOpenApiToolCall(operation, input), operation, [operation]);
      if (decision?.status === "allowed") authorized = true;
      return !signal?.aborted && decision?.status === "allowed" &&
        await validateLiveContext(binding, { signal }) === true && !signal?.aborted;
    };
    try {
      if (!await allowed()) return failure(signal?.aborted ? "agent_turn_canceled" : "tool_invocation_blocked", signal?.aborted ? "canceled" : "blocked");
      let response;
      if (operation.risk === "read_only") response = await dispatchOperation({ binding, input }, { signal });
      else {
        if (!idempotentEffectService || !operationReceiptProjector || !receiptContext?.repositoryContext) return failure("operation_receipt_required");
        const request = operationReceiptProjector.project({
          tenantScope: receiptContext.repositoryContext.tenantScope, taskId: identity.taskId, toolCallId: call.callId,
          effectKind: "external_write", adapterId: operation.toolId, actionCode: operation.operationId,
          authorizationDigest: operation.writePolicyDigest, recoveryMode: "none",
          operation: { input, contractDigest: operation.contractDigest }, targetScope: { actorDigest: identity.actorDigest, scope: operation.scope },
        });
        const recorded = await idempotentEffectService.execute({request,repositoryContext:receiptContext.repositoryContext,
          authorizeCurrentOperation: async () => await allowed() ? {status:"allowed",authorizationDigest:operation.writePolicyDigest} : {status:"denied",authorizationDigest:operation.writePolicyDigest,reasonCode:"operation_not_authorized"},
          effect: async () => {
            response = await dispatchOperation({binding,input},{signal});
            const result = boundedDeviceExecutionResult(response.result, entry.descriptor);
            const status = result.status === "unknown" ? "unknown" : result.ok === false ? "definitive_failed" : "succeeded";
            return {status,safeResultCode:status === "succeeded" ? "external_write_succeeded" : status === "unknown" ? "external_effect_unknown" : "external_write_rejected",receiptPayload:null};
          },
        });
        if (recorded.status === "unknown") return failure("external_effect_unknown", "unknown");
        if (!response) return Object.freeze({ok:recorded.status === "succeeded",status:recorded.status === "succeeded" ? "completed" : "failed",toolId:operation.toolId,recordedEffect:true});
      }
      if (signal?.aborted) return Object.freeze({...failure("agent_turn_canceled", "canceled"),...(operation.risk !== "read_only" ? {externalEffectStatus:"succeeded"} : {})});
      if (response?.status !== "completed" || !isDeepStrictEqual(response.binding, binding))
        return failure("device_execution_terminal_unavailable");
      const data = boundedDeviceExecutionResult(response.result, entry.descriptor);
      if (!await allowed()) return failure(signal?.aborted ? "agent_turn_canceled" : "device_execution_authority_changed", signal?.aborted ? "canceled" : "blocked");
      const safe = Object.freeze({ ok: data.ok !== false, status: data.ok === false ? data.status : "completed", toolId: binding.toolId, operationId: binding.operationId,
        ...(data.ok === false ? {error:data.code} : {}) });
      privateResults.set(safe, freeze({ ...safe, data }));
      return safe;
    } catch (error) {
      if (operation.risk !== "read_only") return failure("external_effect_unknown", "unknown");
      if (signal?.aborted) return failure("agent_turn_canceled", "canceled");
      if (["device_execution_timed_out", "device_execution_transport_closed"].includes(error?.message))
        return failure("device_execution_result_unconfirmed", "unknown");
      if (["device_execution_authority_changed", "device_execution_dispatch_authority_unavailable"].includes(error?.message))
        return failure("device_execution_authority_changed", "blocked");
      return failure(isDeviceExecutionFailureCode(error?.code) ? error.code : "device_execution_failed", "failed");
    }
  }
  return Object.freeze({ execute,
    handledToolIds: () => [...new Set([...registry.values()].map(entry => entry.descriptor.toolId))],
    safeToolCatalog: () => available ? [...registry.values()].map(entry => Object.freeze({
      name: entry.name, toolId: entry.descriptor.toolId, displayName: entry.name,
    })) : [],
    toolDefinitions: () => available ? [...registry.values()].map(entry => ({ type: "function", name: entry.name,
      description: entry.operation.summary || entry.name, parameters: entry.descriptor.inputSchema, strict: true })) : [],
    agentResultFor: result => privateResults.get(result) || result,
  });
}

function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function validId(value) { return typeof value === "string" && ID.test(value); }
function validIds(value) {
  return Array.isArray(value) && value.length > 0 && value.every(validId) && new Set(value).size === value.length;
}
