import { normalizeFeishuScopes, feishuScopePlan } from "../shared/feishu-scoped-authorization.mjs";
import { randomUUID } from "node:crypto";
import { inspectFeishuSetup } from "./desktop-feishu-setup.mjs";
import { FEISHU_PERMISSIONS, FEISHU_BATCH_EXCLUDED_SCOPES } from "../shared/feishu-authorization-scopes.mjs";

export function validFeishuVerificationUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://accounts.feishu.cn" && !url.username && !url.password && !url.hash
      && url.pathname.startsWith("/") && value.length <= 4096;
  } catch { return false; }
}

export function validFeishuSetupUrl(value) {
  try { const url = new URL(value); return url.origin === "https://open.feishu.cn" && url.pathname === "/page/cli" && !url.username && !url.password && !url.hash && value.length <= 4096; } catch { return false; }
}

export function feishuApplicationPermissionUrl(appId, scopes) {
  if (!/^cli_[A-Za-z0-9]{6,128}$/.test(appId || "") || !Array.isArray(scopes) || !scopes.length || scopes.length > 300 ||
    !scopes.every(scope => /^[a-zA-Z0-9_:.-]{1,150}$/.test(scope))) return "";
  const params = new URLSearchParams({ clientID: appId, scopes: [...new Set(scopes)].sort().join(",") });
  const url = `https://open.feishu.cn/page/scope-apply?${params}`;
  return url.length <= 16000 ? url : "";
}

export function feishuMissingScopes(result, requested) {
  const value = result?.value;
  if (Array.isArray(value?.missing) && value.missing.length > 0) {
    return value.missing.every(scope => typeof scope === "string" && requested.includes(scope)) ? value.missing : null;
  }
  // Go nil slice is serialized as null by installed CLI1.0.70.
  if (!result?.failed && value?.ok === true && (value.missing === null || Array.isArray(value.missing) && value.missing.length === 0) && Array.isArray(value.granted)
    && requested.every(scope => value.granted.includes(scope))) return [];
  return null;
}

// Scope diagnostics are display evidence, never an operation authorization gate.
export function projectFeishuPermissions({ auth, app, associated, reuseAssociation = false, now = Date.now() }) {
  const list = app?.value?.userScopes;
  const scopes = !app?.failed && (Array.isArray(list) && list.every(scope => typeof scope === "string" && /^[a-zA-Z0-9_:.-]{1,150}$/.test(scope))
    ? list : list === null && app?.value?.count === 0 ? [] : null);
  const available = scopes ? new Set(scopes) : null;
  const user = auth?.value?.identities?.user;
  const associatedLogin = !auth?.failed && reuseAssociation && associated && ["ready", "needs_refresh"].includes(user?.status) && ["valid", "needs_refresh"].includes(user?.tokenStatus);
  const verified = associatedLogin || !auth?.failed && auth?.value?.verified === true && user?.verified === true && user.tokenStatus === "valid"
    && !["missing", "error", "verify_failed"].includes(user.status)
    && (!user.expiresAt || Date.parse(user.expiresAt) > now);
  const missing = !auth?.failed && !["error", "verify_failed"].includes(user?.status) && (user?.status === "missing" || ["expired", "missing"].includes(user?.tokenStatus));
  const granted = new Set(verified && typeof user.scope === "string" ? user.scope.split(/\s+/).filter(Boolean) : []);
  return { phase: available && (verified || missing) ? "ready" : "unavailable", items: FEISHU_PERMISSIONS.map(item => {
    const scopeStates = item.scopes.map(scope => ({ scope, appState: available ? available.has(scope) ? "enabled" : "not_enabled" : "unknown",
      userState: granted.has(scope) ? associated ? "granted" : "cli_granted" : verified || missing ? "needs_authorization" : "unknown" }));
    const grantedCount = scopeStates.filter(scope => ["granted", "cli_granted"].includes(scope.userState)).length;
    const appEnabledCount = scopeStates.filter(scope => scope.appState === "enabled").length;
    const missingAppCount = scopeStates.filter(scope => scope.appState === "not_enabled").length;
    const unknownCount = scopeStates.filter(scope => scope.appState === "unknown" || scope.userState === "unknown").length;
    const state = grantedCount === scopeStates.length ? associated ? "granted" : "cli_granted"
      : grantedCount > 0 || appEnabledCount > 0 && appEnabledCount < scopeStates.length ? "partial"
      : !available || !verified && !missing ? "unknown" : appEnabledCount === scopeStates.length ? "needs_authorization" : "needs_app_permission";
    return { ...item, state, scopeStates, grantedCount, appEnabledCount, missingAppCount, unknownCount, totalCount: scopeStates.length };
  }) };
}

// Device code and CLI completion identities never leave this main-process service.
export function createDesktopFeishuAuthorization({ actorContext, isExpectedActor, connection,
  run, install, configure, qr, openExternal, reuseAssociation = false, now = () => Date.now(), onAuthorizationChange = () => {} }) {
  let session = null;
  let sequence = 0;
  let inspecting = null;
  let setup = { cli: "unknown", app: "unknown" };
  let permissions = { phase: "unknown", items: [] };
  let currentAppId = "";
  function cancel() {
    sequence++;
    session?.detachSignal?.();
    session?.controller.abort();
    session = null;
    onAuthorizationChange(false);
  }
  function bindSignal(item, signal) {
    if (!signal) return;
    const abort = () => { if (current(item)) cancel(); };
    item.detachSignal = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  }
  function clear() { cancel(); currentAppId = ""; setup = { cli: "unknown", app: "unknown" }; permissions = { phase: "unknown", items: [] }; inspecting = null; }
  function current(item) {
    return session === item && !item.controller.signal.aborted &&
      isExpectedActor(item.actor.key, item.actor.version);
  }
  function snapshot() {
    if (session && !isExpectedActor(session.actor.key, session.actor.version)) clear();
    if (["waiting", "configuring_browser", "application_waiting"].includes(session?.phase) && now() >= session.expiresAt) {
      const phase = session.phase === "waiting" ? "expired" : session.phase === "application_waiting" ? "application_expired" : "setup_expired";
      session.detachSignal?.(); session.controller.abort(); session.phase = phase; session.deviceCode = ""; session.url = ""; session.qr = "";
    }
    return { ok: true, entryId: session?.entryId || "", phase: session?.phase || "idle", expiresAt: ["waiting", "configuring_browser", "application_waiting"].includes(session?.phase) ? session.expiresAt : null,
      verificationUrl: ["waiting", "configuring_browser", "application_waiting"].includes(session?.phase) ? session.url : "", qrImage: ["waiting", "configuring_browser", "application_waiting"].includes(session?.phase) ? session.qr : "",
      permissionType: session?.permissionType || "user", setup, permissions, retainedScopeCount: session?.retainedScopeCount || 0, requested: session?.requested || [], requestedScopes: session?.exactScopes ? [...session.exactScopes] : [] };
  }
  async function inspect() {
    if (inspecting) return inspecting;
    const actor = actorContext(), revision = sequence;
    const pending = (async () => {
      try {
        const detected = await inspectFeishuSetup(run);
        if (revision !== sequence || !isExpectedActor(actor.key, actor.version)) return;
        setup = detected;
        if (setup.cli === "missing") { permissions = { phase: "cli_missing", items: [] }; return; }
        let associationCheckFailed = false;
        try { await connection.check?.(); } catch { associationCheckFailed = true; }
        if (revision !== sequence || !isExpectedActor(actor.key, actor.version)) return;
        const diagnostics = await Promise.allSettled([
          run(["auth", "status", "--json", ...(reuseAssociation ? [] : ["--verify"])]), run(["auth", "scopes", "--json"]),
        ]);
        const [auth, app] = diagnostics.map(result => result.status === "fulfilled" ? result.value : { failed: true, value: {} });
        if (revision !== sequence || !isExpectedActor(actor.key, actor.version)) return;
        let associated = false;
        try { associated = !associationCheckFailed && (await connection.status()).state === "authenticated"; } catch { /* Keep independently verified CLI scopes visible. */ }
        if (revision !== sequence || !isExpectedActor(actor.key, actor.version)) return;
        currentAppId = !auth.failed && /^cli_[A-Za-z0-9]{6,128}$/.test(auth.value.appId || "") ? auth.value.appId : "";
        permissions = projectFeishuPermissions({ auth, app, associated, reuseAssociation, now: now() });
        if (session?.exactScopes && session.appId && session.appId !== currentAppId && current(session)) { cancel(); return; }
        if (session?.phase === "application_waiting" && current(session)) {
          if (session.appId !== currentAppId) { cancel(); return; }
          const requestedItems = permissions.items.filter(item => session.requested.includes(item.id));
          if (session.exactScopes ? !feishuScopePlan(permissions, session.exactScopes).missingApplicationScopes.length && !feishuScopePlan(permissions, session.exactScopes).unknownScopes.length
            : requestedItems.length && requestedItems.every(item => item.scopeStates.every(scope => scope.appState === "enabled"))) {
            session.phase = "application_ready"; session.url = ""; session.qr = "";
          }
        }
      } catch (error) {
        if (revision === sequence && isExpectedActor(actor.key, actor.version)) permissions = {
          phase: error.code === "feishu_cli_missing" ? "cli_missing" : "unavailable", items: [],
        };
      }
    })().finally(() => { if (inspecting === pending) inspecting = null; });
    inspecting = pending;
    await pending;
  }
  async function requestApplication(ids, signal, exactScopes = null) {
    cancel();
    const item = { actor: actorContext(), requested: ids, exactScopes, qr: "", permissionType: "application", controller: new AbortController(), phase: "starting" };
    item.entryId = randomUUID();
    session = item;
    bindSignal(item, signal);
    try {
      await inspect();
      if (!current(item)) return;
      if (permissions.phase !== "ready" || !currentAppId) { item.phase = "app_permissions_unavailable"; return; }
      const missing = exactScopes ? feishuScopePlan(permissions, exactScopes).missingApplicationScopes
        : permissions.items.filter(entry => ids.includes(entry.id)).flatMap(entry => entry.scopeStates)
          .filter(scope => scope.appState === "not_enabled").map(scope => scope.scope);
      if (!missing.length) { item.phase = "application_ready"; return; }
      item.url = feishuApplicationPermissionUrl(currentAppId, missing);
      if (!item.url) { item.phase = "failed"; return; }
      item.appId = currentAppId;
      item.expiresAt = now() + 5 * 60_000;
      item.phase = "application_waiting";
      // The link remains usable when local QR rendering is unavailable.
      try { const value = await qr(item.url, { signal: item.controller.signal }); if (current(item)) item.qr = value; } catch { /* Link fallback. */ }
    } catch { if (current(item)) item.phase = "app_permissions_unavailable"; }
  }
  async function begin(ids, frozenScopes = null, signal, exactScopes = null) {
    cancel();
    const actor = actorContext();
    const requested = FEISHU_PERMISSIONS.filter(item => ids.includes(item.id));
    const item = { actor, requested: requested.map(entry => entry.id), exactScopes, controller: new AbortController(), phase: "starting" };
    item.entryId = randomUUID();
    session = item;
    bindSignal(item, signal);
    try {
      // CLI 1.0.70 replaces stored scope on login. Preserve only online-verified
      // grants of an already associated current account, never another profile user.
      await connection.check?.(undefined, { signal: item.controller.signal });
      if (!current(item)) return;
      const auth = await run(["auth", "status", "--json", "--verify"], { signal: item.controller.signal });
      if (!current(item)) return;
      if (exactScopes) {
        if (!currentAppId || auth.failed || auth.value.appId !== currentAppId) { item.phase = "application_changed"; return; }
        item.appId = currentAppId;
      }
      const user = auth.value.identities?.user;
      if (auth.failed || !user || ["error", "verify_failed"].includes(user.status)) {
        item.phase = "existing_login_unverified"; return;
      }
      const needsReauthorization = user.status === "missing" || ["expired", "missing"].includes(user.tokenStatus);
      if (!user.openId && !needsReauthorization) { item.phase = "existing_login_unverified"; return; }
      const previousScopes = !needsReauthorization && typeof user?.scope === "string" ? user.scope.split(/\s+/).filter(Boolean) : [];
      const hasLogin = Boolean(user?.openId);
      if (hasLogin && !needsReauthorization) {
        await connection.check?.(undefined, { signal: item.controller.signal });
        if (!current(item)) return;
        if (auth.failed || auth.value.verified !== true || user.verified !== true || user.tokenStatus !== "valid"
          || (await connection.status()).state !== "authenticated") {
          item.phase = "existing_login_unverified"; return;
        }
      }
      if (previousScopes.length > 300 || previousScopes.some(scope => !/^[a-zA-Z0-9_:.-]{1,150}$/.test(scope))) {
        item.phase = "failed"; return;
      }
      // A complete diagnostic catalog must not become a request for unopened
      // application permissions. Recheck the current namespace at consent time.
      const app = await run(["auth", "scopes", "--json"], { signal: item.controller.signal }).catch(() => ({failed:true}));
      if (!current(item)) return;
      const available = app?.value?.userScopes;
      const enabled = !app?.failed && (Array.isArray(available) && available.every(scope => typeof scope === "string" && /^[a-zA-Z0-9_:.-]{1,150}$/.test(scope))
        ? new Set(available) : available === null && app?.value?.count === 0 ? new Set() : null);
      if (!enabled) { item.phase = "app_permissions_unavailable"; return; }
      if (exactScopes && exactScopes.some(scope => !enabled.has(scope))) { item.phase = "needs_app_permission"; return; }
      const requestedScopes = (exactScopes || requested.flatMap(entry => entry.scopes)).filter(scope => enabled.has(scope) && !FEISHU_BATCH_EXCLUDED_SCOPES.includes(scope));
      const scopes = [...new Set([...previousScopes, ...requestedScopes])];
      if (!scopes.length) { item.phase = "needs_app_permission"; return; }
      if (frozenScopes && (scopes.length !== frozenScopes.length || scopes.some(scope => !frozenScopes.includes(scope)))) {
        item.phase = "existing_login_unverified"; return;
      }
      item.scopeSet = scopes;
      item.previousScopes = previousScopes;
      item.retainedScopeCount = previousScopes.length;
      if (!requestedScopes.length) { await inspect(); if (current(item)) item.phase = "needs_app_permission"; return; }
      if (hasLogin && !needsReauthorization && requestedScopes.every(scope => previousScopes.includes(scope))) {
        // Reuse only fresh current-account grants; a QR is not a status check.
        await inspect();
        if (!current(item)) return;
        const selectedItems = permissions.items.filter(entry => item.requested.includes(entry.id));
        const required = (exactScopes || requested.flatMap(entry => entry.scopes)).filter(scope => !FEISHU_BATCH_EXCLUDED_SCOPES.includes(scope));
        const fresh = (exactScopes ? permissions.items : selectedItems).flatMap(entry => entry.scopeStates);
        if (permissions.phase !== "ready" || !required.length || required.some(scope => !fresh.some(entry => entry.scope === scope))) item.phase = "permissions_unavailable";
        else if (required.some(scope => fresh.some(entry => entry.scope === scope && entry.appState === "not_enabled"))) item.phase = "needs_app_permission";
        else item.phase = required.every(scope => fresh.some(entry => entry.scope === scope && entry.appState === "enabled" && entry.userState === "granted"))
          ? "already_authorized" : "permissions_unavailable";
        return;
      }
      onAuthorizationChange(true);
      // Initialization is a short request; only token polling gets a longer deadline.
      const result = await run(["auth", "login", "--scope", scopes.join(" "), "--no-wait", "--json"], { signal: item.controller.signal, timeout: 30_000 });
      if (!current(item)) return;
      const value = result.value;
      if (result.failed || !validFeishuVerificationUrl(value.verification_url) || typeof value.device_code !== "string" || !value.device_code
        || value.device_code.length > 4096 || !Number.isFinite(value.expires_in) || value.expires_in <= 0 || value.expires_in > 900) {
        item.phase = "failed"; return;
      }
      item.deviceCode = value.device_code;
      item.url = value.verification_url;
      item.expiresAt = now() + value.expires_in * 1000;
      try { item.qr = await qr(item.url, { signal: item.controller.signal }); } catch { /* Link fallback. */ }
      if (!current(item)) return;
      if (now() >= item.expiresAt) { item.phase = "expired"; return; }
      item.phase = "waiting";
      void finish(item);
    } catch (error) {
      if (current(item)) item.phase = error.code === "feishu_cli_missing" ? "cli_missing" : "failed";
    } finally {
      if (item.phase !== "waiting") { item.deviceCode = ""; item.url = ""; item.qr = ""; if (session === item) onAuthorizationChange(false); }
    }
  }
  async function finish(item) {
    const deadline = setTimeout(() => { if (current(item)) { item.phase = "expired"; item.controller.abort(); } }, Math.max(1, item.expiresAt - now()));
    deadline.unref?.();
    try {
      const result = await run(["auth", "login", "--device-code", item.deviceCode, "--json"], { signal: item.controller.signal, timeout: Math.min(600_000, item.expiresAt - now()) });
      if (!current(item) || now() >= item.expiresAt) return;
      if (result.value.event !== "authorization_complete" || result.failed &&
        !(result.value.warning?.type === "missing_scope" && Array.isArray(result.value.missing) && result.value.missing.length > 0)) { item.phase = "failed"; return; }
      item.phase = "verifying";
      if (item.exactScopes) {
        const auth = await run(["auth", "status", "--json", "--verify"], { signal: item.controller.signal });
        if (!current(item)) return;
        if (auth.failed || auth.value?.appId !== item.appId) { item.phase = "application_changed"; return; }
      }
      await connection.connect(undefined, { signal: item.controller.signal });
      if (!current(item)) return;
      const state = await connection.status();
      const scopeCheck = await run(["auth", "check", "--scope", item.scopeSet.join(" "), "--json"], { signal: item.controller.signal });
      if (!current(item)) return;
      const missing = feishuMissingScopes(scopeCheck, item.scopeSet);
      const lostPrevious = missing && item.previousScopes.some(scope => missing.includes(scope));
      await inspect();
      if (!current(item)) return;
      item.phase = state.state !== "authenticated" ? "account_blocked"
        : lostPrevious ? "permissions_changed"
        : !missing || scopeCheck.failed && scopeCheck.value.ok !== false ? "permissions_unavailable"
        : permissions.phase !== "ready" ? "permissions_unavailable"
        : (item.exactScopes ? feishuScopePlan(permissions, item.exactScopes).nextAction === "ready"
          : item.requested.every(id => permissions.items.find(entry => entry.id === id)?.state === "granted"))
          && !(result.value.missing?.length) && !missing.length ? "complete" : "partial";
    } catch {
      if (current(item)) item.phase = "failed";
    } finally {
      clearTimeout(deadline);
      if (session === item) onAuthorizationChange(false);
      item.deviceCode = "";
      if (item.phase !== "waiting") { item.url = ""; item.qr = ""; }
    }
  }
  async function startSetup(action, application = {}) {
    cancel();
    onAuthorizationChange(true);
    const item = { actor: actorContext(), controller: new AbortController(), phase: action === "install" ? "installing" : "configuring" };
    item.entryId = randomUUID();
    session = item;
    void (async () => {
      try {
        const detected = await inspectFeishuSetup(run);
        if (!current(item)) return;
        setup = detected;
        if (action === "install") {
          if (detected.cli === "missing") await install({ signal: item.controller.signal });
        } else {
          // Existing-app repair is limited to the same app/profile and an
          // unassociated account; the owning resource verifies the profile ID.
          const repair = action === "configure_existing" && detected.app === "configured"
            && (await connection.status()).state !== "authenticated";
          if (!current(item)) return;
          if (detected.cli !== "installed" || detected.app !== "missing" && !repair) { item.phase = "configuration_blocked"; return; }
          await configure({ ...application, signal: item.controller.signal, onUrl: url => {
            if (current(item) && validFeishuSetupUrl(url)) {
              item.url = url; item.expiresAt = now() + 600_000; item.phase = "configuring_browser";
              void Promise.resolve().then(() => qr(url, { signal: item.controller.signal })).then(value => {
                if (current(item) && item.phase === "configuring_browser" && item.url === url && now() < item.expiresAt) item.qr = value;
              }).catch(() => {}); // The official browser link remains usable if QR rendering fails.
            }
          } });
        }
        if (!current(item)) return;
        item.phase = "idle"; item.url = ""; item.qr = "";
        await inspect();
      } catch (error) {
        if (current(item)) {
          // Official init saves before probing. Re-inspect rather than claiming
          // that credentials were not saved when only the probe failed.
          await inspect();
          if (current(item)) item.phase = error.message === "node_missing" ? "node_missing"
            : setup.app === "configured" ? "configuration_check_failed" : "setup_failed";
        }
      }
      finally { if (item.phase !== "configuring_browser") { item.url = ""; item.qr = ""; } if (session === item) onAuthorizationChange(false); }
    })();
  }
  async function request(input = {}, { signal } = {}) {
    if (signal?.aborted) return { ok: false };
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !["action", "permissions", "scopes", "appId", "appSecret", "entryId"].includes(key))) return { ok: false };
    if ("entryId" in input && (input.action !== "cancel" || typeof input.entryId !== "string" || !/^[a-f0-9-]{36}$/.test(input.entryId))) return { ok: false };
    const existing = input.action === "configure_existing";
    if (existing ? Object.keys(input).some(key => !["action", "appId", "appSecret"].includes(key))
      || typeof input.appId !== "string" || !/^cli_[a-zA-Z0-9]{6,128}$/.test(input.appId)
      || typeof input.appSecret !== "string" || !input.appSecret.trim() || input.appSecret.length > 4096 || /[\r\n\0]/.test(input.appSecret)
      : "appId" in input || "appSecret" in input) return { ok: false };
    if ("scopes" in input && input.action !== "request_scopes") return { ok: false };
    if (input.action === "request_scopes" && Object.keys(input).sort().join(",") !== "action,scopes") return { ok: false };
    const actor = actorContext();
    if (!actor?.key || !isExpectedActor(actor.key, actor.version)) { clear(); return { ok: false }; }
    snapshot();
    if (input.action === "status") return snapshot();
    if (["install", "configure", "configure_existing"].includes(input.action)) {
      if (["starting", "waiting", "verifying", "installing", "configuring", "configuring_browser"].includes(snapshot().phase)) return { ok: false };
      await startSetup(input.action, existing ? { appId: input.appId, appSecret: input.appSecret } : {}); return snapshot();
    }
    if (input.action === "inspect") { await inspect(); return snapshot(); }
    if (input.action === "refresh" && snapshot().phase === "expired") {
      const ids = session.requested, scopes = session.scopeSet;
      await begin(ids, scopes, undefined, session.exactScopes || null); return snapshot();
    }
    if (input.action === "cancel") { if (!input.entryId || input.entryId === session?.entryId) cancel(); return snapshot(); }
    if (input.action === "open" && ["waiting", "configuring_browser", "application_waiting"].includes(session?.phase) && (session.phase === "application_waiting" ? session.url === feishuApplicationPermissionUrl(session.appId, new URL(session.url).searchParams.get("scopes").split(",")) : session.phase === "configuring_browser" ? validFeishuSetupUrl(session.url) : validFeishuVerificationUrl(session.url)) && now() < session.expiresAt) {
      await openExternal?.(session.url); return snapshot();
    }
    if (input.action === "request_scopes") {
      let scopes;
      try { scopes = normalizeFeishuScopes(input.scopes); } catch { return { ok: false }; }
      if (["starting", "waiting", "verifying", "installing", "configuring", "configuring_browser", "application_waiting"].includes(snapshot().phase)) return { ok: false };
      const revision = sequence;
      await inspect();
      if (signal?.aborted || revision !== sequence || !isExpectedActor(actor.key, actor.version)) return { ok: false };
      const plan = feishuScopePlan(permissions, scopes);
      if (["inspect", "unsupported"].includes(plan.nextAction)) return { ...snapshot(), scopePlan: plan };
      if (plan.nextAction === "application") await requestApplication([], signal, scopes);
      else await begin([], null, signal, scopes);
      return { ...snapshot(), scopePlan: feishuScopePlan(permissions, scopes) };
    }
    if (["begin", "application"].includes(input.action) && Array.isArray(input.permissions) && input.permissions.length > 0 && input.permissions.length <= FEISHU_PERMISSIONS.length
      && new Set(input.permissions).size === input.permissions.length && input.permissions.every(id => FEISHU_PERMISSIONS.some(item => item.id === id))) {
      if (["starting", "waiting", "verifying", "installing", "configuring", "configuring_browser"].includes(snapshot().phase)) return { ok: false };
      if (input.action === "application") await requestApplication(input.permissions, signal);
      else await begin(input.permissions, null, signal); return snapshot();
    }
    return { ok: false };
  }
  return { request, clear };
}
