import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../electron/main.mjs", import.meta.url), "utf8");
function extract(text, name, prefix = "") {
  const start = text.indexOf(`${prefix}function ${name}(`);
  assert.ok(start >= 0, name);
  const candidates = ["\nfunction ", "\nasync function ", "\n  function ", "\n  async function "].map(x => text.indexOf(x, start + 1)).filter(x => x >= 0);
  return text.slice(start, Math.min(...candidates));
}
function deferred() { let resolve, reject; const promise = new Promise((r, j) => { resolve = r; reject = j; }); return { resolve, reject, promise }; }
const tick = () => new Promise(r => setImmediate(r));
for (const updateOnly of [false,true]) for (const outcome of ["success", "cancel", "load-error", "load-reject", "redirect", "unconfirmed"]) {
  const identity = deferred(), load = deferred();
  const events = [], callbacks = {}, windows = [];
  let probe, reads = 0, cleared = 0, shown = 0;
  class Window {
    constructor() { windows.push(this); this.dead = false; this.webContents = { on: (name, fn) => { callbacks[name] = fn; } }; }
    once(name, fn) { callbacks[name] = fn; }
    on(name, fn) { callbacks[name] = fn; }
    isDestroyed() { return this.dead; }
    close() { this.dead = true; callbacks.closed(); }
    show() {} focus() {} loadURL() { return load.promise; }
  }
  const host = () => ({ isDestroyed: () => false, show() {shown++;}, focus() {}, webContents: { send: (channel, state) => events.push({ channel, ...state }) } });
  const scope = vm.createContext({ URL, BrowserWindow: Window, loginWindow: null, loginStatusTimer: null, loginCompletionPromise: null,
    desktopLogoutInProgress: false, mainWindow: host(), cockpitWindow: host(), serverUrl: "https://center.example",
    FORTRESS_LOGIN_ALLOWED_ORIGINS: [], secureWebContents() {},
    fetchDesktopIdentity: () => { reads++; return identity.promise; },
    notifyDesktopSystemStatusChanged: () => events.push({ channel: "status" }),
    setInterval: fn => { probe = fn; return 1; }, clearInterval: () => { cleared++; }
  });
  vm.runInContext([extract(source, "openLoginWindow"), extract(source, "notifyDesktopLoginState")].join("\n"), scope);
  const completion=scope.openLoginWindow(updateOnly ? {showMainAfterLogin:false} : undefined); assert.equal(scope.openLoginWindow(),completion);
  assert.equal(windows.length, 1, "repeated login reuses the current window");
  assert.equal(events.filter(e => e.phase === "waiting").length, 2, "both renderers receive pending state");
  if (outcome === "success") {
    probe(); probe(); assert.equal(reads, 1, "concurrent navigation/poll probes share the pending identity check");
    identity.resolve({ response: { ok: true }, data: { ok: true, session: {} } }); await tick();
    assert.equal(windows[0].dead, true);assert.equal(await completion,true);assert.equal(shown,updateOnly ? 0 : 1,"update auth does not force the business window");
    assert.equal(events.filter(e => e.phase === "restoring").length, 2);
    assert.equal(events.some(e => e.phase === "idle"), false, "successful window close never returns to the login gate");
  } else if (outcome === "cancel") {
    probe(); windows[0].close(); identity.resolve({ response: { ok: true }, data: { ok: true, session: {} } }); await tick();
    assert.equal(events.some(e => e.phase === "restoring"), false, "late identity cannot complete a canceled attempt");assert.equal(await completion,false);
  } else if (outcome === "load-error") {
    callbacks["did-fail-load"]({}, -7, "", "", true);
    assert.equal(events.filter(e => e.error).length, 2, "both windows receive safe load failure copy");
  } else if (outcome === "load-reject") {
    load.reject(new Error("synthetic unreachable")); await tick();
    assert.equal(events.filter(e => e.error).length, 2);
    assert.equal(windows[0].dead, true);
  } else if (outcome === "unconfirmed") {
    probe(); identity.resolve({ response: { ok: false }, data: {} }); await tick();
    assert.equal(windows[0].dead, false);
    assert.equal(events.some(e => e.phase === "restoring"), false, "unconfirmed identity never enters the workspace");
    windows[0].close();
  } else {
    load.resolve();
    callbacks["did-fail-load"]({}, -3, "", "", true);
    assert.equal(windows[0].dead, false, "ordinary redirect cancellation is not a login failure");
    windows[0].close();
  }
  assert.equal(cleared, 1);
}

const app = fs.readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
const pending = deferred();
let phase = "restoring", systemStatus = null;
const scope = vm.createContext({
  desktopApi: { getSystemStatus: () => pending.promise, getLoginState: async () => ({ phase: "idle" }) },
  authPhaseRevision: { current: 1 }, setAuthPhase: x => { phase = x; }, setSystemStatus: x => { systemStatus = x; },
  setAuthError() {}, updateChannelStatus() {}
});
vm.runInContext(extract(app, "refreshSystemStatus", "async "), scope);
const refreshing = scope.refreshSystemStatus();
assert.equal(phase, "restoring", "the login gate remains hidden during session refresh");
pending.resolve({ authenticated: true }); await refreshing;
assert.equal(phase, "idle"); assert.equal(systemStatus.authenticated, true, "only confirmed session enters the workspace");
const stale = deferred();
scope.desktopApi.getSystemStatus = () => stale.promise;
const staleRefresh = scope.refreshSystemStatus(); scope.authPhaseRevision.current++;
phase = "waiting"; stale.resolve({ authenticated: false }); await staleRefresh;
assert.equal(phase, "waiting"); assert.equal(systemStatus.authenticated, true, "old refresh cannot overwrite a new login attempt");
// A successful status read can establish the actor while another read still
// carries the previous main-process version. Its fenced reply must not log out UI.
for (const reply of [{authenticated:false,reasonCode:"desktop_actor_changed"},
  {authenticated:false,connected:false,identityStatus:"unavailable"}]) {
  scope.desktopApi.getSystemStatus=async()=>reply;
  scope.authPhaseRevision.current=4;
  phase="idle";systemStatus={authenticated:true,actor:{name:"Current"}};
  scope.setSystemStatus=value=>{systemStatus=typeof value==="function"?value(systemStatus):value;};
  await scope.refreshSystemStatus();
  assert.equal(systemStatus.authenticated,true,"stale/unavailable identity cannot erase current workspace");
  assert.equal(systemStatus.actor.name,"Current");
  if(reply.identityStatus)assert.equal(systemStatus.offline,true);
}
console.log("Enterprise login transition: pending/success/cancel/failure, both windows, probe deduplication and stale refresh fences passed.");
