import crypto from "node:crypto";
import { normalizeDesktopMyTaskResult, projectDesktopMyTaskDetail } from "../shared/desktop-my-tasks.mjs";

export const TASK_DISPLAY_CACHE_FILE_VERSION = "desktop-task-display-cache-file.v1";
const POLICY = "terminal-task-display-v1";
const TERMINAL = new Set(["completed", "failed", "blocked", "rejected", "canceled", "timed_out", "lost"]);
const hash = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const namespace = ({ center, centerInstanceId = "", tenantScope = "", actorKey }) => hash([center, centerInstanceId, tenantScope, actorKey]);
const keyFor = scope => hash([namespace(scope), scope.employeeId, scope.taskId]);
const actorHash = scope => hash(scope.actorKey);

// A bounded encrypted display projection, never task, authorization or execution authority.
export function createTaskDisplayCache({ encryption, persistence, now = () => Date.now(),
  maxEntries = 200, maxBytes = 20 * 1024 * 1024, ttlMs = 90 * 86400000 } = {}) {
  const records = new Map(), generations = new Map(), clearingActors = new Set();
  function prune() {
    for (const [key, record] of records) if (record.expiresAt <= now()) records.delete(key);
    const oldest = [...records.values()].sort((a, b) => a.savedAt - b.savedAt);
    let bytes = Buffer.byteLength(JSON.stringify([...records.values()]));
    for (const record of oldest) {
      if (records.size <= maxEntries && bytes <= maxBytes) break;
      records.delete(record.key); bytes = Buffer.byteLength(JSON.stringify([...records.values()]));
    }
  }
  let loaded, tail = Promise.resolve();
  const serial = action => {
    const result = tail.then(action);
    tail = result.catch(() => {});
    return result;
  };
  const initialize = () => loaded ||= persistence.load().then(values => {
    for (const record of values) {
      if (record && /^[a-f0-9]{64}$/.test(record.key || "") && /^[a-f0-9]{64}$/.test(record.namespace || "") && /^[a-f0-9]{64}$/.test(record.actorHash || "") &&
        typeof record.encryptedPayload === "string" && record.policy === POLICY &&
        Number.isSafeInteger(record.savedAt) && record.savedAt <= now() && Number.isSafeInteger(record.expiresAt) &&
        record.expiresAt <= record.savedAt + ttlMs && record.expiresAt > now() &&
        Number.isSafeInteger(record.revision) && record.revision >= 0 && Number.isSafeInteger(record.lastSeq) && record.lastSeq > 0) records.set(record.key, record);
    }
    prune();
  }).catch(() => { loaded = null; throw Error("task_display_cache_unavailable"); });
  async function read(scope, { revision = 0, isCurrent = () => true } = {}) {
    await initialize();
    if (!isCurrent() || clearingActors.has(actorHash(scope))) return null;
    const record = records.get(keyFor(scope));
    if (!record || record.namespace !== namespace(scope) || record.expiresAt <= now() ||
      (revision > 0 && record.revision !== revision)) return null;
    const generation = generations.get(record.actorHash) || 0;
    try {
      if (!await encryption.isAvailable()) return null;
      const value = JSON.parse(await encryption.decrypt(record.encryptedPayload));
      if (!isCurrent() || record.expiresAt <= now() || clearingActors.has(record.actorHash) || generation !== (generations.get(record.actorHash) || 0)) return null;
      if (value.policy !== POLICY || keyFor(value.scope) !== record.key || value.resultVersion !== hash(value.detail)) return null;
      const detail = project(value.detail, scope);
      return { ...detail, displayCache: { source: "local_encrypted_cache", savedAt: new Date(record.savedAt).toISOString(), resultVersion: value.resultVersion } };
    } catch { return null; }
  }
  async function write(scope, detail, { revision = 0, isCurrent = () => true } = {}) {
    const owner = actorHash(scope), generation = generations.get(owner) || 0;
    return serial(async () => {
      await initialize();
      if (!isCurrent() || clearingActors.has(owner) || generation !== (generations.get(owner) || 0) || !TERMINAL.has(detail.status)) return;
      const projection = project(detail, scope), resultVersion = hash(projection);
      if (!await encryption.isAvailable()) return;
      const encryptedPayload = await encryption.encrypt(JSON.stringify({ policy: POLICY, scope, detail: projection, resultVersion }));
      if (!isCurrent() || clearingActors.has(owner) || generation !== (generations.get(owner) || 0)) return;
      const key = keyFor(scope), previous = records.get(key);
      if (previous && (previous.revision > revision || previous.lastSeq > projection.lastSeq)) return;
      const savedAt = now();
      records.set(key, { key, namespace: namespace(scope), actorHash: owner, policy: POLICY, revision, lastSeq: projection.lastSeq,
        savedAt, expiresAt: savedAt + ttlMs, encryptedPayload });
      prune();
      await persistence.save([...records.values()]);
    });
  }
  function clearActor(scope) {
    const owner = actorHash(scope);
    const generation = (generations.get(owner) || 0) + 1;
    generations.set(owner, generation);
    clearingActors.add(owner);
    return serial(async () => {
      await initialize();
      for (const [key, record] of records) if (record.actorHash === owner) records.delete(key);
      await persistence.save([...records.values()]);
    }).then(value => { if (generations.get(owner) === generation) clearingActors.delete(owner); return value; });
  }
  return Object.freeze({ read, write, clearActor });
}

function project(detail, scope) {
  if (detail?.contractVersion !== "desktop-my-task-detail.v1" || detail.employeeId !== scope.employeeId ||
    detail.taskId !== scope.taskId || !TERMINAL.has(detail.status)) throw Error("task_display_cache_invalid");
  const result = detail.result ? normalizeDesktopMyTaskResult({ ok: true, contractVersion: "digital-employee-task-result.v1",
    employeeId: scope.employeeId, taskId: scope.taskId, result: { ...detail.result, role: "assistant" } }, scope) : null;
  const value = projectDesktopMyTaskDetail({ ...scope, events: detail.events, result,
    activitySnapshot: detail.activitySnapshot, provenanceSnapshot: detail.provenanceSnapshot });
  if (value.status !== detail.status || value.lastSeq !== detail.lastSeq ||
    (value.status === "completed" && !value.result)) throw Error("task_display_cache_invalid");
  return value;
}
