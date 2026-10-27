
const VALIDATION_TTL_MS = 60_000;

// Authentication adapter only. Business operations remain registered Runtime Tools.
export function createDesktopFeishuCliConnection({ readActor, isExpectedActor, actorContext = () => null, intentStore = null, persistentAssociation = false, run = runFeishuCli, now = () => Date.now(), onDisconnect = () => {}, onCredentialChange = () => {}, onDiagnostic = () => {} }) {
  let association = null;
  let generation = 0;
  let pendingVerification = null;
  let displayBinding = null;
  let verificationReason = "";
  const report = code => { try { onDiagnostic({stage:"association",code}); } catch { /* Presentation only. */ } };
  function centerUnavailable(revision) {
    if (revision !== generation) return;
    const actor = actorContext();
    if (!actor?.key || !isExpectedActor(actor.key,actor.version)) return;
    if (persistentAssociation && retainedProof()) { connectionUnavailable(); report("association_center_unavailable"); return; }
    verificationReason = "feishu_center_identity_unavailable";
    if (association?.key === actor.key && association.version === actor.version && ["authenticated","verification_required","unavailable"].includes(association.projection.state)) association = {...association,
      projection:{...association.projection,state:"verification_required",reasonCode:verificationReason}};
    report("association_center_unavailable");
  }
  function clear() { generation++; association = null; displayBinding = null; verificationReason = ""; onCredentialChange(); }
  function rememberBinding(value) {
    if (displayBinding && (displayBinding.appId !== value.appId || displayBinding.openId !== value.openId)) { generation++; onCredentialChange(); }
    displayBinding = value;
  }
  function wantsRestore() {
    const actor = actorContext();
    return Boolean(intentStore && actor?.key && isExpectedActor(actor.key, actor.version) && intentStore.has(actor.key));
  }
  async function status() {
    if (!association) return { state: wantsRestore() ? "verification_required" : "disconnected", ...(verificationReason ? {reasonCode:verificationReason} : {}) };
    if (!isExpectedActor(association.key, association.version)) { clear(); return { state: "disconnected" }; }
    if (persistentAssociation) return { ...association.projection };
    if (association.projection.state === "authenticated" && association.projection.expiryKnown &&
      Date.parse(association.projection.expiresAt) <= now()) return { ...association.projection, state: "verification_required" };
    return { ...association.projection, state: association.projection.state === "authenticated" &&
      now() - association.checkedAtMs >= VALIDATION_TTL_MS ? "verification_required" : association.projection.state };
  }
  async function verify(id, options = {}) {
    if (!persistentAssociation) return verifyOnce(id, options);
    if (options.signal?.aborted) return;
    if (options.explicit) { generation++; onCredentialChange(); }
    if (pendingVerification?.generation === generation) return pendingVerification.promise;
    const pending = { generation, promise: null };
    pending.promise = verifyOnce(id, options).finally(() => {
      if (pendingVerification === pending) pendingVerification = null;
    });
    pendingVerification = pending;
    return pending.promise;
  }
  async function verifyOnce(_id, { signal, explicit = false } = {}) {
    if (signal?.aborted) return;
    const revision = generation;
    let actor;
    try { actor = await readActor({ signal }); }
    catch { if (!signal?.aborted) centerUnavailable(revision); return; }
    if (signal?.aborted || revision !== generation) return;
    if (!actor || actor.identitySource !== "fortress-sso-v3" || !isExpectedActor(actor.key, actor.version)) {
      report("association_center_session_missing"); clear(); return;
    }
    const previous = association?.key === actor.key && association.version === actor.version ? association : null;
    let projection;
    let verifiedOpenId = "";
    let verifiedAppId = "", verifiedUnionId = "";
    try {
      let auth = await run(["auth", "status", "--json", "--verify"], { signal });
      const initial = auth.identities?.user;
      const initialAppId = auth.appId;
      const renewable = ["valid", "needs_refresh"].includes(initial?.tokenStatus) && ["ready", "needs_refresh"].includes(initial?.status);
      const needsRefresh = renewable && (initial.tokenStatus === "needs_refresh" || initial.status === "needs_refresh" ||
        validDate(initial.expiresAt) && Date.parse(initial.expiresAt) <= now());
      const usable = Boolean(initial?.openId) && (verifiedFeishuUser(auth, now()) || needsRefresh);
      if (!usable) {
        report(officialFeishuLoginDiagnostic(initial));
        // Only an official expired/missing diagnosis requests reauthorization.
        projection = { state: ["expired", "missing"].includes(initial?.tokenStatus) || initial?.status === "missing"
          ? previous?.projection.authenticatedAt ? "expired" : "disconnected" : "unavailable" };
      } else {
        // The official CLI owns refresh and refresh-token storage. This identity
        // probe never calls login/logout or implements a second OAuth lifecycle.
        const info = await run(["api", "GET", "/open-apis/authen/v1/user_info", "--as", "user"], { signal });
        if (needsRefresh) auth = await run(["auth", "status", "--json", "--verify"], { signal });
        const user = auth.identities?.user;
        const sameLogin = Boolean(initial.openId) && user?.openId === initial.openId && auth.appId === initialAppId;
        const matchesLogin = sameLogin && info.ok === true && info.identity === "user" && info.data?.open_id === user.openId;
        if (!matchesLogin || !feishuIdentityMatches(actor, info.data)) projection = { state: "account_blocked" };
        else if (!verifiedFeishuUser(auth, now())) projection = { state: "verification_required" };
        else {
          verifiedOpenId = user.openId;
          verifiedAppId = typeof auth.appId === "string" ? auth.appId : "";
          verifiedUnionId = typeof info.data.union_id === "string" ? info.data.union_id : "";
          const checkedAt = new Date(now()).toISOString();
          projection = { state: "authenticated", authenticatedAt: explicit ? checkedAt : previous?.projection.authenticatedAt || checkedAt,
            checkedAt, verifiedAt: checkedAt, expiryKnown: Boolean(validDate(user.expiresAt)), expiresAt: validDate(user.expiresAt) };
        }
      }
    } catch (error) {
      if (["cli_resources_invalid","cli_resources_unavailable","cli_timeout","cli_unavailable","cli_authorization_required","cli_permission_denied","cli_not_configured","cli_query_failed"].includes(error?.code)) report(error.code);
      projection = { state: {feishu_cli_missing:"not_configured",cli_not_configured:"configuration_required",
        cli_authorization_required:"disconnected",cli_permission_denied:"permission_denied"}[error?.code] || "unavailable" };
    }
    if (projection.state !== "authenticated") projection = { authenticatedAt: previous?.projection.authenticatedAt || "",
      verifiedAt: previous?.projection.verifiedAt || "", checkedAt: new Date(now()).toISOString(), ...projection };
    // Revalidate the server identity after CLI access; a stale local actor cannot attach a new account.
    let current;
    try { current = await readActor({ signal }); }
    catch { if (!signal?.aborted) centerUnavailable(revision); return; }
    if (signal?.aborted || revision !== generation) return;
    if (!current || current.key !== actor.key || current.version !== actor.version ||
      !sameActorIdentity(actor, current) || !isExpectedActor(actor.key, actor.version)) { report("association_actor_changed"); clear(); return; }
    if (persistentAssociation && projection.state === "unavailable" && previous?.verifiedOpenId) {
      association = previous; connectionUnavailable(); return;
    }
    verificationReason = "";
    if (persistentAssociation && projection.state !== "authenticated" && previous?.verifiedOpenId) {
      generation++; onCredentialChange();
    }
    if (explicit && projection.state === "authenticated") intentStore?.set(actor.key, true);
    if (projection.state === "authenticated") rememberBinding({appId:verifiedAppId,openId:verifiedOpenId});
    report({authenticated:"association_verified",verification_required:"association_verification_required",expired:"association_login_expired",
      disconnected:"association_login_missing",account_blocked:"association_account_mismatch",permission_denied:"association_permission_denied",
      not_configured:"association_cli_unavailable",configuration_required:"association_app_unconfigured",unavailable:"association_check_unavailable"}[projection.state] || "association_check_unavailable");
    association = { key: actor.key, version: actor.version, checkedAtMs: now(), projection, verifiedOpenId, verifiedAppId, verifiedUnionId, actorIdentity: { ...actor } };
  }
  function retainedProof() {
    return Boolean(association?.verifiedOpenId && ["authenticated", "unavailable"].includes(association.projection.state));
  }
  function connectionUnavailable(reasonCode = "feishu_association_connection_unavailable") {
    if (retainedProof()) association.projection = { ...association.projection, state: "unavailable", reasonCode };
  }
  function invalidateLogin(state = "expired") {
    generation++;
    if (association) association = { ...association, verifiedOpenId: "", verifiedAppId: "", verifiedUnionId: "",
      projection: { ...association.projection, state, reasonCode: "" } };
    onCredentialChange();
  }
  // Official local metadata detects account changes; it does not verify tokens
  // online or implement renewal. Access-token age never expires an association.
  async function checkLocalLogin({ signal } = {}) {
    const original = association, revision = generation;
    if (!retainedProof() || signal?.aborted) return;
    let auth;
    try { auth = await run(["auth", "status", "--json"], { signal }); }
    catch (error) {
      if (!signal?.aborted && revision === generation && association === original) {
        if (error?.code === "cli_authorization_required") invalidateLogin();
        else connectionUnavailable();
      }
      return;
    }
    if (signal?.aborted || revision !== generation || association !== original || !isExpectedActor(original.key, original.version)) return;
    const user = auth?.identities?.user;
    if (["missing", "expired"].includes(user?.tokenStatus) || user?.status === "missing") { invalidateLogin(); return; }
    if (!user?.openId || !["valid", "needs_refresh"].includes(user.tokenStatus) || !["ready", "needs_refresh"].includes(user.status)) {
      connectionUnavailable(); return;
    }
    if (user.openId !== original.verifiedOpenId || (auth.appId || "") !== original.verifiedAppId) {
      invalidateLogin("verification_required");
      await verify(undefined, { signal });
      return;
    }
    association.projection = { ...association.projection, state: "authenticated", reasonCode: "", checkedAt: new Date(now()).toISOString(),
      expiryKnown: Boolean(validDate(user.expiresAt)), expiresAt: validDate(user.expiresAt) };
  }
  async function check(id, options = {}) {
    if (!association && !wantsRestore()) return;
    if (!persistentAssociation) return verify(id, options);
    await status();
    if (retainedProof()) return checkLocalLogin(options);
    if (!association || association.projection.state === "verification_required" || association.projection.state === "unavailable") return verify(id, options);
  }
  function observeCliResult(response, expectedGeneration) {
    if (!persistentAssociation || !association || expectedGeneration !== generation || !isExpectedActor(association.key, association.version) || (!response?.failed && response?.value?.ok !== false)) return;
    const error = response?.value?.error || {};
    // An operation's RBAC/scope denial does not revoke account identity.
    if (error.type === "authentication" || error.category === "authentication") invalidateLogin();
    else if ((error.type === "execution" || error.category === "execution") &&
      ["cli_timeout", "cli_query_failed", "cli_unavailable"].includes(error.code)) connectionUnavailable();
  }
  async function executePersistentOperation(operation, { signal } = {}) {
    const requestedGeneration = generation, actor = actorContext();
    if (typeof operation !== "function") throw new Error("cli_arguments_invalid");
    if (signal?.aborted) throw Object.assign(new Error("cli_canceled"), { code: "cli_canceled" });
    await check(undefined, { signal });
    if (requestedGeneration !== generation || actor?.key && !isExpectedActor(actor.key, actor.version)) {
      throw Object.assign(new Error("cli_actor_changed"), { code: "cli_actor_changed" });
    }
    if ((await status()).state !== "authenticated" || !retainedProof()) {
      const code = association?.projection.state === "expired" ? "cli_authorization_required" : "cli_verification_unavailable";
      throw Object.assign(new Error(code), { code });
    }
    const original = association, revision = generation;
    const live = () => !signal?.aborted && revision === generation && association === original && retainedProof() &&
      isExpectedActor(original.key, original.version);
    if (!live()) throw Object.assign(new Error("cli_canceled"), { code: "cli_canceled" });
    const account = Object.freeze({ appId: original.verifiedAppId, openId: original.verifiedOpenId, unionId: original.verifiedUnionId });
    let value;
    try { value = await operation({ signal, account }); }
    catch (error) {
      if (live()) {
        if (error?.code === "cli_authorization_required") invalidateLogin();
        else if (["cli_timeout", "cli_query_failed", "cli_unavailable"].includes(error?.code)) connectionUnavailable();
      }
      throw error;
    }
    if (live()) await checkLocalLogin({ signal });
    if (!live()) {
      const code = signal?.aborted ? "cli_canceled" : "cli_actor_changed";
      throw Object.assign(new Error(code), { code });
    }
    return value;
  }
  // Private main-process extension point, never exposed by subsystem IPC.
  // Operations retain current actor/association fences; the product owns recheck cadence.
  async function executeAssociatedOperation(operation, { signal } = {}) {
    if (persistentAssociation) return executePersistentOperation(operation, { signal });
    const requestedGeneration = generation, requestedActor = actorContext();
    if (typeof operation !== "function") throw new Error("cli_arguments_invalid");
    // Refresh only stale/unavailable proof. Never infer authorization from the
    // saved preference, or trigger login/logout from a business read.
    if ((await status()).state !== "authenticated" && (association || wantsRestore())) await verify(undefined,{signal});
    const state = await status();
    if (requestedGeneration !== generation || requestedActor?.key && !isExpectedActor(requestedActor.key,requestedActor.version)) throw new Error("cli_actor_changed");
    if (state.state !== "authenticated") {
      const code = state.reasonCode === "feishu_center_identity_unavailable" ? "cli_center_identity_unavailable"
        : {verification_required:"cli_verification_required",unavailable:"cli_verification_unavailable",expired:"cli_authorization_required",
          account_blocked:"cli_account_mismatch",permission_denied:"cli_permission_denied",not_configured:"cli_unavailable",configuration_required:"cli_not_configured"}[state.state] || "cli_not_connected";
      throw Object.assign(new Error(code),{code});
    }
    const revision = generation, original = association;
    const live = () => !signal?.aborted && revision === generation && association?.verifiedOpenId === original?.verifiedOpenId && association?.verifiedAppId === original?.verifiedAppId &&
      association?.projection.state === "authenticated" && original?.projection.state === "authenticated" && isExpectedActor(original.key, original.version);
    if (!live() || typeof operation !== "function") throw new Error("cli_not_connected");
    const account = Object.freeze({appId:original.verifiedAppId,openId:original.verifiedOpenId,unionId:original.verifiedUnionId});
    const value = await operation({signal,account});
    if (live() && (await status()).state === "verification_required") await verify(undefined,{signal});
    if (!live() || (await status()).state !== "authenticated") {
      const code = revision === generation && isExpectedActor(original.key,original.version) ? "cli_post_verification_unavailable" : "cli_actor_changed";
      throw Object.assign(new Error(code),{code});
    }
    return value;
  }
  return {
    name: "飞书", icon: "users", credentialMode: "device_local_cli", associationOnly: true, renewal: "automatic",
    recheckIntervalMs: persistentAssociation ? undefined : VALIDATION_TTL_MS - 10_000,
    status, connect: (id, options) => verify(id, { ...options, explicit: true }),
    check, observeCliResult,
    // Reading local login metadata permits historical display only; it never
    // authenticates this connection or bypasses the fresh Tool identity checks.
    cacheBinding: async () => {
      const actor = actorContext(), revision = generation;
      if (!actor?.key || !isExpectedActor(actor.key,actor.version) || !wantsRestore()) return null;
      try {
        const auth = await run(["auth","status","--json"]);
        if (revision !== generation || !isExpectedActor(actor.key,actor.version)) return null;
        const value = {appId:auth.appId,openId:auth.identities?.user?.openId};
        if (typeof value.appId !== "string" || !value.appId || typeof value.openId !== "string" || !value.openId) return null;
        rememberBinding(value); return {...value,generation};
      } catch { return null; }
    },
    verifiedCacheBinding: () => association?.projection.state === "authenticated" ?
      {appId:association.verifiedAppId,openId:association.verifiedOpenId} : null,
    disconnect: async () => {
      const actor = actorContext();
      clear();
      if (actor?.key && isExpectedActor(actor.key, actor.version)) { intentStore?.set(actor.key, false); await onDisconnect(actor); }
    }, clear, executeAssociatedOperation, associationGeneration: () => generation,
  };
}

export function verifiedFeishuUser(auth, now = Date.now()) {
  const user = auth?.identities?.user;
  const expiry = validDate(user?.expiresAt);
  return auth?.verified === true && user?.verified === true && user.status === "ready" && user.tokenStatus === "valid" &&
    (!expiry || Date.parse(expiry) > now);
}

export function feishuIdentityMatches(actor, info = {}) {
  if (!info || typeof info !== "object") return false;
  if (actor.feishuUnionId) return Boolean(info.union_id) && actor.feishuUnionId === info.union_id &&
    (!actor.feishuUserId || !info.user_id || actor.feishuUserId === info.user_id);
  if (actor.feishuUserId) return Boolean(info.user_id) && actor.feishuUserId === info.user_id;
  const expected = canonicalEmail(actor.email);
  const actual = canonicalEmail(info.enterprise_email || info.email);
  return Boolean(expected && actual && expected === actual);
}
function sameActorIdentity(left, right) {
  return left.identitySource === right.identitySource && left.feishuUnionId === right.feishuUnionId &&
    left.feishuUserId === right.feishuUserId && canonicalEmail(left.email) === canonicalEmail(right.email);
}
function canonicalEmail(value) { return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? value.trim().toLowerCase() : ""; }
function validDate(value) { return typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : ""; }

export async function runFeishuCli(args, options = {}) {
  const { value, failed } = await runFeishuCliResult(args, options);
  if (failed || value.ok === false) throw new Error("feishu_cli_unavailable");
  return value;
}

export async function feishuCliExecutable() {
  throw Object.assign(new Error("feishu_cli_managed_context_required"), {code:"feishu_cli_missing"});
}

export async function runFeishuCliResult() {
  throw Object.assign(new Error("feishu_cli_managed_context_required"), {code:"feishu_cli_missing"});
}

// Pinned official CLI structured fields only; never parse its identity-bearing message.
export function officialFeishuLoginDiagnostic(user) {
  if (user?.status === "not_configured") return "association_app_unconfigured";
  if (user?.tokenStatus === "expired") return "association_refresh_expired";
  if (user?.status === "missing" && !user.openId) return "association_login_user_unconfigured";
  if (user?.status === "missing" && user.openId && !user.tokenStatus) return "association_login_token_unavailable";
  if (user?.status === "error") return "association_login_status_error";
  return "association_login_unknown";
}
