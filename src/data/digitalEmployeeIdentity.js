// No upstream employee identities or aliases are included in this distribution.
export const ALGORITHM_EMPLOYEE_ID = "";
export const ALGORITHM_EMPLOYEE_VERSION = "";
export const LEGACY_ALGORITHM_EMPLOYEE_ID = "";
export const DIGITAL_EMPLOYEE_IDENTITY_COMPATIBILITY = Object.freeze({
  contractVersion: "digital-employee-identity-compatibility.v1",
  owner: "e-manager-local",
  scope: "no preinstalled identities",
  legacyReadIds: Object.freeze([]),
});
const CANONICAL_BY_READ_ID = new Map();
const READ_IDS_BY_CANONICAL = new Map();

export function resolveDigitalEmployeeReadIdentity(value = "") {
  const requestedEmployeeId = normalizeEmployeeId(value);
  if (!requestedEmployeeId) return null;
  const canonicalEmployeeId = CANONICAL_BY_READ_ID.get(requestedEmployeeId) || requestedEmployeeId;
  return Object.freeze({
    canonicalEmployeeId,
    isLegacyReadAlias: requestedEmployeeId !== canonicalEmployeeId,
    readEmployeeIds: READ_IDS_BY_CANONICAL.get(canonicalEmployeeId) || Object.freeze([canonicalEmployeeId]),
    requestedEmployeeId,
  });
}

export function canonicalDigitalEmployeeId(value = "") {
  return resolveDigitalEmployeeReadIdentity(value)?.canonicalEmployeeId || "";
}

export function digitalEmployeeReadIds(value = "") {
  return resolveDigitalEmployeeReadIdentity(value)?.readEmployeeIds || Object.freeze([]);
}

export function isSameDigitalEmployeeIdentity(left = "", right = "") {
  const leftId = canonicalDigitalEmployeeId(left);
  return Boolean(leftId) && leftId === canonicalDigitalEmployeeId(right);
}

export function resolveDigitalEmployeeByReadId(employees = [], value = "") {
  const canonicalEmployeeId = canonicalDigitalEmployeeId(value);
  if (!canonicalEmployeeId) return null;
  return (Array.isArray(employees) ? employees : []).find((employee) => employee?.id === canonicalEmployeeId) || null;
}

function normalizeEmployeeId(value = "") {
  const normalized = String(value || "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{1,79}$/.test(normalized) ? normalized : "";
}
