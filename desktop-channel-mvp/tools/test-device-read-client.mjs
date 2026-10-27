import { DEVICE_EXECUTION_TIMING_VERSION } from "../shared/device-operation-timing.mjs";
import assert from "node:assert/strict";
import { createDeviceExecutionClient } from "../electron/device-execution-client.mjs";
import { CALENDAR_CACHE_CONTRACT as cacheContract } from "../shared/calendar-cache-contract.mjs";
const descriptor={...cacheContract,adapterVersion:"fixture.v1",credentialMode:"device_local_current_user",risk:"read"};
import { DEVICE_EXECUTION_OPERATION_VERSION, deviceExecutionAdapterDigest, deviceExecutionOperationDigest } from "../shared/device-execution-operation-v1.mjs";
import { createDeviceExecutionTransport } from "../../server/agent-runtime/device-execution-transport.mjs";
import { createDeviceExecutionSessionRegistry } from "../../server/agent-runtime/device-execution-session-registry.mjs";
const session = { tenantScope: "synthetic-tenant", actorDigest: "a".repeat(64) };
const sessions = createDeviceExecutionSessionRegistry({ resolveActor: value => value, adapterDigests: [deviceExecutionAdapterDigest(descriptor)] });
let actor = { key: "synthetic-actor", version: 1 }, claimed = false, completed = 0, reads = 0, validateAllowed = true, networkLoss = false, duringRead = () => {};
let postedResult, projected=0, failures=0;
let resultDelay = 0;
let validationDelay = 0;
let claimLifetime = 60_000;
const attemptId = `device_read_${"b".repeat(64)}`;
const input = { start: "2026-10-09T00:00:00Z", end: "2026-10-10T00:00:00Z" };
const facts = { events: [{ eventRef: "synthetic-event", title: "private_meeting_sentinel", start: input.start, end: input.end }] };
const dispatch = {
  async claimNext(identity) {
    if (claimed) return null;
    claimed = true;
    const body = { contractVersion: DEVICE_EXECUTION_OPERATION_VERSION, taskId: "synthetic-task", toolCallId: "synthetic-call",
      toolId: descriptor.toolId, operationId: descriptor.operationId, adapterDigest: deviceExecutionAdapterDigest(descriptor),
      taskInputDigest: "c".repeat(64), actorDigest: identity.actorDigest, deviceSessionDigest: identity.deviceSessionDigest,
      expiresAt: new Date(Date.now() + claimLifetime).toISOString(), input };
    return { attemptId, claim: { ...body, operationDigest: deviceExecutionOperationDigest(body) }, timing:{contractVersion:DEVICE_EXECUTION_TIMING_VERSION,remainingMs:claimLifetime} };
  },
  async validateClaim() { return validateAllowed; },
  async complete(identity, body) { completed++; postedResult = body; return { ok: true, status: body.status }; },
};
const transport = createDeviceExecutionTransport({ sessions, dispatch, isManagedHttpsRequest: ({ requestContext }) => requestContext.https === true });
const calls = [];
const request = async (url, options) => {
  calls.push({ url, method: options.method });
  const requestContext = { session, https: true, req: { headers: options.headers } };
  const body = options.body === undefined ? undefined : JSON.parse(options.body);
  let response;
  if (url.endsWith("/session")) response = options.method === "DELETE" ? transport.revoke({ requestContext }) : transport.register({ body, requestContext });
  else if (url.endsWith("/claim")) response = await transport.claim({ requestContext });
  else if (url.endsWith("/validate")) {
    const delay = validationDelay; validationDelay = 0;
    if (delay) await waitForRequest(delay, options.signal);
    response = await transport.validate({ attemptId, body, requestContext });
  }
  else if (url.endsWith("/result")) {
    if (networkLoss) throw Error("private_transport_failure");
    if (resultDelay) await waitForRequest(resultDelay, options.signal);
    response = await transport.complete({ attemptId, body, requestContext });
  } else throw Error("unexpected endpoint");
  return new Response(JSON.stringify(response), { headers: { "Content-Type": "application/json" } });
};
let scheduled;
const makeClient = () => createDeviceExecutionClient({ request, adapters: [{ ...descriptor, async execute() { reads++; duringRead(); return structuredClone(facts); } }],
  onCompleted: value => {projected++;assert.deepEqual(value.result,facts);value.result.events[0].title="changed observer copy";}, onFailed:()=>{failures++;},
  actorContext: () => actor, isExpectedActor: (key, version) => key === actor.key && version === actor.version,
  setTimeoutFn: callback => { scheduled = callback; return {}; }, clearTimeoutFn: () => { scheduled = null; } });
let client = makeClient();
await client.start();
assert.equal(projected,1);assert.equal(reads, 1); assert.equal(completed, 1); assert.deepEqual(postedResult.result, facts);
assert.ok(calls.every(call => !call.url.includes("private_meeting_sentinel")));
assert.ok(calls.filter(call => call.url.endsWith("/validate")).length === 2);
await scheduled(); assert.equal(reads, 1, "polling does not replay a consumed claim"); await client.stop();
assert.equal(calls.at(-1).method, "DELETE");
claimed = false; resultDelay = 5200; client = makeClient();
const beforeSlowResult = completed, beforeSlowRead = reads;
await client.start();
assert.equal(completed, beforeSlowResult + 1, "a result taking more than the polling timeout still reaches Center within the live claim");
assert.equal(reads, beforeSlowRead + 1, "waiting for confirmation never re-executes the local operation");
await client.stop(); resultDelay = 0;
claimed = false; validationDelay = 5200; client = makeClient();
const beforeSlowValidation = reads;
await client.start();
assert.equal(reads, beforeSlowValidation + 1, "a slow current-authority check can complete within the original claim");
assert.equal(postedResult.status, "completed");
await client.stop();
const completedReads = reads, completedProjections = projected;
claimed = false; claimLifetime = 1000; resultDelay = 1200; client = makeClient();
const beforeExpiry = completed;
await client.start();
assert.equal(completed, beforeExpiry, "result confirmation cannot extend the original claim deadline");
assert.equal(reads, completedReads + 1, "expired confirmation never repeats the completed local effect");
await client.stop(); claimLifetime = 60_000; resultDelay = 0;
const readsAfterExpiry = reads;
claimed = false; validateAllowed = false; client = makeClient(); await client.start();
assert.equal(reads, readsAfterExpiry, "revoked live claim never starts local read"); assert.equal(postedResult.status, "failed"); await client.stop();
claimed = false; validateAllowed = true; networkLoss = true; client = makeClient(); await client.start();
assert.ok(failures >= 2);assert.equal(projected,completedProjections,"failed/unknown delivery cannot publish meetings");
const afterLoss = reads; await scheduled(); assert.equal(reads, afterLoss, "failed result transport never queues/replays the read"); await client.stop(); networkLoss = false;
claimed = false; duringRead = () => { actor = { key: "synthetic-other", version: 2 }; };
client = makeClient(); const beforeSwap = completed; await client.start();
assert.equal(completed, beforeSwap, "actor switch drops old body before result transport"); await client.stop();
const badContext = { session, https: false, req: { headers: client.headers() } };
assert.equal(transport.register({ body: { capabilities: [deviceExecutionAdapterDigest(descriptor)] }, requestContext: badContext }).ok, false);
assert.equal(transport.register({ body: { capabilities: [deviceExecutionAdapterDigest(descriptor)], actorDigest: session.actorDigest }, requestContext: { ...badContext, https: true } }).ok, false);
assert.equal((await transport.complete({ attemptId, body: { status: "failed", operationDigest: "c".repeat(64), result: facts }, requestContext: { ...badContext, https: true } })).ok, false);

// A short network outage must not put an idle client to sleep for a minute.
// Retry transport discovery only; a consumed operation/result is never replayed.
actor = { key: "synthetic-reconnected", version: 3 };
claimed = false; duringRead = () => {};
let disconnected = 4, retry;
const delays = [], diagnostics = [];
const recovering = createDeviceExecutionClient({
  request: async (...args) => { if (disconnected-- > 0) throw Error("private_network_detail"); return request(...args); },
  adapters: [{ ...descriptor, async execute() { reads++; return structuredClone(facts); } }],
  actorContext: () => actor, isExpectedActor: (key, version) => key === actor.key && version === actor.version,
  onDiagnostic: event => diagnostics.push(event),
  setTimeoutFn: (callback, delay) => { retry = callback; delays.push(delay); return {}; }, clearTimeoutFn: () => {},
});
const readsBeforeRecovery = reads;
await recovering.start();
for (let n = 0; n < 4; n++) await retry();
assert.equal(reads, readsBeforeRecovery + 1);
assert(delays.every(delay => delay <= 10_000), "reconnection stays within ten seconds between attempts");
assert.equal(diagnostics.filter(event => event.stage === "registration" && event.code === "device_transport_network").length, 4, "pre-claim outages remain observable");
await retry(); assert.equal(reads, readsBeforeRecovery + 1);
await recovering.stop();
assert.equal(JSON.stringify(diagnostics).includes("private_network_detail"), false);
console.log("Main Device client fixed transport, live checks, private delivery, actor change and no replay checks passed");

function waitForRequest(delay, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, delay);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
