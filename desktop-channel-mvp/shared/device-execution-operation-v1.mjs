import crypto from "node:crypto";

export const DEVICE_EXECUTION_OPERATION_VERSION = "device-execution-operation.v1";
export const DEVICE_EXECUTION_RESULT_VERSION = "device-execution-result.v1";
export const DEVICE_EXECUTION_MAX_BYTES = 1024 * 1024;
const id = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
const digest = /^[a-f0-9]{64}$/;
const fields = ["contractVersion", "taskId", "toolCallId", "toolId", "operationId", "adapterDigest", "operationDigest",
  "taskInputDigest", "actorDigest", "deviceSessionDigest", "expiresAt", "input"];

export function deviceExecutionAdapterDigest(descriptor) {
  return hash({ contractVersion: DEVICE_EXECUTION_OPERATION_VERSION, risk: descriptor.risk || "read", maxBytes: DEVICE_EXECUTION_MAX_BYTES,
    ...(descriptor.credentialMode ? { credentialMode: descriptor.credentialMode } : {}),
    ...(descriptor.inputErrorCodes ? { inputErrorCodes: descriptor.inputErrorCodes } : {}),
    toolId: descriptor.toolId, operationId: descriptor.operationId, adapterVersion: descriptor.adapterVersion,
    inputSchema: descriptor.inputSchema, resultSchema: descriptor.resultSchema });
}

export function deviceExecutionOperationDigest(claim) {
  const { operationDigest: _ignored, ...binding } = claim;
  return hash(binding);
}

// Validation is transport-neutral. Authentication and canonical task/lease
// authority belong to the caller, never to identifiers supplied in this claim.
export function deviceExecutionClaimBindingFailureCode(value, descriptor) {
  if (!plain(value) || Object.keys(value).length !== fields.length || fields.some(key => !Object.hasOwn(value, key)) ||
    value.contractVersion !== DEVICE_EXECUTION_OPERATION_VERSION ||
    ![value.taskId, value.toolCallId, value.toolId, value.operationId].every(value => typeof value === "string" && id.test(value)) ||
    ![value.adapterDigest, value.operationDigest, value.taskInputDigest, value.actorDigest, value.deviceSessionDigest]
      .every(value => typeof value === "string" && digest.test(value)) ||
    typeof value.expiresAt !== "string" || !Number.isFinite(Date.parse(value.expiresAt))) return "device_execution_claim_shape_invalid";
  if (value.toolId !== descriptor.toolId || value.operationId !== descriptor.operationId ||
    value.adapterDigest !== deviceExecutionAdapterDigest(descriptor)) return "device_execution_operation_mismatch";
  try {
    const normalized = descriptor.normalizeInput(value.input);
    if (stable(normalized) !== stable(value.input)) return "device_execution_input_mismatch";
    if (value.operationDigest !== deviceExecutionOperationDigest(value)) return "device_execution_digest_invalid";
  } catch { return "device_execution_input_invalid"; }
  return "";
}

// Center-only wall-clock lifetime check. Desktop validates the binding above,
// then uses a server-issued budget and live Center authority, never its date.
export function deviceExecutionClaimFailureCode(value, descriptor, now = Date.now()) {
  const code = deviceExecutionClaimBindingFailureCode(value, descriptor);
  if (code) return code;
  if (!Number.isFinite(now)) return "device_execution_claim_shape_invalid";
  if (Date.parse(value.expiresAt) <= now) return "device_execution_claim_expired";
  if (Date.parse(value.expiresAt) - now > 120_000) return "device_execution_claim_window_invalid";
  return "";
}

export function normalizeDeviceExecutionClaim(value, descriptor, now = Date.now()) {
  if (deviceExecutionClaimFailureCode(value, descriptor, now)) return null;
  try { return Object.freeze({ ...value, input: Object.freeze(descriptor.normalizeInput(value.input)) }); }
  catch { return null; }
}

export function boundedDeviceExecutionResult(value, descriptor) {
  const result = descriptor.normalizeResult(value);
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > DEVICE_EXECUTION_MAX_BYTES) throw new Error("device_execution_result_too_large");
  return structuredClone(result);
}

function hash(value) { return crypto.createHash("sha256").update(stable(value)).digest("hex"); }
function stable(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (!plain(value)) throw new Error("device_execution_invalid_json");
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
}
function plain(value) { return Boolean(value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype); }
