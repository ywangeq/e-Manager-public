import { createHash } from "node:crypto";
export const SKILL_AUTHORIZATION_SCOPE_CONTRACT = "skill-authorization-scope.v1";

// Publication content is task provenance. Only declared execution authority is
// compared across publications; current governance and Tool checks still apply.
export function skillAuthorizationScope(skills = []) {
  return skills.map(skill => ({
    id: skill.id,
    allowed: skill.runtimeEligibility?.allowed === true,
    executionProfile: skill.runtimeExecutionProfile || null,
  })).sort((a,b) => a.id.localeCompare(b.id));
}

export function employeeSkillAuthorizationDigest(employee, skills = []) {
  const scope = [SKILL_AUTHORIZATION_SCOPE_CONTRACT,employee.version, employee.permissionScope, employee.toolBindings || employee.tools,
    employee.skills, employee.skillIds, employee.mountedSkills, employee.runtimeBinding,
    skillAuthorizationScope(skills)];
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}
