import path from "node:path";
import { createSessionFoundationRepository } from "../server/agent-runtime/session-foundation-repository.mjs";
import { createMemorySessionFoundationStore } from "../server/agent-runtime/session-foundation-store.mjs";
import { createSessionRouteAuthority } from "../server/agent-runtime/session-route.mjs";
import {
  createCompactionCheckpointRepository,
  createMemoryCompactionCheckpointStore,
} from "../server/agent-runtime/compaction-checkpoint-repository.mjs";

function createChatSessionFoundationFixture({ keyByte = 0x61 } = {}) {
  const routeAuthority = createSessionRouteAuthority({ routeDigestKey: Buffer.alloc(32, keyByte) });
  const sessionRepository = createSessionFoundationRepository({
    policy: {
      idle: { evaluate: () => ({ reset: false }) },
      reset: { authorize: () => true },
      retention: { authorizeDelete: () => true },
      limits: { maxEntriesPerSession: 5_000, maxEntryBytes: 64 * 1024, maxCasRetries: 50 },
    },
    routeVerifier: routeAuthority.verify,
    store: createMemorySessionFoundationStore(),
  });
  const checkpointRepository = createCompactionCheckpointRepository({
    sessionRepository,
    store: createMemoryCompactionCheckpointStore(),
  });
  function createSessionRoute(dimensions = {}) {
    return routeAuthority.create({
      ...dimensions,
      centerInstanceId: "center-test",
      tenantScope: "tenant-test",
    });
  }
  function resolveSessionRoute({ channelId = "management_console", employeeId = "", session = {}, sessionKey = "" } = {}) {
    return createSessionRoute({
      actorIssuer: String(session.identitySource || session.authorization?.identitySource || "test-directory"),
      actorSubjectId: String(session.employeeId || session.email || "test-actor"),
      employeeId,
      channelId,
      accountId: channelId,
      conversationType: "direct",
      conversationId: sessionKey || `test:${channelId}:${employeeId}`,
    });
  }
  return { checkpointRepository, createSessionRoute, resolveSessionRoute, routeAuthority, sessionRepository };
}

function createAuthServerSessionFoundationEnvironment({ databasePath, keyByte = 0x61 } = {}) {
  if (!databasePath) throw new TypeError("auth server session foundation test databasePath is required");
  return {
    DIGITAL_WORKFORCE_DATA_DIR: path.dirname(databasePath),
    HR_TRAINING_SERVICE_API_KEY: "auth-server-fixture-test-only",
    SESSION_FOUNDATION_CENTER_INSTANCE_ID: "center-test",
    SESSION_FOUNDATION_DATABASE_PATH: databasePath,
    SESSION_FOUNDATION_ENCRYPTION_KEY: Buffer.alloc(32, keyByte).toString("base64"),
    SESSION_FOUNDATION_POLICY_JSON: JSON.stringify({
      contractVersion: "session-foundation-policy.v1",
      idle: { resetAfterMs: 7 * 24 * 60 * 60 * 1000 },
      reset: { allowedModes: ["automatic", "explicit"] },
      retention: { allowedDeleteModes: ["explicit", "retention"] },
      limits: { maxEntriesPerSession: 5000, maxEntryBytes: 64 * 1024, maxCasRetries: 50 },
    }),
    SESSION_FOUNDATION_STORE_MODE: "sqlite",
    SESSION_FOUNDATION_TENANT_SCOPE: "tenant-test",
    SESSION_ROUTE_DIGEST_KEY: Buffer.alloc(32, keyByte + 1).toString("base64"),
  };
}

export { createAuthServerSessionFoundationEnvironment, createChatSessionFoundationFixture };
