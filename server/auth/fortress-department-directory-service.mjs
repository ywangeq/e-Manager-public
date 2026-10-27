import { buildFortressDepartmentDirectory } from "./fortress-department-governance.mjs";
import { cleanText } from "./server-support.mjs";
import {
  buildPlatformVirtualDepartmentDirectory,
  mergeDepartmentDirectoryEntries,
  mergeDepartmentOwnerEntries,
} from "../digital-employee-department-directory.mjs";

// These process-local caches contain directory data only. Current-session
// governance is overlaid on every employee-directory read, never cached.
export function createFortressDepartmentDirectoryService({
  fortressCredentials,
  fetchFortressDepartmentTree,
  fetchFortressUsersByIds,
  uniqueFortressMembers,
  buildFortressTopDepartmentOwnerDirectory,
  readGovernanceForSession,
  departments,
  personnel,
  cacheMs,
  nowMs = () => Date.now(),
}) {
  let fortressDepartmentDirectoryCache = null;
  let fortressWorkerDepartmentDirectoryCache = null;

  async function resolveSystemWorkerDepartmentDirectory(session = {}, { allowStale = true } = {}) {
    const now = nowMs();
    if (fortressWorkerDepartmentDirectoryCache?.expiresAt > now) {
      return { ...fortressWorkerDepartmentDirectoryCache.payload, freshness: "fresh" };
    }

    const { appId, appSecret } = fortressCredentials();
    if (appId && appSecret) {
      try {
        const root = await fetchFortressDepartmentTree("0");
        const directory = buildFortressDepartmentDirectory(root);
        const rootEntry = directory.find((item) => item.directoryId === String(root.ID || "0")) || directory[0];
        const topDepartments = directory.filter((item) => item.parentId === rootEntry?.id);
        const virtualDirectory = buildPlatformVirtualDepartmentDirectory({ departments, personnel });
        const generatedAt = new Date(now).toISOString();
        const payload = {
          source: "fortress-v3",
          freshness: "fresh",
          generatedAt,
          departmentIdContract: "fortress-department-path.v1",
          departments: mergeDepartmentDirectoryEntries(virtualDirectory.departments, topDepartments).map(safeWorkerDepartment),
        };
        fortressWorkerDepartmentDirectoryCache = {
          payload,
          expiresAt: now + cacheMs,
        };
        return payload;
      } catch (error) {
        if (allowStale && fortressWorkerDepartmentDirectoryCache?.payload) {
          return { ...fortressWorkerDepartmentDirectoryCache.payload, freshness: "stale" };
        }
        if (session.identitySource === "fortress-sso-v3") throw error;
      }
    }

    if (session.identitySource === "fortress-sso-v3") {
      throw new Error("Fortress department directory is unavailable");
    }
    return {
      source: "demo-catalog",
      freshness: "degraded",
      generatedAt: "",
      departmentIdContract: "demo-department-id.v1",
      departments: departments.filter((department) => department.parentId === "company").map(safeWorkerDepartment),
    };
  }

  function safeWorkerDepartment(department = {}) {
    return {
      id: cleanText(department.id),
      directoryId: cleanText(department.directoryId || department.id),
      name: cleanText(department.name),
      label: cleanText(department.label || department.name),
      parentId: cleanText(department.parentId),
      source: cleanText(department.source || "identity-directory"),
    };
  }

  async function resolveDigitalEmployeeDepartmentDirectory(session) {
    const { appId, appSecret } = fortressCredentials();
    if (!appId || !appSecret) {
      throw new Error("Fortress department directory is not configured");
    }
    const now = nowMs();
    if (!fortressDepartmentDirectoryCache || fortressDepartmentDirectoryCache.expiresAt <= now) {
      const root = await fetchFortressDepartmentTree("0");
      const memberIds = uniqueFortressMembers([root]).map((member) => member.FeishuUserID).filter(Boolean);
      const memberDirectory = await fetchFortressUsersByIds(memberIds, "feishuID");
      const leaderIds = [...new Set(
        [...memberDirectory.values()].map((member) => member.LeaderUserID).filter(Boolean),
      )].filter((leaderId) => !memberDirectory.has(leaderId));
      const leaderDirectory = await fetchFortressUsersByIds(leaderIds, "feishuID");
      const fortressUsers = new Map([...memberDirectory, ...leaderDirectory]);
      fortressDepartmentDirectoryCache = {
        departments: buildFortressDepartmentDirectory(root).filter((department) => department.id !== "0"),
        personnel: buildFortressTopDepartmentOwnerDirectory(root, fortressUsers),
        expiresAt: now + cacheMs,
        generatedAt: new Date(now).toISOString(),
      };
    }
    const virtualDirectory = buildPlatformVirtualDepartmentDirectory({ departments, personnel });
    const directoryDepartments = mergeDepartmentDirectoryEntries(
      virtualDirectory.departments,
      fortressDepartmentDirectoryCache.departments,
    );
    const governance = readGovernanceForSession(session);
    const governanceOwnerCandidates = [
      ...(Array.isArray(governance.addedPeople) ? governance.addedPeople : []),
      session,
    ]
      .map((person) => canonicalDirectoryOwner(person, directoryDepartments))
      .filter(Boolean);
    return {
      source: "fortress-v3",
      generatedAt: fortressDepartmentDirectoryCache.generatedAt,
      departments: directoryDepartments,
      personnel: mergeDepartmentOwnerEntries(
        governanceOwnerCandidates,
        virtualDirectory.personnel,
        fortressDepartmentDirectoryCache.personnel,
      ),
    };
  }

  function canonicalDirectoryOwner(person = {}, departments = []) {
    const role = cleanText(person.governanceRole || person.role);
    const status = cleanText(person.status || "启用");
    if (!["系统管理员", "平台管理员", "部门负责人", "部门管理员", "业务管理员"].includes(role) || status === "停用") {
      return null;
    }
    const id = cleanText(person.id || person.employeeId || person.feishuUserId);
    if (!id) return null;
    const departmentId = canonicalDirectoryDepartmentId(person, departments);
    if (!departmentId) return null;
    return {
      id,
      name: cleanText(person.name || person.displayName || id),
      departmentId,
      role,
      status,
      source: cleanText(person.identitySource || "personnel-governance-mvp"),
    };
  }

  function canonicalDirectoryDepartmentId(person = {}, departments = []) {
    const rawId = String(person.departmentId || "").trim();
    if (departments.some((department) => department.id === rawId)) return rawId;
    const pathKey = normalizedDepartmentPath(person.departmentPath || person.department || person.departmentName);
    const pathMatches = pathKey
      ? departments.filter((department) => normalizedDepartmentPath(department.label) === pathKey)
      : [];
    if (pathMatches.length === 1) return pathMatches[0].id;
    const idMatches = rawId
      ? departments.filter((department) => department.directoryId === rawId || department.id.split("/").includes(rawId))
      : [];
    return idMatches.length === 1 ? idMatches[0].id : "";
  }

  function normalizedDepartmentPath(value) {
    return String(value || "")
      .split(/[\/／>＞]+/)
      .map((part) => part.replace(/\s+/g, "").trim().toLowerCase())
      .filter(Boolean)
      .join("/");
  }

  return { resolveSystemWorkerDepartmentDirectory, resolveDigitalEmployeeDepartmentDirectory };
}
