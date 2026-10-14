// Electron async encryption uses the existing OS key and sync-compatible ciphertext.
// Native/keychain failures preserve stored ciphertext for a later retry.
export function createAsyncSafeStorageEncryption(safeStorage, { timeoutMs = 30_000 } = {}) {
  const unavailable = () => Object.assign(new Error("encryption_unavailable"), {code:"encryption_unavailable"});
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw unavailable();
  async function bounded(operation) {
    let timer;
    try {
      // The native operation cannot be canceled. Observe its eventual settlement,
      // but never return a late result to a store after the deadline has failed.
      return await Promise.race([operation, new Promise((_, reject) => {
        timer = setTimeout(() => reject(unavailable()), timeoutMs);
      })]);
    } finally {clearTimeout(timer);}
  }
  return Object.freeze({
    async isAvailable() {
      try {return safeStorage.getSelectedStorageBackend?.() !== "basic_text" && await bounded(safeStorage.isAsyncEncryptionAvailable());}
      catch {throw unavailable();}
    },
    async encrypt(value) {
      try {return (await bounded(safeStorage.encryptStringAsync(String(value || "")))).toString("base64");}
      catch {throw unavailable();}
    },
    async decrypt(value) {
      try {return (await bounded(safeStorage.decryptStringAsync(Buffer.from(String(value || ""), "base64")))).result;}
      catch {throw unavailable();}
    },
  });
}
