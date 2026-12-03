export const departments = [{ id: "local", name: "本地工作区", parentId: null, source: "local-directory" }];
export const personnel = [{ id: "local-admin", name: "本地管理员", email: "admin@localhost", role: "管理员", departmentId: "local", department: "本地工作区", governanceRole: "平台管理员", managedDepartmentIds: ["*"], reviewDepartmentIds: ["*"], identitySource: "demo-account", status: "启用" }];
export const departmentGovernance = [{ departmentId: "local", ownerUserId: "local-admin", adminUserIds: ["local-admin"], editableDepartmentIds: ["*"], reviewDepartmentIds: ["*"], blockedDepartmentIds: [] }];
export const identityIntegration = {"status": "local-only", "demoSource": "local-directory", "productionSource": "未接入企业身份目录", "recommendedUserKey": "local-account-id", "departmentKey": "departmentId", "loginLookupKey": "email", "loginFields": ["email"], "departmentMapping": "本地管理员仅管理当前安装；企业用户与部门同步需要独立认证适配。", "mappingFlow": []};
export const demoCaseTags = ["demo-case", "remove-before-production"];
export const digitalEmployeeGovernance = {};
export const permissionScopeLabels = {
  platformGovernance: "平台治理",
  ownDepartment: "限所属部门",
  departmentSubtree: "部门及下级",
  crossDepartment: "跨部门授权",
};
export const aiModelLevels = [
  {
    id: "provider_default",
    label: "模型默认",
    description: "Provider 不支持 reasoning.effort 分级时使用；平台不向上游发送推理强度参数。",
  },
  {
    id: "none",
    label: "无推理",
    description: "官方 reasoning.effort=none；仅用于低延迟优先且不需要推理的任务。",
  },
  {
    id: "low",
    label: "轻度",
    description: "官方 reasoning.effort=low；低风险、批量摘要和初筛任务，优先速度与成本。",
  },
  {
    id: "medium",
    label: "中",
    description: "官方 reasoning.effort=medium；常规业务协同、流程编排和结构化归纳。",
  },
  {
    id: "high",
    label: "高",
    description: "官方 reasoning.effort=high；高风险治理、跨系统影响判断和深度复核。",
  },
  {
    id: "xhigh",
    label: "极高",
    description: "官方 reasoning.effort=xhigh；仅用于最复杂的规划、调试、综合和多步权衡。",
  },
  {
    id: "max",
    label: "最高",
    description: "最高推理强度；更快消耗使用额度，提交运行请求前仍需通过模型与配额门禁。",
  },
];
export const aiModelCatalog = [];
export const yewuSkillPackage = {};
export const algorithmSkillClusterIds = [];
export const algorithmDependencySkillIds = [];
export const algorithmReferenceSkillIds = [];
export const algorithmInstallRules = {};
export function employeeModelBinding(modelId, modelLevelId, overrides = {}) { return { modelId, modelLevelId, ...overrides }; }
export function employeePromptGovernance(_profileKey, overrides = {}) { return { ...overrides }; }
export function skillPromptGovernance(_profileKey, overrides = {}) { return { ...overrides }; }
export function yewuSkillSource() { return ""; }
