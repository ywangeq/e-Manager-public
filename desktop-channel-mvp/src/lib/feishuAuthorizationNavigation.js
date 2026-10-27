import { normalizeScopedAuthorizationInput } from "../../shared/feishu-scoped-authorization.mjs";
import { normalizeFeishuAuthorizationInput } from "../../shared/feishu-authorization-operation.mjs";

// Transient local navigation context, never an authorization decision or cache.
export function feishuAuthorizationNavigation(value, actorContextVersion) {
  if (!value || !["actorContextVersion,permissionType,permissions", "actorContextVersion,scopes"].includes(Object.keys(value).sort().join(",")) ||
      !Number.isSafeInteger(value.actorContextVersion) || value.actorContextVersion < 1 ||
      value.actorContextVersion !== actorContextVersion) return null;
  try {
    if ("scopes" in value) return { actorContextVersion, scopes: normalizeScopedAuthorizationInput({action:"request",scopes:value.scopes}).scopes };
    const { permissionType, permissions } = normalizeFeishuAuthorizationInput({
      action: "request", permissionType: value.permissionType, permissions: value.permissions,
    });
    return { actorContextVersion, permissionType, permissions };
  } catch { return null; }
}
