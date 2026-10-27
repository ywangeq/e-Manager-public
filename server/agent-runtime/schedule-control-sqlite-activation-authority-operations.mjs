import { SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3 } from "./schedule-activation-snapshot.mjs";
import { normalizeIdentity } from "./schedule-control-sqlite-operation-support.mjs";
import { controlError, canonicalTimestamp } from "./schedule-control-sqlite-helpers.mjs";
import { SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION_V2, projectScheduleBusinessOwnerAcceptanceProofV2 } from "./schedule-business-owner-acceptance.mjs";
import { isDeepStrictEqual } from "node:util";
import { normalizeScheduleResultProcessingAuthority } from "./schedule-result-processing-contract.mjs";
import { normalizeScheduleTaskExecutionDefinitionV2, normalizeScheduleAgentTaskDefinition } from "./schedule-task-execution-definition.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createScheduleControlSqliteActivationAuthority({ readBusinessOwnerAcceptanceHeadRow, requireBusinessOwnerAcceptanceHeadRevision, resolveProcessingAuthority, resolveTaskExecutionDefinition, resolveAgentActivationAuthority }) {

  function requireCurrentActivationGovernance(snapshot, evaluatedAt, initialActivation = false) {
    if (snapshot.contractVersion === SCHEDULE_ACTIVATION_SNAPSHOT_CONTRACT_VERSION_V3) {
      return requireCurrentAgentActivationGovernance(snapshot, evaluatedAt, initialActivation);
    }
    const identity = normalizeIdentity(snapshot);
    const head = readBusinessOwnerAcceptanceHeadRow(identity);
    if (!head) throw controlError("schedule_control_activation_owner_acceptance_required");
    const acceptance = requireBusinessOwnerAcceptanceHeadRevision(identity, head);
    if (acceptance.contractVersion !== SCHEDULE_BUSINESS_OWNER_ACCEPTANCE_CONTRACT_VERSION_V2 ||
      acceptance.decision !== "accepted") {
      throw controlError("schedule_control_activation_owner_acceptance_v2_required");
    }
    let proof;
    try {
      proof = projectScheduleBusinessOwnerAcceptanceProofV2({
        acceptance,
        currentCandidate: acceptance.candidate,
        evaluatedAt,
      });
    } catch {
      throw controlError("schedule_control_activation_owner_acceptance_not_current");
    }
    if (!isDeepStrictEqual(proof, snapshot.approval)) {
      throw controlError("schedule_control_activation_owner_acceptance_proof_mismatch");
    }

    let resolution;
    try {
      resolution = resolveProcessingAuthority({
        tenantScope: identity.tenantScope,
        processingAuthorityDigest: snapshot.processingAuthorityDigest,
      });
    } catch {
      throw controlError("schedule_control_activation_processing_authority_unavailable");
    }
    const expectedResolutionFields = [
      "alertContract", "authority", "contractVersion", "resultContract", "retentionDefinition",
    ];
    if (!resolution || resolution instanceof Promise ||
      !isDeepStrictEqual(Object.keys(resolution).sort(), expectedResolutionFields)) {
      throw controlError("schedule_control_activation_processing_authority_invalid");
    }
    let authority;
    try {
      if (resolution.contractVersion !== "schedule-result-processing-resolution.v1") {
        throw new TypeError("processing resolution version invalid");
      }
      authority = normalizeScheduleResultProcessingAuthority(resolution.authority, {
        resultContract: resolution.resultContract,
        alertContract: resolution.alertContract,
        retentionDefinition: resolution.retentionDefinition,
      });
    } catch {
      throw controlError("schedule_control_activation_processing_authority_invalid");
    }
    if (authority.resultContractDigest !== snapshot.resultContractDigest ||
      authority.alertContractDigest !== snapshot.alertContractDigest ||
      authority.retentionDefinitionDigest !== snapshot.retentionDefinitionDigest ||
      authority.processingAuthorityDigest !== snapshot.processingAuthorityDigest) {
      throw controlError("schedule_control_activation_processing_authority_mismatch");
    }

    let taskResolution;
    try {
      taskResolution = resolveTaskExecutionDefinition({
        tenantScope: identity.tenantScope,
        taskDefinitionId: snapshot.taskDefinitionId,
        executionContractDigest: snapshot.executionContractDigest,
      });
    } catch {
      throw controlError("schedule_control_activation_task_definition_unavailable");
    }
    const expectedTaskResolutionFields = [
      "contractVersion", "definition", "executionContractDigest", "payloadBoundary", "publishedAt",
    ];
    if (!taskResolution || typeof taskResolution !== "object" || Array.isArray(taskResolution) ||
      taskResolution instanceof Promise ||
      !isDeepStrictEqual(Object.keys(taskResolution).sort(), expectedTaskResolutionFields)) {
      throw controlError("schedule_control_activation_task_definition_invalid");
    }
    let taskDefinition;
    let taskDefinitionPublishedAt;
    try {
      if (taskResolution.contractVersion !== "schedule-task-execution-definition-resolution.v1" ||
        taskResolution.payloadBoundary !== "internal_only") {
        throw new TypeError("task definition resolution boundary invalid");
      }
      taskDefinition = normalizeScheduleTaskExecutionDefinitionV2(taskResolution.definition);
      taskDefinitionPublishedAt = canonicalTimestamp(taskResolution.publishedAt, "taskDefinitionPublishedAt");
    } catch {
      throw controlError("schedule_control_activation_task_definition_invalid");
    }
    if (taskResolution.executionContractDigest !== snapshot.executionContractDigest ||
      taskDefinition.taskDefinitionId !== snapshot.taskDefinitionId ||
      taskDefinition.resultContractDigest !== snapshot.resultContractDigest ||
      taskDefinitionPublishedAt > evaluatedAt) {
      throw controlError("schedule_control_activation_task_definition_mismatch");
    }
  }

  function requireCurrentAgentActivationGovernance(snapshot, evaluatedAt, initialActivation) {
    let resolution;
    let authority;
    try {
      resolution = resolveTaskExecutionDefinition({
        tenantScope: snapshot.tenantScope,
        taskDefinitionId: snapshot.taskDefinitionId,
        executionContractDigest: snapshot.executionContractDigest,
      });
      if (resolution?.contractVersion !== "schedule-task-execution-definition-resolution.v1" ||
        resolution.payloadBoundary !== "internal_only" || resolution instanceof Promise) throw new Error();
      const definition = normalizeScheduleAgentTaskDefinition(resolution.definition);
      if (resolution.executionContractDigest !== snapshot.executionContractDigest ||
        definition.taskDefinitionId !== snapshot.taskDefinitionId ||
        definition.taskDefinitionVersion !== snapshot.taskDefinitionVersion ||
        definition.resultContractDigest !== snapshot.resultContractDigest ||
        canonicalTimestamp(resolution.publishedAt, "publishedAt") > evaluatedAt) throw new Error();
      // Trusted composition resolves current administrator/owner, employee, model and
      // mounted immutable policies. No caller-supplied approval flag grants authority.
      authority = resolveAgentActivationAuthority({
        tenantScope: snapshot.tenantScope, employeeId: snapshot.employeeId,
        scheduleId: snapshot.scheduleId, actor: snapshot.actor,
        owner: snapshot.owner, scheduleScope: snapshot.scheduleScope,
        definition, evaluatedAt, initialActivation,
      });
    } catch {
      throw controlError("schedule_control_agent_activation_authority_unavailable");
    }
    const expected = {
      contractVersion: "schedule-agent-activation-authority.v1",
      actor: snapshot.actor, owner: snapshot.owner, scheduleScope: snapshot.scheduleScope,
      employeeVersion: snapshot.employeeVersion, taskModelBinding: snapshot.taskModelBinding,
      skillPolicyDigest: snapshot.skillPolicyDigest, toolPolicyDigest: snapshot.toolPolicyDigest,
    };
    const actual = initialActivation ? authority : {
      contractVersion: authority?.contractVersion, actor: authority?.actor, owner: authority?.owner, scheduleScope: authority?.scheduleScope,
    };
    if (!initialActivation) for (const field of ["employeeVersion", "taskModelBinding", "skillPolicyDigest", "toolPolicyDigest"]) delete expected[field];
    if (!isDeepStrictEqual(actual, expected)) {
      throw controlError("schedule_control_agent_activation_authority_mismatch");
    }
  }

  return { requireCurrentActivationGovernance, requireCurrentAgentActivationGovernance };
}
