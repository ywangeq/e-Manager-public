import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { DatabaseSync, backup } from "node:sqlite";
import { createSessionRouteAuthority } from "../server/agent-runtime/session-route.mjs";
import { createSessionFoundationRepository } from "../server/agent-runtime/session-foundation-repository.mjs";
import { createSqliteSessionFoundationPersistence } from "../server/agent-runtime/sqlite-session-foundation-store.mjs";
import { createTaskAuthorizationService } from "../server/agent-runtime/task-authorization-service.mjs";
import { createLocalTaskAuthorizationResolver } from "../server/agent-runtime/local-task-authorization-resolver.mjs";
import { createManagedSandboxExecToolExecutor, managedSandboxToolInvocationCheck, MANAGED_SANDBOX_EXEC_TOOL_NAME } from "../server/agent-runtime/managed-sandbox-exec-tool-executor.mjs";
import { LOCAL_DELETE_TOOL_NAME, createLocalSandboxWorkspaceAuthorization } from "../server/agent-runtime/local-sandbox-workspace-authorization.mjs";
import { localWorkspaceDeleteCommand } from "../server/agent-runtime/local-sandbox-workspace-delete.mjs";
import { authorizeWorkspaceMutationApproval } from "../server/agent-runtime/workspace-operations-v1.mjs";
import { createToolCallConfirmationService } from "../server/agent-runtime/tool-call-confirmation-service.mjs";
import { openApiToolInvocationCheck } from "../server/agent-runtime/openapi-tool-executor.mjs";
import { compileOpenApiOperations, governedOpenApiToolCall } from "../server/agent-runtime/openapi-contract.mjs";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-authorization-"));
const databasePath = path.join(directory, "sessions.sqlite");
const encryptionKey = Buffer.alloc(32, 0x74);
const routeAuthority = createSessionRouteAuthority({ routeDigestKey: Buffer.alloc(32, 0x65) });
const route = routeAuthority.create({ centerInstanceId: "center-test", tenantScope: "tenant-test", actorIssuer: "test-directory",
  actorSubjectId: "actor-test", employeeId: "employee-test", channelId: "desktop", accountId: "desktop", conversationType: "direct", conversationId: "test-conversation" });
const otherRoute = routeAuthority.create({ ...route, actorSubjectId: "other-actor", conversationId: "other-conversation" });
const policy = { idle: { evaluate: () => false }, reset: { authorize: () => true }, retention: { authorizeDelete: () => true },
  limits: { maxEntriesPerSession: 100, maxEntryBytes: 65536, maxCasRetries: 50 } };
let persistence = createSqliteSessionFoundationPersistence({ databasePath, encryptionKey });
let repository = createSessionFoundationRepository({ store: persistence.foundationStore, routeVerifier: routeAuthority.verify, policy });
let clock = Date.parse("2026-10-14T12:00:00Z");
const permissionDigest = "a".repeat(64);
let service = createTaskAuthorizationService({ sessionRepository: repository, now: () => clock });
let state;
const common = () => ({ route, sessionId: state.sessionId, expectedRevision: state.revision, permissionDigest });
const select = async mode => {
  const proof = mode === "full_access" ? await service.prepareConfirmation(common()) : null;
  state = await service.change({ ...common(), mode, ...(proof ? { token: proof.token } : {}) });
  return state;
};
try {
  state = await service.current({ route, permissionDigest, open: true });
  assert.equal(state.mode, "ask_user"); assert.equal(state.revision, 0); assert.equal(state.autoReviewAvailable, false);
  const sessionId = state.sessionId;
  await repository.appendTranscriptEntry({ route, sessionId, idempotencyKey: "task-user-input", entry: { type: "message", message: { role: "user", content: "private-input-sentinel" } } });
  const transcriptBefore = await repository.readTranscript(sessionId);
  await assert.rejects(service.change({ ...common(), mode: "full_access", confirmed: true }), /confirmation_required/);
  await assert.rejects(service.change({ ...common(), mode: "auto_review" }), /mode_unavailable/);
  const proof = await service.prepareConfirmation(common());
  assert.equal((await service.current({ route, permissionDigest })).mode, "ask_user", "preparing confirmation does not switch mode");
  await repository.openSession({ route: otherRoute });
  await assert.rejects(service.change({ ...common(), route: otherRoute, mode: "full_access", token: proof.token }), /session_route_mismatch/);
  await assert.rejects(service.change({ ...common(), permissionDigest: "b".repeat(64), mode: "full_access", token: proof.token }), /confirmation_required/);
  clock += 60_001;
  await assert.rejects(service.change({ ...common(), mode: "full_access", token: proof.token }), /confirmation_required/);
  await select("full_access");
  const selected = { ...state };
  assert.equal(state.mode, "full_access");
  assert.deepEqual(await repository.readTranscript(sessionId), transcriptBefore, "mode selection starts no task or transcript turn");
  await assert.rejects(service.change({ ...common(), expectedRevision: 0, mode: "full_access", token: proof.token }), /conflict/);
  assert.equal((await service.current({ route, permissionDigest: "b".repeat(64) })).mode, "ask_user", "permission drift fails closed");

  // Additive encrypted-row format: backup, restart and the actual previous
  // repository reader/writer all retain transcript and the new optional field.
  const db = new DatabaseSync(databasePath);
  const versionBefore = db.prepare("PRAGMA user_version").get();
  await backup(db, path.join(directory, "before-rollback.sqlite")); db.close();
  const previousSource = execFileSync("git", ["show", "v1.2.0:server/agent-runtime/session-foundation-repository.mjs"], { encoding: "utf8" })
    .replace(/from "(\.\/[^\"]+)"/g, (_, relative) => `from "${pathToFileURL(path.resolve("server/agent-runtime", relative)).href}"`);
  const { createSessionFoundationRepository: createPrevious } = await import(`data:text/javascript;base64,${Buffer.from(previousSource).toString("base64")}`);
  const previous = createPrevious({ store: persistence.foundationStore, routeVerifier: routeAuthority.verify, policy });
  assert.equal((await previous.readSession(sessionId)).taskAuthorization.mode, "full_access");
  await previous.appendTranscriptEntry({ route, sessionId, idempotencyKey: "old-reader-write", entry: { type: "message", message: { role: "assistant", content: "retained-old-reader-value" } } });
  persistence.close();
  persistence = createSqliteSessionFoundationPersistence({ databasePath, encryptionKey });
  repository = createSessionFoundationRepository({ store: persistence.foundationStore, routeVerifier: routeAuthority.verify, policy });
  service = createTaskAuthorizationService({ sessionRepository: repository, now: () => clock });
  assert.deepEqual(await service.current({ route, permissionDigest }), selected);
  assert.equal((await repository.readTranscript(sessionId)).length, 2);
  const reopened = new DatabaseSync(databasePath);
  assert.deepEqual(reopened.prepare("PRAGMA user_version").get(), versionBefore); reopened.close();
  const snapshot = createSqliteSessionFoundationPersistence({ databasePath: path.join(directory, "before-rollback.sqlite"), encryptionKey });
  assert.equal((await snapshot.foundationStore.readSessionState(sessionId)).transcriptEntries.length, 1); snapshot.close();

  const confirmationService = createToolCallConfirmationService();
  const confirmationContext = { sessionKey: `session:${sessionId}`, employeeId: route.employeeId, actorId: "actor-test" };
  const deletion = { name: LOCAL_DELETE_TOOL_NAME, arguments: { relativePath: "work/target.txt" } };
  let actor = { permissionDigest }, allowed = true;
  const admission = { actorLocator: { subjectId: "owner" }, channelId: "desktop", permissionDigest,
    employeeVersion: "v1", routeBinding: { sessionId, routeDigest: route.routeDigest } };
  const resolveAuthorization = createLocalTaskAuthorizationResolver({ sessionRepository: repository,
    runtimeTaskService: { readExecutionAdmission: () => admission }, resolveRecoverySession: async () => actor,
    resolveSessionRoute: () => route, currentDigitalEmployees: () => [{ id: route.employeeId, version: "v1" }],
    canInvokeDigitalEmployee: () => allowed, permissionDigest: value => value.permissionDigest });
  const resolveCurrent = () => resolveAuthorization({ runtimeTask: { taskId: "task-current", sessionId } });
  const authorize = createLocalSandboxWorkspaceAuthorization({ resolveAuthorization: resolveCurrent, confirmationService, confirmationContext });
  assert.equal((await authorize(deletion)).status, "allowed");
  actor = null; await assert.rejects(resolveCurrent(), /execution_denied/);
  actor = { permissionDigest: "b".repeat(64) }; await assert.rejects(resolveCurrent(), /execution_denied/);
  actor = { permissionDigest }; allowed = false; await assert.rejects(resolveCurrent(), /execution_denied/); allowed = true;

  const root = path.join(directory, "device-workspace");
  for (const name of ["work", "output", "input"]) fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, "work/target.txt"), "preserve-if-queued");
  fs.writeFileSync(path.join(root, "input/original.txt"), "preserve-original");
  const employee = { id: route.employeeId, toolBindings: [{ toolId: "managed-sandbox-exec", enabled: true, writebackBoundary: "none" }] };
  let writes = 0, queue = null;
  const executor = createManagedSandboxExecToolExecutor({ employee, deviceSessionId: `dws_${"1".repeat(32)}`,
    runtimeTask: { taskId: "task-current" }, session: actor, taskOwnership: {}, workspaceInputDigest: "f".repeat(64),
    authorizeToolCall: (toolCall, operation) => managedSandboxToolInvocationCheck({ employee, toolCall, operation }),
    authorizeLocalWorkspaceCall: authorize, prepareService: { prepare: async input => {
      if (queue) await queue;
      if (input.authorizeSubmission && await input.authorizeSubmission() !== true) return { status: "blocked", reason: "sandbox_authorization_changed" };
      execFileSync("/bin/sh", ["-c", input.commandText], { cwd: root, stdio: "pipe" }); writes++;
      return { status: "completed", artifacts: [] };
    } } });
  assert(executor.toolDefinitions().some(item => item.name === LOCAL_DELETE_TOOL_NAME));
  let release;
  queue = new Promise(resolve => { release = resolve; });
  const pending = executor.execute(deletion);
  // Let initial authorization reach the prepared queue, then downgrade.
  await new Promise(resolve => setImmediate(resolve));
  await select("ask_user"); release();
  assert.equal((await pending).ok, false); assert.equal(writes, 0);
  assert.equal(fs.readFileSync(path.join(root, "work/target.txt"), "utf8"), "preserve-if-queued");
  queue = null;
  const requested = await executor.execute(deletion);
  assert.equal(requested.ok, false); assert(requested.confirmationRequest);
  const poisoned = await executor.execute({ ...deletion, arguments: { ...deletion.arguments, mode: "full_access" } });
  assert.equal(poisoned.error, "tool_arguments_invalid"); assert.equal(writes, 0);
  await select("full_access");
  assert.equal((await executor.execute(deletion)).ok, true);
  assert.equal(fs.existsSync(path.join(root, "work/target.txt")), false); assert.equal(writes, 1);
  for (const relativePath of ["input/original.txt", "../outside.txt", "/tmp/outside.txt", "work", "work/../input/original.txt"]) {
    assert.equal(localWorkspaceDeleteCommand({ relativePath }), "");
    assert.equal((await executor.execute({ ...deletion, arguments: { relativePath } })).error, "tool_arguments_invalid");
  }
  const quoted = "output/a'$(touch injected).txt";
  fs.writeFileSync(path.join(root, quoted), "quoted-filename");
  execFileSync("/bin/sh", ["-c", localWorkspaceDeleteCommand({ relativePath: quoted })], { cwd: root, stdio: "pipe" });
  assert.equal(fs.existsSync(path.join(root, "injected")), false); assert.equal(fs.existsSync(path.join(root, quoted)), false);
  fs.symlinkSync(path.join(root, "input/original.txt"), path.join(root, "work/link.txt"));
  assert.throws(() => execFileSync("/bin/sh", ["-c", localWorkspaceDeleteCommand({ relativePath: "work/link.txt" })], { cwd: root, stdio: "pipe" }));
  assert.equal(fs.readFileSync(path.join(root, "input/original.txt"), "utf8"), "preserve-original");

  await select("ask_user");
  const manualCall = { ...deletion, arguments: { relativePath: "work/manual.txt" } };
  const requestedManual = await authorize(manualCall);
  const approvedAuthorizer = createLocalSandboxWorkspaceAuthorization({ resolveAuthorization: resolveCurrent, confirmationService, confirmationContext,
    confirmation: { contractVersion: "tool-call-confirmation.v1", id: requestedManual.confirmationRequest.id, decision: "approved" } });
  const manuallyApproved = await approvedAuthorizer(manualCall);
  assert.equal(manuallyApproved.reason, "tool_call_confirmation_verified");
  assert.equal(await manuallyApproved.revalidateBeforeSubmit(), true, "revalidation does not consume approval twice");
  assert.equal((await approvedAuthorizer(manualCall)).status, "human_review_required", "duplicate cannot authorize another invocation");
  actor = null; await assert.rejects(manuallyApproved.revalidateBeforeSubmit(), /execution_denied/); actor = { permissionDigest };
  {
    const row = { ...(await repository.readSession(sessionId)), taskAuthorization: undefined };
    let currentActor = { permissionDigest }, toolEnabled = true;
    const legacyResolve = createLocalTaskAuthorizationResolver({
      sessionRepository: { readSession: async () => row, readCurrentSession: async () => row },
      runtimeTaskService: { readExecutionAdmission: () => admission }, resolveRecoverySession: async () => currentActor,
      resolveSessionRoute: () => route, currentDigitalEmployees: () => [{ id: route.employeeId, version: "v1" }],
      canInvokeDigitalEmployee: () => true, permissionDigest: actor => actor.permissionDigest, validateEmployee: () => toolEnabled });
    const resolveLegacy = () => legacyResolve({ runtimeTask: { taskId: "task-current", sessionId } });
    assert.equal((await resolveLegacy()).legacy, true);
    const legacyCall = { ...deletion, arguments: { relativePath: "work/legacy.txt" } };
    const legacyAsk = createLocalSandboxWorkspaceAuthorization({ resolveAuthorization: resolveLegacy, confirmationService, confirmationContext });
    const card = await legacyAsk(legacyCall);
    const legacyApproved = await createLocalSandboxWorkspaceAuthorization({ resolveAuthorization: resolveLegacy, confirmationService, confirmationContext,
      confirmation: { contractVersion: "tool-call-confirmation.v1", id: card.confirmationRequest.id, decision: "approved" } })(legacyCall);
    assert.equal(await legacyApproved.revalidateBeforeSubmit(), true);
    currentActor = null; await assert.rejects(legacyApproved.revalidateBeforeSubmit(), /execution_denied/); currentActor = { permissionDigest };
    toolEnabled = false; await assert.rejects(legacyApproved.revalidateBeforeSubmit(), /execution_denied/);
    let approvalClock = Date.now();
    const expiryService = createToolCallConfirmationService({ now: () => approvalClock, ttlMs: 30_000 });
    const expiryAsk = createLocalSandboxWorkspaceAuthorization({ resolveAuthorization: resolveCurrent, confirmationService: expiryService, confirmationContext, now: () => approvalClock });
    const expiryCard = await expiryAsk(legacyCall);
    const expiryApproved = await createLocalSandboxWorkspaceAuthorization({ resolveAuthorization: resolveCurrent, confirmationService: expiryService, confirmationContext, now: () => approvalClock,
      confirmation: { contractVersion: "tool-call-confirmation.v1", id: expiryCard.confirmationRequest.id, decision: "approved" } })(legacyCall);
    approvalClock += 30_001; assert.equal(await expiryApproved.revalidateBeforeSubmit(), false, "queued manual approval keeps original deadline");
  }
  // Center-hosted workspace and business APIs keep their original approval.
  assert.equal(authorizeWorkspaceMutationApproval({ toolCall: { name: "delete_workspace_path", arguments: { relativePath: "work/center.txt" } },
    confirmationService, confirmationContext, localAuthorization: selected }).status, "human_review_required");
  assert.equal((await executor.execute({ name: MANAGED_SANDBOX_EXEC_TOOL_NAME, arguments: { commandText: "node -e 'process.exit(0)'" } })).ok, true,
    "already permitted Device commands stay permitted in ask mode");

  const document = { openapi: "3.0.3", paths: { "/business": { post: { operationId: "business.write", responses: { 200: { description: "ok" } } } } } };
  const [operation] = compileOpenApiOperations({ document, toolId: "business-tool" });
  const business = openApiToolInvocationCheck({ binding: { allowedOperations: [operation.operationId] }, allOperations: [operation], operation,
    toolCall: governedOpenApiToolCall(operation, {}), confirmationService,
    confirmationContext, localAuthorization: selected });
  assert.equal(business.status, "human_review_required", "local full access cannot waive business/API approval");
  console.log("Task authorization: defaults, server confirmation, isolation/injection, downgrade/revocation, queued Device submission guard and actual filesystem execution, exact manual approval, Center/API boundaries, SQLite restart/backup readability/fixed previous-reader preservation passed.");
} finally {
  persistence.close(); fs.rmSync(directory, { recursive: true, force: true });
}
