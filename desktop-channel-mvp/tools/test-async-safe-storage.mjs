import assert from "node:assert/strict";
import { createAsyncSafeStorageEncryption } from "../electron/async-safe-storage.mjs";
let release, unavailable = false;
const native = {
  isEncryptionAvailable() {throw Error("sync forbidden");},
  encryptString() {throw Error("sync forbidden");}, decryptString() {throw Error("sync forbidden");},
  isAsyncEncryptionAvailable: async () => !unavailable,
  encryptStringAsync: async value => Buffer.from(value),
  decryptStringAsync: async value => {await new Promise(resolve => {release=resolve;});if(unavailable)throw Error("native private error");return {result:value.toString(),shouldReEncrypt:true};},
};
const encryption = createAsyncSafeStorageEncryption(native);
assert.equal(await encryption.isAvailable(),true);
const cipher = await encryption.encrypt("synthetic legacy payload");
const pending = encryption.decrypt(cipher);
let responsive=false;await new Promise(resolve => setImmediate(() => {responsive=true;resolve();}));
assert.equal(responsive,true);release();assert.equal(await pending,"synthetic legacy payload");
unavailable=true;assert.equal(await encryption.isAvailable(),false);
const rejected=encryption.decrypt(cipher);await new Promise(resolve=>setImmediate(resolve));release();
await assert.rejects(rejected,error=>error.code==="encryption_unavailable" && !error.message.includes("private"));
native.isAsyncEncryptionAvailable=async()=>{throw Error("private availability failure");};
await assert.rejects(encryption.isAvailable(),error=>error.code==="encryption_unavailable");
for (const method of ["isAvailable", "encrypt", "decrypt"]) {
  let complete, delivered = false;
  const pendingNative = () => new Promise(resolve => {complete=resolve;});
  const bounded = createAsyncSafeStorageEncryption({
    isAsyncEncryptionAvailable: pendingNative,
    encryptStringAsync: pendingNative,
    decryptStringAsync: pendingNative,
  }, {timeoutMs:20});
  const result = bounded[method](cipher).then(() => {delivered=true;});
  await assert.rejects(result,error=>error.code==="encryption_unavailable");
  complete(method === "decrypt" ? {result:"late private result"} : method === "encrypt" ? Buffer.from("late private result") : true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(delivered,false,"late native completion cannot reach a store caller");
}
console.log("Async safeStorage: no sync API, responsive wait, v1 base64 bridge and safe unavailable error passed");
