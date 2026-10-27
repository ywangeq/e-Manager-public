import { createDeviceExecutionBudget } from "../shared/device-operation-timing.mjs";
import { isDeviceExecutionFailureCode } from "../shared/device-operation-failures.mjs";
import { safeDeviceReadDiagnostic } from "../shared/device-read-diagnostics.mjs";
import crypto from "node:crypto";
import { createDeviceExecutionOperationExecutor } from "./device-execution-operation-executor.mjs";
import { deviceExecutionAdapterDigest } from "../shared/device-execution-operation-v1.mjs";

const BASE = "/api/channels/desktop/device-execution";
const ATTEMPT = /^device_read_[a-f0-9]{64}$/;

// Main-only fixed-operation transport. No renderer IPC, credential delivery,
// durable queue, result cache, failed-claim retry, or implicit CLI association.
export function createDeviceExecutionClient({ request, adapters, actorContext, isExpectedActor,
  onCompleted = null, onFailed = null, onDiagnostic = () => {},
  monotonicNow = () => performance.now(), setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout } = {}) {
  if (typeof request !== "function" || !Array.isArray(adapters) || !adapters.length ||
    typeof actorContext !== "function" || typeof isExpectedActor !== "function") throw new TypeError("device_execution_client_dependencies_required");
  const actor = Object.freeze({ ...actorContext() });
  const deviceSessionId = `dwr_${crypto.randomBytes(16).toString("hex")}`;
  const capabilities = adapters.map(deviceExecutionAdapterDigest);
  let stopped = false, registered = false, timer, pending = null, failures = 0;
  const controller = new AbortController();
  const report = value => { const safe = safeDeviceReadDiagnostic(value); if (!safe) return; try { onDiagnostic({stage:safe.stage,code:safe.code}); } catch { /* Diagnostics never affect execution. */ } };
  const current = () => !stopped && Boolean(actor.key) && isExpectedActor(actor.key, actor.version);
  const headers = (extra = {}) => ({ ...extra, "x-digital-workforce-execution-device": deviceSessionId });
  async function call(suffix, body, signal = controller.signal, method = "POST", timeoutMs = 5000) {
    if (!current()) throw transportFailure("device_transport_actor_changed");
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    let response;
    try {
      response = await request(BASE + suffix, { method, headers: headers({ Accept: "application/json", "Content-Type": "application/json" }),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: requestSignal });
    } catch {
      throw transportFailure(requestSignal.aborted ? requestSignal.reason?.name === "TimeoutError"
        ? "device_transport_timeout" : "device_transport_canceled" : "device_transport_network");
    }
    if (!current()) throw transportFailure("device_transport_actor_changed");
    if (!response.ok) throw transportFailure([401,403].includes(response.status) ? "device_transport_http_auth"
      : response.status === 429 ? "device_transport_http_rate_limited"
      : response.status >= 500 ? "device_transport_http_server" : "device_transport_http_other");
    const data = await boundedJson(response);
    if (!current()) throw transportFailure("device_transport_actor_changed");
    if (data?.ok !== true) throw transportFailure("device_transport_response_invalid");
    return data;
  }
  let activeClaim = null, activeBudget = null;
  async function callClaim(suffix, body, signal = controller.signal) {
    const remaining = Math.floor(activeBudget?.remaining());
    if (!Number.isFinite(remaining) || remaining <= 0) throw transportFailure("device_execution_claim_expired");
    // Live operation checks and confirmation need a response budget, not the
    // short polling budget. This neither renews the claim nor repeats an effect.
    return call(`/attempts/${activeClaim.attemptId}/${suffix}`, body, signal, "POST", Math.min(30_000, remaining));
  }
  const executor = createDeviceExecutionOperationExecutor({ adapters, validateLiveClaim: async (claim, { signal }) => {
    if (!activeClaim || activeClaim.claim.operationDigest !== claim.operationDigest || !current()) return false;
    try {
      const allowed = (await callClaim("validate", { operationDigest: claim.operationDigest }, signal)).allowed === true;
      report({ stage: "authority", code: allowed ? "allowed" : "blocked" }); return allowed;
    } catch (error) { report({ stage: "authority", code: error.code || "transport_failed" }); throw error; }
  } });
  async function tick() {
    if (!current() || pending) return;
    pending = (async () => {
      let stage = "registration";
      try {
        // Presence renewal declares fixed local capabilities, not OAuth expiry.
        await call("/session", { capabilities, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }); registered = true;
        stage = "claim";
        const requestStartedAt = monotonicNow();
        const response = await call("/claim", undefined, controller.signal, "GET");
        const next = response.dispatch;
        if (!next) { failures = 0; return; }
        if (!ATTEMPT.test(next.attemptId || "") || !next.claim || Object.keys(next).sort().join(",") !== "attemptId,claim")
          throw transportFailure("device_execution_claim_invalid");
        activeClaim = next;
        activeBudget = createDeviceExecutionBudget(response.timing, requestStartedAt, monotonicNow);
        if (!activeBudget) throw transportFailure("device_execution_timing_unavailable");
        stage = "execution";
        report({ stage: "execution_started" });
        const safe = await executor.execute(next.claim, { signal: controller.signal, onDiagnostic: report, budget:activeBudget });
        report({ stage: "execution_finished", code: safe.code || safe.status });
        if (!current()) return;
        const body = { operationDigest: next.claim.operationDigest,
          status: safe.status === "completed" ? "completed" : safe.status === "canceled" ? "canceled" : "failed" };
        if (body.status === "completed") body.result = executor.takePrivateResult(safe);
        else if (isDeviceExecutionFailureCode(safe.code)) body.failureCode = safe.code;
        // Once only. A lost response is unknown on Center, never queued/replayed.
        stage = "result_submission";
        report({ stage: "result_started" });
        const acknowledgement = await callClaim("result", body);
        report({ stage: "result_finished", code: acknowledgement.status });
        if (current() && body.status === "completed" && acknowledgement.status === "completed") {
          // The presentation observer cannot alter execution or its private result.
          try { if (body.result?.ok === false) onFailed?.(structuredClone(next.claim), isDeviceExecutionFailureCode(body.result.code) ? body.result.code : "device_execution_failed");
            else onCompleted?.(structuredClone({ claim: next.claim, result: body.result })); } catch { /* Presentation only. */ }
        } else if (current()) {
          try { onFailed?.(structuredClone(next.claim), safe.code || "device_execution_failed"); } catch { /* Presentation only. */ }
        }
        failures = 0;
      } catch (error) {
        report({ stage, code: error.code || "transport_failed" });
        failures++; // Only the canonical authority may settle loss/contact.
        if (current() && activeClaim) { try { onFailed?.(structuredClone(activeClaim.claim), isDeviceExecutionFailureCode(error.code) ? error.code : "device_execution_failed"); } catch { /* Presentation only. */ } }
      }
      finally { activeClaim = null; activeBudget = null; }
    })();
    await pending; pending = null;
    // Reconnect presence/polling promptly without replaying a consumed claim.
    // A minute-long backoff can exhaust the operation's existing live window.
    if (current()) { timer = setTimeoutFn(tick, Math.min(10_000, 3000 * 2 ** Math.min(failures, 2))); timer?.unref?.(); }
  }
  return Object.freeze({ start: tick, headers,
    async stop() {
      if (stopped) return;
      clearTimeoutFn(timer); stopped = true; controller.abort();
      await pending;
      if (registered && isExpectedActor(actor.key, actor.version)) {
        try { await request(BASE + "/session", { method: "DELETE", headers: headers(), signal: AbortSignal.timeout(1000) }); } catch { /* Presence expires. */ }
      }
    },
  });
}

async function boundedJson(response) {
  const reader = response.body?.getReader?.();
  if (!reader) throw transportFailure("device_transport_response_invalid");
  const chunks = []; let count = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      count += value.byteLength;
      if (count > 1100 * 1024) { await reader.cancel(); throw new Error(); }
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { throw transportFailure("device_transport_response_invalid"); }
  finally { reader.releaseLock(); }
}

function transportFailure(code) { return Object.assign(new Error(code), {code}); }
