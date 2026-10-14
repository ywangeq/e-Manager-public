import crypto from "node:crypto";

import path from "node:path";

function transaction(database, run) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
}

function requireExactObject(value, fields, code) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).some((field) => !fields.has(field)) ||
    [...fields].some((field) => !Object.hasOwn(value, field))) {
    throw controlError(code);
  }
}

function requiredDatabasePath(value) {
  const result = String(value || "").trim();
  if (result === ":memory:") return result;
  if (!result || !path.isAbsolute(result)) throw new TypeError("schedule control databasePath must be absolute or :memory:");
  return path.normalize(result);
}

function token(value, field, maxLength = 160) {
  const result = String(value || "").trim();
  if (!result || result.length > maxLength || !/^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/.test(result)) {
    throw controlError("schedule_control_reference_invalid", field);
  }
  return result;
}

function safeLine(value, field, maxLength) {
  const result = String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!result || result.length > maxLength || /(?:bearer\s+|sk-[a-z0-9_-]{8,}|api[_ -]?key|credential|password|secret)/i.test(result)) {
    throw controlError("schedule_control_safe_text_invalid", field);
  }
  return result;
}

function digest(value, field) {
  const result = String(value || "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(result)) throw controlError("schedule_control_digest_invalid", field);
  return result;
}

function canonicalTimestamp(value, field) {
  const input = value instanceof Date ? value.toISOString() : String(value || "").trim();
  const parsed = new Date(input);
  if (!input || !Number.isFinite(parsed.getTime()) || parsed.toISOString() !== input) {
    throw controlError("schedule_control_timestamp_invalid", field);
  }
  return input;
}

function liveTaskLeaseExpiry(value, now) {
  const expiresAt = canonicalTimestamp(value, "taskLeaseExpiresAt");
  if (expiresAt <= now) throw controlError("schedule_control_task_lease_expired");
  return expiresAt;
}

function cappedLeaseExpiry(now, durationMs, taskLeaseExpiresAt) {
  return new Date(Math.min(Date.parse(now) + durationMs, Date.parse(taskLeaseExpiresAt))).toISOString();
}

function positiveInteger(value, field) {
  return boundedInteger(value, 1, Number.MAX_SAFE_INTEGER, field);
}

function nonNegativeInteger(value, field) {
  return boundedInteger(value, 0, Number.MAX_SAFE_INTEGER, field);
}

function boundedInteger(value, minimum, maximum, field) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < minimum || result > maximum) {
    throw controlError("schedule_control_number_invalid", field);
  }
  return result;
}

function enumValue(value, allowed, code) {
  if (!allowed.has(value)) throw controlError(code);
  return value;
}

function digestCanonical(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

function controlError(code, detail = "") {
  const error = new Error(detail ? `${code}: ${detail}` : code);
  error.code = code;
  return error;
}

export { transaction, requireExactObject, requiredDatabasePath, token, safeLine, digest, canonicalTimestamp, liveTaskLeaseExpiry, cappedLeaseExpiry, positiveInteger, nonNegativeInteger, boundedInteger, enumValue, digestCanonical, deepFreeze, controlError };
