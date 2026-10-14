import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFeishuAssociationIntentStore } from "../electron/feishu-association-intent-store.mjs";
import { createDesktopFeishuCliConnection } from "../electron/desktop-feishu-cli-connection.mjs";
import { createDesktopSubsystemConnections } from "../electron/desktop-subsystem-connections.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "feishu-intent-"));
try {
  const file = path.join(root, "intent.json");
  const store = () => createFeishuAssociationIntentStore({ filePath: file, centerOrigin: "https://synthetic.example.test" });
  let actor = { key: "synthetic-a", version: 1, identitySource: "fortress-sso-v3", feishuUnionId: "synthetic-union" };
  let mismatch = false, failure = false, gate = null;
  let clock = Date.parse("2026-10-11T01:00:00Z");
  const calls = [];
  const create = () => createDesktopFeishuCliConnection({ intentStore: store(), actorContext: () => actor, now: () => clock,
    readActor: async () => ({ ...actor }), isExpectedActor: (key, version) => key === actor.key && version === actor.version,
    run: async args => {
      calls.push(args);
      if (gate) await gate;
      if (failure) throw new Error("private-network-error");
      return args[0] === "auth" ? { verified: true, identities: { user: { verified: true, status: "ready", tokenStatus: "valid", openId: "synthetic-open" } } }
        : { ok: true, identity: "user", data: { open_id: "synthetic-open", union_id: mismatch ? "another-person" : actor.feishuUnionId } };
    } });
  let adapter = create();
  await adapter.check();
  assert.equal(calls.length, 0, "first use never automatically associates");
  await adapter.connect();
  assert.equal((await adapter.status()).state, "authenticated");
  const disk = fs.readFileSync(file, "utf8");
  for (const privateValue of [actor.key, actor.feishuUnionId, "synthetic-open", "authenticated", "token"]) assert.equal(disk.includes(privateValue), false);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  adapter = create();
  assert.equal((await adapter.status()).state, "verification_required", "disk intent is not authentication");
  const service = createDesktopSubsystemConnections({ actorContext: () => actor, isExpectedActor: () => true,
    adapters: new Map([["lark-cli-openapi", adapter]]), personalConnectionIds: ["lark-cli-openapi"] });
  service.configure([]);
  await service.checkAll();
  assert.equal((await adapter.status()).state, "authenticated", "startup check restores only after CLI and current actor verification");
  service.clear();
  // Exercise real association expiry through the background subsystem path.
  // Other subsystems retain their normal cadence; no UI click or OAuth login.
  const scheduled = [];
  const nativeSetInterval = globalThis.setInterval, nativeClearInterval = globalThis.clearInterval;
  let otherChecks = 0;
  const background = createDesktopSubsystemConnections({ actorContext: () => actor, isExpectedActor: (key, version) => key === actor.key && version === actor.version,
    adapters: new Map([["lark-cli-openapi", adapter], ["other", { credentialMode: "device_session_refresh", status: async () => ({state:"authenticated"}), check: async () => { otherChecks++; } }]]),
    personalConnectionIds: ["lark-cli-openapi"] });
  try {
    globalThis.setInterval = (callback, ms) => { const timer = {callback,ms,active:true,unref(){}}; scheduled.push(timer); return timer; };
    globalThis.clearInterval = timer => { timer.active = false; };
    background.configure([{id:"synthetic-employee",name:"Synthetic",access:{selectable:true,callable:true},tools:[{id:"other",name:"Other",credentialMode:"device_session_refresh"}]}]);
    const refresh = scheduled.find(timer => timer.ms === adapter.recheckIntervalMs);
    assert.ok(refresh && refresh.ms < 60_000);
    for (let index = 0; index < 4; index++) {
      clock += refresh.ms;
      refresh.callback();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal((await adapter.status()).state, "authenticated", "background verification maintains a fresh proof across the old expiry window");
    }
    assert.equal(otherChecks, 0, "a short-lived adapter must not increase other subsystem checks");
    assert.equal(calls.some(args => args[0] === "config" || args[1] === "login" || args[1] === "logout"), false);
    failure = true;
    clock += refresh.ms; refresh.callback();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await adapter.status()).state, "unavailable", "network failures must not preserve a fake authenticated state");
    assert.equal(store().has(actor.key), true);
    failure = false;
    clock += refresh.ms; refresh.callback();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await adapter.status()).state, "authenticated");
    clock += 60_001;
    assert.equal((await adapter.status()).state, "verification_required", "the security expiry is unchanged when no fresh check occurs");
    background.clear();
    assert.ok(scheduled.every(timer => !timer.active), "actor/catalog clear removes every background check");
  } finally {
    background.clear();
    globalThis.setInterval = nativeSetInterval; globalThis.clearInterval = nativeClearInterval;
  }
  adapter.clear();
  assert.equal((await adapter.status()).state, "verification_required", "ordinary logout/clear retains preference, not authentication");
  mismatch = true;
  await adapter.check();
  assert.equal((await adapter.status()).state, "account_blocked");
  mismatch = false; failure = true;
  await adapter.check();
  assert.equal((await adapter.status()).state, "unavailable");
  assert.equal(store().has(actor.key), true, "offline check retains preference");
  failure = false;
  await adapter.disconnect();
  adapter = create();
  calls.length = 0;
  await adapter.check();
  assert.equal((await adapter.status()).state, "disconnected");
  assert.equal(calls.length, 0, "explicit disconnect persists across restart");
  let finish;
  gate = new Promise(resolve => { finish = resolve; });
  const pending = adapter.connect();
  await new Promise(resolve => setImmediate(resolve));
  await adapter.disconnect();
  finish(); await pending; gate = null;
  assert.equal(store().has(actor.key), false, "late connect cannot revive disconnected intent");
  await adapter.connect();
  actor = { ...actor, key: "synthetic-b", version: 2 };
  adapter.clear();
  calls.length = 0;
  await adapter.check();
  assert.equal(calls.length, 0, "a different actor cannot inherit the preference");
  actor = { ...actor, key: "synthetic-a", version: 3 };
  adapter = create();
  const controller = new AbortController(); controller.abort();
  await adapter.check(undefined, { signal: controller.signal });
  assert.equal((await adapter.status()).state, "verification_required", "aborted restore never authenticates");
  assert.equal(createFeishuAssociationIntentStore({ filePath: file, centerOrigin: "https://another.example.test" }).has(actor.key), false);
  fs.writeFileSync(file, '{"version":2,"actors":[]}');
  assert.throws(() => store().has(actor.key), /preference_unavailable/);
  assert.ok(calls.every(args => !args.includes("login") && !args.includes("logout")));
  console.log("Feishu restart revalidation, local preference privacy, disconnect, actor and cancellation checks passed");
} finally { fs.rmSync(root, { recursive: true, force: true }); }
