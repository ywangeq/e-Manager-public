import { isDeviceExecutionFailureCode } from "../shared/device-operation-failures.mjs";
import { deviceExecutionClaimBindingFailureCode, boundedDeviceExecutionResult, DEVICE_EXECUTION_RESULT_VERSION } from "../shared/device-execution-operation-v1.mjs";

// Device-side registered-operation boundary only. No renderer IPC, queue,
// persistence or implicit task authorization. Missing live authority fails closed.
export function createDeviceExecutionOperationExecutor({ adapters = [], validateLiveClaim } = {}) {
  if (typeof validateLiveClaim !== "function") throw new TypeError("device_execution_live_authority_required");
  const registry = new Map();
  for (const adapter of adapters) {
    const key = `${adapter.toolId}:${adapter.operationId}`;
    if (registry.has(key)) throw new TypeError("device_execution_operation_conflict");
    registry.set(key, adapter);
  }
  const privateResults = new WeakMap();
  const inFlight = new Set();
  const safe = (status, code) => Object.freeze({ contractVersion: DEVICE_EXECUTION_RESULT_VERSION, status, code });
  async function execute(value, { signal, onDiagnostic = () => {}, budget } = {}) {
    const report = value => { try { onDiagnostic(value); } catch { /* Diagnostics never change execution. */ } };
    const adapter = registry.get(`${value?.toolId}:${value?.operationId}`);
    if (!adapter) return safe("blocked", "device_execution_operation_unavailable");
    const bindingCode = deviceExecutionClaimBindingFailureCode(value, adapter);
    if (bindingCode) return safe("blocked", bindingCode);
    if (typeof budget?.remaining !== "function") return safe("blocked", "device_execution_timing_unavailable");
    if (budget.remaining() <= 0) return safe("blocked", "device_execution_claim_expired");
    const claim = Object.freeze(structuredClone(value));
    const key = `${claim.taskId}:${claim.toolCallId}`;
    if (signal?.aborted) return safe("canceled", "device_execution_canceled");
    if (inFlight.has(key)) return safe("blocked", "device_execution_claim_in_flight");
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), Math.max(1, budget.remaining()));
    timer.unref?.();
    signal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    const abortedResult = () => deadline.signal.aborted ? safe("blocked", "device_execution_claim_expired") : safe("canceled", "device_execution_canceled");
    inFlight.add(key);
    try {
      if (await validateLiveClaim(claim, { signal }) !== true) return safe("blocked", "device_execution_authority_unavailable");
      if (signal?.aborted) return abortedResult();
      if (budget.remaining() <= 0) return safe("blocked", "device_execution_claim_expired");
      const beforeExecutionCode = deviceExecutionClaimBindingFailureCode(claim, adapter);
      if (beforeExecutionCode) return safe("blocked", beforeExecutionCode);
      const rawResult = await adapter.execute(claim.input, { signal, onDiagnostic, claim });
      let result;
      try { result = boundedDeviceExecutionResult(rawResult, adapter); }
      catch (error) {
        const code = error?.message === "device_execution_result_too_large" ? error.message : "device_execution_result_invalid";
        report({stage:"execution_failed",code});
        return safe("failed",code);
      }
      report({stage:"adapter_result",code:result.code || "completed"});
      if (signal?.aborted) return abortedResult();
      if (budget.remaining() <= 0) return safe("blocked", "device_execution_claim_expired");
      if (await validateLiveClaim(claim, { signal }) !== true)
        return safe("blocked", "device_execution_authority_changed");
      if (signal?.aborted) return abortedResult();
      if (budget.remaining() <= 0) return safe("blocked", "device_execution_claim_expired");
      const resultBindingCode = deviceExecutionClaimBindingFailureCode(claim, adapter);
      if (resultBindingCode) return safe("blocked", resultBindingCode);
      const projection = safe("completed", "");
      privateResults.set(projection, result);
      return projection;
    } catch (error) {
      const code = isDeviceExecutionFailureCode(error?.code || error?.message) ? error.code || error.message : "device_execution_failed";
      report({ stage: "execution_failed", code });
      return signal?.aborted ? abortedResult() : safe("failed", code);
    } finally { clearTimeout(timer); inFlight.delete(key); }
  }
  return Object.freeze({ execute,
    takePrivateResult(result) { const value = privateResults.get(result) || null; privateResults.delete(result); return value; },
  });
}
