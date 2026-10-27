import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { createRequire } from "node:module";
import { windowAlwaysOnTopForState } from "../electron/window-position.mjs";

const source = fs.readFileSync(new URL("../electron/main.mjs", import.meta.url), "utf8");
const ast = ts.createSourceFile("main.mjs", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const declaration = name => ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
function load(context, name) { vm.runInContext(declaration(name).getText(ast), context); }

// Verify the launch path against the installed builder's actual NSIS naming contract.
const require = createRequire(import.meta.url);
const builderRequire = createRequire(require.resolve("electron-builder"));
const libraryRoot = path.dirname(builderRequire.resolve("app-builder-lib/package.json"));
assert.match(fs.readFileSync(path.join(libraryRoot, "templates/nsis/common.nsh"), "utf8"), /!define UNINSTALL_FILENAME "Uninstall \$\{PRODUCT_FILENAME\}\.exe"/);

function uninstallFixture(platform = "win32", packaged = true, open = async () => "") {
  const opened = [], errors = [], menus = [];
  let quits = 0;
  const context = vm.createContext({
    process: { platform, resourcesPath: "C:\\resources" }, path: path.win32, APP_ROOT: "C:\\source", GROUP_STUDIO: true,
    uninstalling: false, app: { isPackaged: packaged, getPath: key => { assert.equal(key, "exe"); return "C:\\Apps 带空格\\Group Studio 3.0.exe"; }, quit: () => quits++ },
    shell: { openPath: async file => { opened.push(file); return open(); } },
    dialog: { showMessageBox: async value => { errors.push(value); } },
    nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
    Tray: class { setToolTip() {} setContextMenu(menu) { menus.push(menu); } on() {} },
    Menu: { buildFromTemplate: template => template }, tray: null,
    showCockpitWindow() {}, showExpandedWindow() {}, setExpanded() {},
  });
  load(context, "uninstallWindowsApp"); load(context, "createTray");
  vm.runInContext("createTray()", context);
  return { context, opened, errors, menu: menus[0], quitCount: () => quits,
    run: () => vm.runInContext("uninstallWindowsApp()", context) };
}
for (const platform of ["darwin", "linux", "win32"]) {
  const h = uninstallFixture(platform);
  const entry = h.menu.find(item => item.label === "快速卸载…");
  assert.equal(Boolean(entry), platform === "win32");
  if (entry) {
    assert.equal(entry.enabled, true);
    await entry.click();
    assert.deepEqual(h.opened, ["C:\\Apps 带空格\\Uninstall Group Studio 3.0.exe"]);
    assert.equal(h.quitCount(), 1, "only normal app quit; no enterprise logout/credential cleanup call");
  } else { await h.run(); assert.equal(h.opened.length, 0); }
}
{
  const h = uninstallFixture("win32", false);
  assert.equal(h.menu.find(item => item.label === "快速卸载…").enabled, false);
  await h.run(); assert.equal(h.opened.length, 0);
}
for (const open of [async () => "file missing or denied", async () => { throw Error("private OS detail"); }]) {
  const h = uninstallFixture("win32", true, open);
  await h.run();
  assert.equal(h.quitCount(), 0, "missing/failed uninstaller leaves app running");
  assert.equal(h.errors.length, 1);
  assert.match(h.errors[0].message, /Windows 设置/);
  assert.doesNotMatch(JSON.stringify(h.errors), /private OS detail|file missing or denied/);
  assert.equal(h.context.uninstalling, false);
}
{
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const h = uninstallFixture("win32", true, () => pending);
  const first = h.run(); await h.run();
  assert.equal(h.opened.length, 1, "double click launches only once while pending");
  release(""); await first;
  assert.equal(h.quitCount(), 1);
}

// Execute the real native menu callbacks without downloading, installing or
// removing applications. Native Windows operation remains an independent check.
function nativeMenuFixture({ platform = "darwin", packaged = true, group = true, actor = "actor", status = "up_to_date", check, response = 1, reveal, canDownload = false, download, openInstaller, verify, login } = {}) {
  const menus = [], dockMenus = [], dialogs = [], checked = [], revealed = [], downloads = [], openedInstallers = [];
  let cockpit = 0, quits = 0;
  const context = vm.createContext({
    process: { platform, resourcesPath: "/resources" }, path, APP_ROOT: "/source", GROUP_STUDIO: group,
    activeActorKey: actor, activeActorContextVersion:1, serverUrl:"https://center.fixture.test", desktopLogoutInProgress:false, nativeUpdateChecking: false, uninstalling: false,
    releaseUpdateService: {
      checkNow: async reason => { checked.push(reason); return check ? check() : { status }; },
      getState: () => ({canDownload}),
      downloadAvailable: async () => { downloads.push(true);return download ? download() : {status:"downloaded"}; },
      openDownloaded: async () => { openedInstallers.push(true);return openInstaller ? openInstaller() : {status:"installer_opened"}; },
    },
    app: { isPackaged: packaged, getPath: () => "/Applications/Group Studio 3.0.app/Contents/MacOS/Group Studio 3.0",
      dock: { setMenu: menu => dockMenus.push(menu) }, quit: () => quits++ },
    dialog: { showMessageBox: async value => { dialogs.push(value); return { response }; } },
    shell: { showItemInFolder: file => { revealed.push(file); if(reveal) reveal(); } },
    showCockpitWindow: () => cockpit++, showExpandedWindow() {}, setExpanded() {}, logoutDesktopSession() {},
    nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
    Tray: class { setToolTip() {} setContextMenu(menu) { menus.push(menu); } on() {} },
    Menu: { buildFromTemplate: template => template }, tray: null,
  });
  context.revalidateDesktopSession=async reason=>verify?verify(context,reason):context.activeActorKey?{ok:true}:{ok:false,status:401};
  context.ensureReleaseUpdateService=()=>context.releaseUpdateService;
  context.openLoginWindow=async options=>login?login(context,options):false;
  for (const name of ["checkForUpdatesFromMenu", "showMacUninstallGuidance", "uninstallWindowsApp", "createTray"]) load(context, name);
  vm.runInContext("createTray()", context);
  return { context, menu: menus[0], dock: dockMenus[0], dialogs, checked, revealed, downloads, openedInstallers, cockpit: () => cockpit, quits: () => quits,
    update: () => vm.runInContext("checkForUpdatesFromMenu()", context), uninstall: () => vm.runInContext("showMacUninstallGuidance()", context) };
}
for (const platform of ["win32", "darwin"]) {
  const h=nativeMenuFixture({ platform });
  await h.menu.find(item => item.label === "检查更新…").click();
  assert.deepEqual(h.checked,["manual"]); assert.equal(h.cockpit(),0);
  assert.match(h.dialogs[0].message,/最新版本/);
  if(platform === "darwin") {
    await h.dock.find(item => item.label === "检查更新…").click();
    assert.deepEqual(h.checked,["manual","manual"]);
    assert(h.dock.find(item => item.label === "卸载…"));
  } else assert.equal(h.dock,undefined);
}
{
  const h=nativeMenuFixture({group:false});
  assert(!h.menu.find(item=>item.label === "检查更新…"));assert.equal(h.dock,undefined,"ordinary2.x menu remains unchanged");
}
for(const [status,message] of [["available",/新版本/],["mandatory_pending",/新版本/],["deferred",/新版本/],["downloaded",/新版本/],
  ["downloading",/正在进行/],["installing",/正在进行/],["disabled",/策略/],["policy_disabled",/策略/],["trigger_disabled",/策略/],["manifest_failed",/稍后重试/]]) {
  const h=nativeMenuFixture({status});await h.update();assert.match(h.dialogs[0].message,message);
}
{
  const h=nativeMenuFixture({actor:""});await h.update();assert.equal(h.checked.length,0);assert.match(h.dialogs[0].buttons[0],/登录并继续/);
}
{
  const h=nativeMenuFixture({check:async()=>{throw Error("private token /path");}});
  await h.update();assert.equal(h.dialogs.length,1);assert.doesNotMatch(JSON.stringify(h.dialogs),/private token|\/path/);
  assert.equal(h.context.nativeUpdateChecking,false);
}
{
  let finish;const pending=new Promise(resolve=>{finish=resolve;});const h=nativeMenuFixture({check:()=>pending});
  const first=h.update();await h.update();assert.equal(h.checked.length,1);finish({status:"up_to_date"});await first;
  assert.equal(h.dialogs.length,1);assert.equal(h.context.nativeUpdateChecking,false);
}
for(const status of ["available","downloaded"]) {
  for(const response of [0,1]) {
    const h=nativeMenuFixture({status,canDownload:true,response});await h.update();
    assert.equal(h.downloads.length,response === 0 && status === "available" ? 1 : 0);
    assert.equal(h.openedInstallers.length,response === 0 ? 1 : 0);
    if(status === "available" && response === 0) assert.equal(h.dialogs.length,2,"opening downloaded installer needs separate confirmation");
  }
}
for(const options of [{download:async()=>({status:"installer_download_failed"})}, {openInstaller:async()=>({status:"installer_open_failed"})}]) {
  const h=nativeMenuFixture({status:"available",canDownload:true,response:0,...options});await h.update();
  assert.equal(h.dialogs.at(-1).type,"error");assert.equal(h.context.nativeUpdateChecking,false);
}
{
  let finish;const h=nativeMenuFixture({check:()=>new Promise(resolve=>{finish=resolve;})});
  const pending=h.update();await new Promise(resolve=>setImmediate(resolve));h.context.activeActorKey="other-actor";finish({status:"available"});await pending;
  assert.equal(h.dialogs.length,0);assert.equal(h.downloads.length,0,"actor change fences old check result");
}
for(const response of [0,1]) {
  const h=nativeMenuFixture({response});await h.menu.find(item=>item.label === "卸载…").click();
  assert.deepEqual(h.revealed,response === 0 ? ["/Applications/Group Studio 3.0.app"] : []);
  assert.match(h.dialogs[0].detail,/不会删除/);assert.equal(h.quits(),0);assert.equal(h.context.uninstalling,false);
}
for(const options of [{platform:"win32"},{packaged:false}]) {
  const h=nativeMenuFixture(options);await h.uninstall();assert.equal(h.dialogs.length,0);assert.equal(h.revealed.length,0);
}
{
  const h=nativeMenuFixture({packaged:false});assert.equal(h.menu.find(item=>item.label === "卸载…").enabled,false);
  assert.equal(h.dock.find(item=>item.label === "卸载…").enabled,false);
}
{
  const h=nativeMenuFixture({response:0,reveal:()=>{throw Error("private filesystem error");}});await h.uninstall();
  assert.equal(h.dialogs.length,2);assert.doesNotMatch(JSON.stringify(h.dialogs),/private filesystem/);assert.equal(h.quits(),0);
}

// Execute actual Windows-only show/restore wiring, without creating a real window.
const createWindow = declaration("createMainWindow");
const stacking = createWindow.body.statements.find(node => ts.isIfStatement(node) && node.getText(ast).includes('for (const event of ["show", "restore"])'));
assert.ok(stacking);
for (const platform of ["win32", "darwin"]) {
  const callbacks = new Map(), calls = [];
  const context = vm.createContext({ process: { platform }, expanded: false, windowAlwaysOnTopForState,
    mainWindow: { on: (event, fn) => callbacks.set(event, fn), isDestroyed: () => false,
      setAlwaysOnTop: value => calls.push(["top", value]), moveTop: () => calls.push(["raise"]) } });
  vm.runInContext(stacking.getText(ast), context);
  assert.equal(callbacks.size, platform === "win32" ? 2 : 0);
  if (platform === "win32") {
    callbacks.get("show")(); callbacks.get("restore")();
    assert.deepEqual(calls, [["top", true], ["raise"], ["top", true], ["raise"]]);
    context.expanded = true; callbacks.get("show")(); callbacks.get("restore")();
    assert.equal(calls.length, 4, "expanded workbench never raised/always-on-top by these handlers");
  }
}
{
  let minimized = true, visible = false;
  const calls = [], timers = [];
  const context = vm.createContext({ expanded: true, windowAlwaysOnTopForState,
    rememberExpandedWindowSize() {}, applyWindowResizePolicy() {}, anchorWindow() {},
    setTimeout: fn => timers.push(fn),
    mainWindow: { isMinimized: () => minimized, restore: () => { minimized = false; visible = true; calls.push("restore"); },
      isMaximized: () => false, isVisible: () => visible, isDestroyed: () => false,
      setAlwaysOnTop: value => calls.push(["top", value]), hide: () => { visible = false; },
      showInactive: () => calls.push("showInactive"), webContents: { invalidate() {}, send() {} } } });
  load(context, "setExpanded");
  vm.runInContext("setExpanded(false)", context);
  assert.equal(minimized, false);
  assert.deepEqual(calls.slice(0, 2), ["restore", ["top", true]]);
  timers.shift()(); assert.ok(calls.includes("showInactive"));
  visible = true; calls.length = 0;
  vm.runInContext("setExpanded(false); setExpanded(true)", context);
  timers.shift()();
  assert.deepEqual(calls, [["top", true], ["top", false]], "stale collapsed show cannot affect re-expanded workbench");
}
console.log("Group tray/Dock manual update status/auth/reentry, macOS non-destructive uninstall guidance; Windows tray native NSIS launch, platform/dev guards, failed/double launch; sentinel show/restore stacking, minimized collapse and stale-show fence passed (no native uninstall)");

// Update-only authority recovery; no cockpit, browser download page or second check click.
{
  const h=nativeMenuFixture({actor:"",verify:async context=>{context.activeActorKey="restored";context.activeActorContextVersion++;return {ok:true};}});
  await h.update();assert.equal(h.checked.length,1);assert.equal(h.cockpit(),0);assert.equal(h.dialogs.length,1);assert.match(h.dialogs[0].message,/最新/);
}
{
  let logins=0;
  const h=nativeMenuFixture({actor:"",response:0,login:async(context,options)=>{logins++;assert.equal(options.showMainAfterLogin,false);context.activeActorKey="signed-in";context.activeActorContextVersion++;return true;}});
  await h.update();assert.equal(logins,1);assert.equal(h.checked.length,1);assert.equal(h.cockpit(),0);assert.equal(h.context.nativeUpdateChecking,false);assert.match(h.dialogs[0].buttons[0],/登录并继续/);
}
for(const verification of [{ok:false,status:503},{ok:false,status:200},{ok:false,error:"center_identity_unavailable"}]){
  let logins=0;const h=nativeMenuFixture({verify:async()=>verification,login:async()=>{logins++;return true;}});
  await h.update();assert.equal(logins,0);assert.equal(h.checked.length,0);assert.equal(h.cockpit(),0);assert.match(h.dialogs[0].message,/网络/);
}
{
  const h=nativeMenuFixture({actor:"",response:0,login:async()=>false});await h.update();assert.equal(h.checked.length,0);assert.equal(h.dialogs.length,1);assert.equal(h.context.nativeUpdateChecking,false);
}
for(const change of [context=>context.activeActorContextVersion++,context=>context.serverUrl="https://other.fixture.test",context=>context.desktopLogoutInProgress=true]){
  let finish;const h=nativeMenuFixture({check:()=>new Promise(resolve=>{finish=resolve;})});const pending=h.update();await new Promise(resolve=>setImmediate(resolve));change(h.context);finish({status:"available"});await pending;
  assert.equal(h.dialogs.length,0);assert.equal(h.downloads.length,0);
}
console.log("Native update: no forced cockpit, verified session reuse, single auth continuation, network/cancel/Center/actor-version/logout fences passed");

{
  let reads=0;const h=nativeMenuFixture({actor:"",verify:async context=>{reads++;if(reads===1){context.activeActorKey="restored-by-renderer";context.activeActorContextVersion++;return {ok:false,error:"desktop_actor_changed"};}return {ok:true};}});
  await h.update();assert.equal(reads,2);assert.equal(h.checked.length,1);assert.equal(h.dialogs.length,1);assert.match(h.dialogs[0].message,/最新/);
}
