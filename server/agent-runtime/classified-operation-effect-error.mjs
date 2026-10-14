const OUTCOME_STATUSES = new Set(["definitive_failed", "unknown"]);
const SAFE_CODE = /^[a-z][a-z0-9_]{1,159}$/;

class ClassifiedOperationEffectError extends Error {
  constructor({ status, safeResultCode, receiptPayload = null } = {}) {
    if (!OUTCOME_STATUSES.has(status) || !SAFE_CODE.test(String(safeResultCode || ""))) {
      throw new TypeError("classified operation effect error requires a safe terminal outcome");
    }
    super(safeResultCode);
    this.name = "ClassifiedOperationEffectError";
    this.code = safeResultCode;
    this.outcomeStatus = status;
    Object.defineProperty(this, "receiptPayload", { value: normalizePrivateDiagnosticPayload(receiptPayload), enumerable: true });
  }
}

function classifiedOperationEffectOutcome(error) {
  if (!(error instanceof ClassifiedOperationEffectError)) return null;
  return Object.freeze({
    status: error.outcomeStatus,
    safeResultCode: error.code,
    receiptPayload: normalizePrivateDiagnosticPayload(error.receiptPayload),
  });
}

export {
  ClassifiedOperationEffectError,
  classifiedOperationEffectOutcome,
};

function normalizePrivateDiagnosticPayload(value) {
  if (value === null) return null;
  const envelope = value?.diagnosticEnvelope;
  if (!value || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).length !== 1 ||
      !envelope || Object.getPrototypeOf(envelope) !== Object.prototype || Object.keys(envelope).length !== 2 ||
      envelope.contractVersion !== "private-upstream-diagnostic.v1" ||
      typeof envelope.ciphertext !== "string" || envelope.ciphertext.length > 20_000 ||
      !/^[A-Za-z0-9+/]+={0,2}\.[A-Za-z0-9+/]+={0,2}\.[A-Za-z0-9+/]+={0,2}$/.test(envelope.ciphertext)) {
    throw new TypeError("classified diagnostic requires an exact encrypted envelope");
  }
  return Object.freeze({ diagnosticEnvelope: Object.freeze({ ...envelope }) });
}
