import { permissionsForRole } from "../../src/lib/permissions.js";
import { applyPersonnelGovernanceAuthorization } from "./personnel-governance-authorization.mjs";
import { projectFortressAccountStatus } from "./fortress-account-status.mjs";

export function createFortressSessionProjection({ personnel, departmentGovernance, departmentPath, resolveAuthorizationAssignment, FORTRESS_TICKET_USER_ID_TYPE, ADMIN_FEISHU_USER_IDS, ADMIN_EMPLOYEE_NOS, ADMIN_NICK_NAMES, ADMIN_FULL_NAMES, ADMIN_EMAILS }) {
  function mapFortressUserToSession(ticketIdentity, member) {
    const mainDepartment = (member.DepartmentRef || []).find((department) => department.IsMain) || member.DepartmentRef?.[0];
    const departmentName = mainDepartment?.Name || "";
    const departmentId = mainDepartment?.ID || "";
    const employee = findCatalogEmployeeForFortressMember(member);
    const governanceFields = sessionGovernanceFields(employee);
    const adminResolution = resolveFortressAdminMember(member, ticketIdentity);
    const isAdmin = adminResolution.isAdmin;

    const baseSession = {
      email: member.Mail || "",
      employeeId:
        member.FeishuUserID ||
        member.FeishuUnionID ||
        member.EmployeeNo ||
        ticketIdentity.NickName ||
        ticketIdentity.Username,
      name: member.FullName || member.NickName || ticketIdentity.NickName || "企业用户",
      role: isAdmin ? "admin" : member.Position || employee?.role || "企业用户",
      title: member.Position || employee?.role || "企业用户",
      permissions: permissionsForRole(isAdmin ? "admin" : ""),
      departmentId: departmentId || employee?.departmentId || null,
      department: departmentName || employee?.department || "未映射部门",
      departmentPath: departmentName || (employee ? departmentPath(employee.departmentId).join(" / ") : ""),
      governanceRole: isAdmin ? "平台管理员" : governanceFields.governanceRole,
      managedDepartmentIds: isAdmin ? ["*"] : governanceFields.managedDepartmentIds,
      reviewDepartmentIds: isAdmin ? ["*"] : governanceFields.reviewDepartmentIds,
      identitySource: "fortress-sso-v3",
      feishuUserId: member.FeishuUserID || "",
      feishuUnionId: member.FeishuUnionID || "",
      employeeNo: member.EmployeeNo || "",
      nickName: member.NickName || ticketIdentity.NickName || "",
      userIdType: member.FeishuUserID ? "feishuID" : FORTRESS_TICKET_USER_ID_TYPE,
      adminResolution,
      signedInAt: new Date().toISOString(),
    };
    const session = applyPersonnelGovernanceAuthorization(
      baseSession,
      resolveAuthorizationAssignment(baseSession),
    );
    return {
      accountProjection: projectFortressAccountStatus(member),
      session,
    };
  }

  function sessionGovernanceFields(employee) {
    const rule = employee
      ? departmentGovernance.find((item) => item.ownerUserId === employee.id || (item.adminUserIds || []).includes(employee.id))
      : null;
    return {
      governanceRole: employee?.governanceRole || "",
      managedDepartmentIds: employee?.managedDepartmentIds?.length
        ? employee.managedDepartmentIds
        : rule?.editableDepartmentIds || [],
      reviewDepartmentIds: employee?.reviewDepartmentIds?.length
        ? employee.reviewDepartmentIds
        : rule?.reviewDepartmentIds || [],
    };
  }

  function isFortressAdminMember(member, ticketIdentity) {
    return resolveFortressAdminMember(member, ticketIdentity).isAdmin;
  }

  function resolveFortressAdminMember(member, ticketIdentity) {
    const fields = [
      ["feishuUserId", member.FeishuUserID, ADMIN_FEISHU_USER_IDS],
      ["employeeNo", member.EmployeeNo, ADMIN_EMPLOYEE_NOS],
      ["nickName", member.NickName || ticketIdentity.NickName || ticketIdentity.Username, ADMIN_NICK_NAMES],
      ["fullName", member.FullName, ADMIN_FULL_NAMES],
      ["email", member.Mail, ADMIN_EMAILS],
    ];
    const matchedField = fields.find(([, value, allowlist]) => {
      const normalizedValue = normalizeAdminMatchValue(value);
      return normalizedValue && allowlist.includes(normalizedValue);
    })?.[0] || "";

    return {
      isAdmin: Boolean(matchedField),
      matchedField,
      checkedFields: fields.map(([field]) => field),
    };
  }

  function findCatalogEmployeeForFortressMember(member) {
    const mail = String(member.Mail || "").toLowerCase();
    const employeeNo = String(member.EmployeeNo || "");
    const nickName = String(member.NickName || "").toLowerCase();
    return personnel.find((item) => {
      return (
        (mail && item.email.toLowerCase() === mail) ||
        (employeeNo && item.id === employeeNo) ||
        (nickName && item.email.toLowerCase().startsWith(`${nickName}@`))
      );
    });
  }

  return { mapFortressUserToSession, isFortressAdminMember };
}

export function normalizeAdminMatchValue(value) {
  return (
    String(value || "")
      .trim()
      .replace(/\s+/g, "")
      .toLowerCase()
  );
}
