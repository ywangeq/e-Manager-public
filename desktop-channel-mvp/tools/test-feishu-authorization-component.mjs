import { feishuScopePlan } from "../shared/feishu-scoped-authorization.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { transformWithEsbuild } from "vite";
import { FEISHU_PERMISSIONS } from "../shared/feishu-authorization-scopes.mjs";

// Run the real local component hooks and handlers. No service, login or model call.
const source = await readFile(new URL("../src/components/FeishuAuthorization.jsx", import.meta.url), "utf8");
const transformed = await transformWithEsbuild(source, "FeishuAuthorization.jsx", { loader: "jsx", format: "cjs", jsx: "automatic" });
const request = (permissionType = "user", permissions = ["minutes"], revision = 1) => ({ actorContextVersion: 3, permissionType, permissions, revision });
const snapshot = (phase, permissionType = "user", permissions = ["minutes"], entryId = "entry-first") => ({
  ok: true, phase, entryId, permissionType, requested: permissions, setup: { cli: "installed", app: "configured" },
  verificationUrl: phase.endsWith("waiting") ? "https://fixture.invalid/local-only" : "",
  qrImage: phase.endsWith("waiting") ? "data:image/png;base64,Zml4dHVyZQ==" : "", expiresAt: Date.now() + 60_000,
  permissions: { phase: "ready", items: FEISHU_PERMISSIONS.map(item => ({ id: item.id,
    state: permissions.includes(item.id) && ["complete", "already_authorized"].includes(phase) ? "granted" : "needs_authorization",
    scopeStates: [{ scope: "fixture:read", appState: "enabled", userState: ["complete", "already_authorized"].includes(phase) ? "granted" : "needs_authorization" }],
    totalCount: 1, grantedCount: ["complete", "already_authorized"].includes(phase) ? 1 : 0, appEnabledCount: 1, missingAppCount: 0,
  })) },
});

{
  const h = harness(snapshot("waiting"));
  await h.flush();
  assert.ok(h.calls.some(call => call.action === "inspect"));
  assert.equal(h.calls.some(call => ["begin", "application"].includes(call.action)), false, "adopting prepared entry never restarts consent");
  assert.equal(h.details.get("minutes").open, true);
  assert.equal(h.nodes().some(node => node.type === "details" && node.key === "calendar"), false);
  assert.match(h.text(), /本次业务：.*妙记.*当前用户同意授权/);
  assert.equal(h.nodes().filter(node => node.type === "img").length, 1);
  assert.equal(h.nodes().find(node => node.type === "a" && node.props.href === "https://fixture.invalid/local-only").props.children, "打开本次用户授权");
  h.result = snapshot("complete");
  await h.tick();
  assert.equal(h.calls.at(-1).action, "status", "existing waiting poll reads completion");
  assert.match(h.text(), /扫码授权和账号匹配已通过/);
  assert.equal(h.nodes().some(node => node.type === "img"), false, "completion removes QR");
  assert.equal(h.nodes().some(node => node.type === "a" && node.props.href === "https://fixture.invalid/local-only"), false);
  const progress = h.nodes().find(node => node.type === "ol");
  assert.equal(nodes(progress).filter(node => node.type === "i").at(-1).props["data-state"], "done", "completion uses requested business, not unrelated capabilities");
  h.result = snapshot("application_waiting", "application", ["calendar"], "entry-second");
  h.render({ authorizationRequest: request("application", ["calendar"], 2) });
  await h.flush();
  assert.match(h.text(), /本次业务：.*日程与会议安排.*开通应用的用户身份 API 权限/);
  assert.equal(h.details.get("calendar").open, true);
  assert.equal(h.nodes().some(node => node.type === "details" && node.key === "minutes"), false);
  assert.equal(h.nodes().find(node => node.type === "img").props.alt, "用户身份接口开通申请二维码");
  assert.match(h.text(), /是否需要管理员审核以飞书申请页为准/);
  assert.equal(h.calls.some(call => ["begin", "application"].includes(call.action)), false, "repeated navigation adopts new main entry without regenerating it");
  h.unmount();
  assert.deepEqual(h.calls.at(-1), { action: "cancel", entryId: "entry-second" }, "leaving cancels only currently adopted entry");
}
{
  const h = harness(snapshot("already_authorized"));
  await h.flush();
  assert.match(h.text(), /无需再次扫码/);
  assert.equal(h.nodes().some(node => node.type === "img"), false);
  assert.equal(h.calls.some(call => call.action === "begin"), false);
  h.unmount();
}
{
  const h = harness(snapshot("idle"), { adoptEntry: false, authorizationRequest: null });
  await h.flush();
  h.result = snapshot("waiting", "user", ["minutes"], "entry-mounted");
  h.render({ adoptEntry: true, authorizationRequest: request() });
  await h.flush();
  assert.equal(h.details.get("minutes").open, true, "already mounted ordinary page targets requested capability");
  h.unmount();
  assert.deepEqual(h.calls.at(-1), { action: "cancel", entryId: "entry-mounted" });
}
{
  let resolveOld;
  const oldResult = new Promise(resolve => { resolveOld = resolve; });
  const h = harness(oldResult);
  h.result = snapshot("waiting", "user", ["calendar"], "entry-new");
  h.render({ authorizationRequest: request("user", ["calendar"], 2) });
  resolveOld(snapshot("already_authorized"));
  await h.flush();
  assert.equal(h.calls.filter(call => call.action === "inspect").length, 2, "new request queues one inspect behind old pending read");
  assert.equal(h.details.get("calendar").open, true);
  assert.equal(h.nodes().some(node => node.type === "img"), true, "old completed response cannot hide new request QR");
  assert.doesNotMatch(h.text(), /本次可批量申请的权限已授权/);
  h.unmount();
  assert.deepEqual(h.calls.at(-1), { action: "cancel", entryId: "entry-new" });
}
{
  const h = harness(snapshot("idle"), {authorizationRequest:{actorContextVersion:3,scopes:["minutes:minutes.basic:read"]}});
  await h.flush();
  assert.equal(h.nodes().some(node=>node.type === "details"),false,"exact request never renders legacy business group actions");
  assert.equal(h.nodes().some(node=>node.props?.requestedScopes?.includes("minutes:minutes.basic:read")),true);
  assert.equal(h.calls.some(call=>["begin","application","request_scopes"].includes(call.action)),false,"navigation does not initiate another consent");
  h.unmount();
}
console.log("Feishu local page: existing-entry adoption, user/application business targeting, repeated requests, permission readback, completion QR removal and exact-entry cleanup passed");

// Execute the actual main completion callback independently of Electron startup.
const main = await readFile(new URL("../electron/main.mjs", import.meta.url), "utf8");
const marker = "      onCompleted: (current,acknowledged) => {";
const start = main.indexOf(marker);
assert.ok(start >= 0);
const end = main.indexOf("\n      onFailed:", start);
assert.ok(end > start);
const callback = main.slice(start + "      onCompleted: ".length, end).trim().replace(/,$/, "");
const notifications = [];
let expanded = 0;
const context = { activeActorKey: "actor-fixture", activeActorContextVersion: 3,
  FEISHU_AUTHORIZATION_TOOL_ID: "device-connection-authorization", FEISHU_SCOPED_AUTHORIZATION_TOOL_ID: "device-connection-scoped-authorization", retiredLocalAssistantTasks: new Set(),
  showExpandedWindow: () => expanded++, mainWindow: { webContents: { send: (channel, value) => notifications.push({ channel, value }) } },
  feishuCalendarProjection: { setContext() {}, acceptOfficial() {} }, recordDeviceReadDiagnostic() {},
};
const complete = vm.runInNewContext(`(${callback})`, context);
const receipt = ready => ({ claim: { taskId: "task-fixture", toolId: context.FEISHU_AUTHORIZATION_TOOL_ID,
  input: { action: "request", permissionType: "application", permissions: ["minutes"], ignoredUrl: "PRIVATE" } },
  result: { ok: true, data: { requiresUserAction: !ready } } });
const actor = { actorKey: "actor-fixture", actorVersion: 3 };
complete(actor, receipt(true));
assert.equal(notifications.length, 0, "ready reuse does not navigate");
complete({ ...actor, actorVersion: 2 }, receipt(false));
complete({ ...actor, actorKey: "other-fixture" }, receipt(false));
assert.equal(notifications.length, 0, "stale or different actor cannot navigate");
complete(actor, { ...receipt(false), result: { ok: false } });
assert.equal(notifications.length, 0);
complete(actor, receipt(false));
assert.equal(expanded, 1);
assert.deepEqual(JSON.parse(JSON.stringify(notifications)), [{ channel: "desktop:feishu-authorization-requested", value: {
  actorContextVersion: 3, permissionType: "application", permissions: ["minutes"],
} }]);
const scopedReceipt = { ...receipt(false), claim: { ...receipt(false).claim, toolId: context.FEISHU_SCOPED_AUTHORIZATION_TOOL_ID,
  input: { action: "request", scopes: ["minutes:minutes.basic:read"], ignoredUrl: "PRIVATE" } } };
complete({ ...actor, actorVersion: 2 }, scopedReceipt);
assert.equal(notifications.length, 1);
complete(actor, scopedReceipt);
assert.deepEqual(JSON.parse(JSON.stringify(notifications.at(-1).value)), {actorContextVersion:3,scopes:["minutes:minutes.basic:read"]});
assert.equal(expanded, 2);
context.retiredLocalAssistantTasks.add("task-fixture");
complete(actor, receipt(false));
assert.equal(notifications.length, 2);

const preload = await readFile(new URL("../electron/preload.cjs", import.meta.url), "utf8");
let exposed;
const listeners = new Map();
vm.runInNewContext(preload, { require: name => {
  assert.equal(name, "electron");
  return { contextBridge: { exposeInMainWorld: (_name, api) => { exposed = api; } },
    ipcRenderer: { invoke() {}, on: (channel, listener) => listeners.set(channel, listener),
      removeListener: (channel, listener) => { assert.equal(listeners.get(channel), listener); listeners.delete(channel); } }, webUtils: {} };
} });
let received;
const remove = exposed.onFeishuAuthorizationRequested(value => { received = value; });
const payload = notifications[0].value;
listeners.get("desktop:feishu-authorization-requested")({ privateElectronEvent: true }, payload);
assert.equal(received, payload, "preload forwards only payload, not Electron event");
remove();
assert.equal(listeners.has("desktop:feishu-authorization-requested"), false);
console.log("Main/preload: ready reuse and stale actor suppressed, safe local payload only, listener cleanup passed");

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree && typeof tree === "object" ? [tree, ...nodes(tree.props?.children)] : [];
}
function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join("");
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  return tree && typeof tree === "object" ? text(tree.props?.children) : "";
}
function harness(initialResult, extra = {}) {
  const slots = [], effects = [], detailElements = new Map(), intervals = new Map();
  let index = 0, dirty = false, pending = [], tree, nextTimer = 0;
  const calls = [];
  const state = { result: initialResult, calls, details: detailElements };
  const react = {
    useState(initial) { const slot = index++; if (!(slot in slots)) slots[slot] = typeof initial === "function" ? initial() : initial;
      return [slots[slot], value => { const next = typeof value === "function" ? value(slots[slot]) : value;
        if (!Object.is(next, slots[slot])) { slots[slot] = next; dirty = true; } }]; },
    useRef(initial) { const slot = index++; if (!(slot in slots)) slots[slot] = { current: initial }; return slots[slot]; },
    useEffect(effect, dependencies) { const slot = index++; if (effects[slot] && dependencies.every((value, offset) => Object.is(value, effects[slot].dependencies[offset]))) return;
      pending.push({ slot, effect, dependencies }); },
  };
  const jsx = (type, props, key) => {
    if (type === "details" && props.ref) {
      if (!detailElements.has(key)) detailElements.set(key, { open: false, scrollIntoView() {} });
      props.ref(detailElements.get(key));
    }
    return { type, props, key };
  };
  const module = { exports: {} };
  vm.runInNewContext(transformed.code, { module, exports: module.exports, Date, Map,
    window: { setInterval: fn => { intervals.set(++nextTimer, fn); return nextTimer; }, clearInterval: id => intervals.delete(id), addEventListener() {}, removeEventListener() {} },
    document: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
    require: name => name === "react" ? react : name === "react/jsx-runtime" ? { jsx, jsxs: jsx } : { FEISHU_PERMISSIONS, feishuScopePlan },
  });
  let props = { desktopApi: { feishuAuthorization: async input => { calls.push(JSON.parse(JSON.stringify(input))); return state.result; } },
    associationState: "authenticated", adoptEntry: true, authorizationRequest: request(), ...extra };
  state.render = overrides => {
    props = { ...props, ...overrides }; index = 0; dirty = false;
    tree = module.exports.FeishuAuthorization(props);
    for (const item of pending.splice(0)) { effects[item.slot]?.cleanup?.(); effects[item.slot] = { dependencies: item.dependencies, cleanup: item.effect() }; }
    return tree;
  };
  state.flush = async () => { for (let turn = 0; turn < 15; turn++) { await new Promise(resolve => setImmediate(resolve)); if (!dirty) return; state.render(); }
    assert.fail("component did not settle"); };
  state.tick = async () => { for (const fn of intervals.values()) fn(); await state.flush(); };
  state.nodes = () => nodes(tree);
  state.text = () => text(tree);
  state.unmount = () => { for (const effect of effects) effect?.cleanup?.(); };
  state.render();
  return state;
}
