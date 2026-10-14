import { createReceiptCipher } from "./sqlite-runtime-task-repository.mjs";

const CONTRACT_VERSION = "private-upstream-diagnostic.v1";
const FIELDS = new Map([["errorCode", 80], ["errorMessage", 2048], ["errorDescription", 2048], ["traceId", 240], ["thirdTraceId", 80]]);

// Restricted transport diagnostics reuse the receipt cipher. Never project the
// decrypted payload into public task evidence, Provider input or ordinary logs.
export function createPrivateUpstreamDiagnosticCipher(encryptionKey) {
  const cipher = createReceiptCipher(encryptionKey);
  return Object.freeze({
    seal(value = {}) {
      const payload = { contractVersion: CONTRACT_VERSION, truncatedFields: [] };
      for (const [field, maximum] of FIELDS) {
        const text = typeof value[field] === "string" ? value[field] : typeof value[field] === "number" ? String(value[field]) : "";
        if (text.length > maximum) payload.truncatedFields.push(field);
        payload[field] = text.slice(0, maximum);
      }
      return Object.freeze({ diagnosticEnvelope: Object.freeze({ contractVersion: CONTRACT_VERSION, ciphertext: cipher.encrypt(payload, CONTRACT_VERSION) }) });
    },
    open(value) {
      if (value?.diagnosticEnvelope?.contractVersion !== CONTRACT_VERSION) throw new TypeError("private upstream diagnostic contract invalid");
      return cipher.decrypt(value.diagnosticEnvelope.ciphertext, CONTRACT_VERSION);
    },
  });
}
