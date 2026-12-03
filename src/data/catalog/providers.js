export const aiProviderCredentials = [];
export const aiProviderWorkerPools = [];
export const aiProviderRoutes = [];
export function buildProviderConnections({
  credentials = aiProviderCredentials,
  routes = aiProviderRoutes,
  workerPools = aiProviderWorkerPools,
} = {}) {
  const credentialById = new Map(credentials.map((credential) => [credential.id, credential]));
  const workerPoolById = new Map(workerPools.map((workerPool) => [workerPool.id, workerPool]));
  return routes.map((route) => {
    const credential = credentialById.get(route.credentialId) || {};
    const workerPool = workerPoolById.get(route.workerPoolId) || null;
    return {
      ...route,
      credentialId: credential.id || route.credentialId || "",
      credentialName: credential.name || "未绑定凭证",
      credentialType: credential.credentialType || "",
      departmentId: credential.departmentId || workerPool?.ownerDepartmentId || "digital-office",
      maskedSecret: credential.maskedSecret || "待接入",
      visibleToRoles: credential.visibleToRoles || ["admin"],
      credentialStatus: credential.status || "missing_server_secret",
      leaseStatus: credential.status === "planned" ? "planned" : "missing_server_secret",
      expiresAt: credential.expiresAt || "待配置",
      lastUsedAt: credential.lastUsedAt || route.lastCheckedAt || "暂未使用",
      workerPool,
    };
  });
}
export const aiProviderConnections = [];
