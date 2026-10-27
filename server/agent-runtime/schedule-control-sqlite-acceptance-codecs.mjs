import { SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION, normalizeScheduleBusinessOwnerAcceptanceRevision, SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION_V2, normalizeScheduleBusinessOwnerAcceptanceRevisionV2 } from "./schedule-business-owner-acceptance.mjs";
import { controlError } from "./schedule-control-sqlite-helpers.mjs";

export function rowToBusinessOwnerAcceptance(row) {
  let value;
  try {
    const normalizer = row.acceptance_contract_version === SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION
      ? normalizeScheduleBusinessOwnerAcceptanceRevision
      : row.acceptance_contract_version === SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION_V2
        ? normalizeScheduleBusinessOwnerAcceptanceRevisionV2
        : null;
    if (!normalizer) throw new TypeError("unsupported acceptance contract version");
    value = normalizer(JSON.parse(row.revision_json));
  } catch {
    throw controlError("schedule_control_owner_acceptance_record_invalid");
  }
  const matches = row.tenant_scope === value.candidate.tenantScope &&
    row.employee_id === value.candidate.employeeId && row.schedule_id === value.candidate.scheduleId &&
    row.acceptance_version === value.acceptanceVersion && row.revision_digest === value.revisionDigest &&
    row.decision === value.decision && row.candidate_digest === value.candidate.candidateDigest &&
    row.acceptance_contract_version === value.contractVersion &&
    (!Object.hasOwn(row, "decided_at") || row.decided_at === value.decidedAt);
  if (!matches) throw controlError("schedule_control_owner_acceptance_record_invalid");
  return value;
}
