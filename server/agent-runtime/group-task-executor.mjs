import { safeGroupExecutionErrorCode } from "./group-execution-errors.mjs";
import { open, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { assembleDigitalEmployeeDependencyContext } from "./dependency-context.mjs";
import { groupContentDigest } from "./group-contracts-v1.mjs";
import { resolveGroupReviewerSkill } from "./group-reviewer-skill-binding.mjs";
import { publishTaskOutputArtifacts } from "./task-artifact-publication.mjs";
import { prepareReferenceExecutionContinuation } from "./reference-execution-continuation.mjs";

const GROUP_TASK_EXECUTOR_CONTRACT = "group-task-executor.v1";


const REVIEW_OUTPUT_FORMAT = Object.freeze({
  type: "json_schema", name: "group_review_result", strict: true,
  schema: { type: "object", additionalProperties: false, required: ["decision", "opinionSummary"], properties: {
    decision: { type: "string", enum: ["approved", "rejected"] },
    opinionSummary: { type: "string", minLength: 1, maxLength: 4000 },
  } },
});

// An ingress adapter to the shared Agent service, never a second execution loop.
export function createGroupTaskExecutor({ contextResolver, agentExecutionService, getBusinessSkills,
  providerLeaseResolver, resolveInputs, createToolExecutor,
  taskArtifactService, workspaceManager, executionContinuationRepository = null, consultationService = null,
  resolveMembers = null, now = () => new Date(), maxOutputTokens = 1800 } = {}) {
  for (const [value, method] of [[contextResolver, "resolveForExecution"], [agentExecutionService, "buildPrompt"],
    [agentExecutionService, "execute"], [taskArtifactService, "publishOutputArtifact"], [workspaceManager, "workspaceForTask"]]) {
    if (typeof value?.[method] !== "function") throw new TypeError(`group executor requires ${method}`);
  }
  if (![getBusinessSkills, providerLeaseResolver, resolveInputs, now].every(fn => typeof fn === "function")) {
    throw new TypeError("group executor requires governed admission and input services");
  }
  async function authorize(task, ownership) {
    if (ownership?.isCancellationRequested?.() || ownership?.signal?.aborted) throw failure("agent_turn_canceled");
    ownership.refreshCurrentLease();
    const {identity, context} = await contextResolver.resolveForExecution(task);
    if (!context || identity.employee?.id !== task.employeeId || String(identity.employee.version) !== task.employeeVersion) {
      throw failure("execution_task_input_employee_version_changed");
    }
    return { identity, context };
  }
  return Object.freeze({
    contractVersion: GROUP_TASK_EXECUTOR_CONTRACT,
    async execute(task, ownership) {
      let toolExecutor = null;
      try {
        const { identity, context } = await authorize(task, ownership);
        if (consultationService?.executionSlotAvailable && !consultationService.executionSlotAvailable(task,context)) return {
          settlement:{status:"waiting",waitReasonCode:"group_parallel_pending",resultSummary:"Waiting for an available Group execution slot."}};
        const inputs = await resolveInputs({ context, task, session: identity.session });
        if (!validText(inputs?.objectiveText)) throw failure("group_objective_reference_invalid");
        if (!validText(inputs?.instructionText)) throw failure("group_instruction_reference_invalid");
        if (groupContentDigest({ objective: inputs.objectiveText }) !== context.objectiveDigest) throw failure("group_objective_digest_mismatch");
        const followupContext = await consultationService?.resolveFollowupContext?.(task) || "";
        const employee = identity.employee;
        const skills = getBusinessSkills({ task });
        const organizationSkill = resolveGroupReviewerSkill({ binding: context.reviewerSkillBinding, skills });
        const dependencyContext = assembleDigitalEmployeeDependencyContext({
          businessSkills: context.reviewerSkillBinding && !organizationSkill
            ? skills.filter(skill => skill.id !== context.reviewerSkillBinding.skillId) : skills,
          employee,
          organizationSkillIds: context.reviewerSkillBinding ? [context.reviewerSkillBinding.skillId] : [],
          channel: { channel: task.channelId, sourceSystemId: task.sourceSystemId, status: "active", receiveMode: "group" },
        });
        toolExecutor = createToolExecutor ? await createToolExecutor({ employee, identity, context, task, ownership, dependencyContext }) : null;
        if (!toolExecutor && dependencyContext.declaredTools.length) throw failure("group_execution_tools_unavailable");
        const lease = await providerLeaseResolver({ employee, runtimeTask: task });
        if (!lease) throw failure("execution_task_provider_unavailable");
        const prepared = await authorize(task, ownership);
        if (groupContentDigest(context) !== groupContentDigest(prepared.context)) throw failure("group_execution_context_changed");
        const prompt = agentExecutionService.buildPrompt({
          conversationHistory: [], dependencyContext, employeeIdentity: dependencyContext.employee, lease,
          authorizeSkillRead: async ({ skillId, version }) => {
            const latest = await authorize(task, ownership);
            if (groupContentDigest(context) !== groupContentDigest(latest.context)) return false;
            if (context.reviewerSkillBinding?.skillId === skillId) {
              return Boolean(resolveGroupReviewerSkill({ binding: context.reviewerSkillBinding, skills: getBusinessSkills({ task }) }));
            }
            const current = assembleDigitalEmployeeDependencyContext({ employee: latest.identity.employee, getBusinessSkills, runtimeTask: task });
            return current.callableSkills.some(skill => skill.id === skillId && skill.version === version);
          },
          maxOutputTokens: Math.min(maxOutputTokens, context.budget.maxTokens),
          references: inputs.references || [],
          runtimeContext: { currentTurn: { text: JSON.stringify({
            overallGoal: { purpose: "背景与最终目标，不代表本任务负责全部步骤", text: inputs.objectiveText },
            currentAssignment: { taskId: task.taskId, taskType: task.taskType, stepId: context.stepId,
              stepKind: context.stepKind, ...(context.questionId ? { questionId: context.questionId } : {}),
              instruction: inputs.instructionText },
            ...(followupContext ? { followupContext } : {}),
          }) } },
          safeContext: { groupRunId: context.runId, groupPlanId: context.planId, groupStepId: context.stepId,
            groupTask: { taskId: task.taskId, taskType: task.taskType, stepId: context.stepId,
              stepKind: context.stepKind, ...(context.questionId ? { questionId: context.questionId } : {}),
              reportingScope: "只报告本任务实际执行的动作、收到的答复及证据。咨询子任务及步骤内处理不等于其他计划步骤执行或完成，不得重新编号为其他步骤。其他步骤的完成情况只能引用已有权威任务状态或对应交付证据；没有证据时不代报状态。总体汇总可综合已提供的前置交付，但必须保留原任务、步骤和咨询归属。" },
            ...(resolveMembers ? {groupMembers:await resolveMembers({identity,context})} : {}) },
          stream: false, toolExecutor,
          ...(context.stepKind === "review" ? { outputFormat: REVIEW_OUTPUT_FORMAT } : {}),
        });
        const progress = await prepareReferenceExecutionContinuation({repository:executionContinuationRepository,
          executionService:agentExecutionService,prompt,task,lease,ownership,authorize:()=>authorize(task,ownership)});
        const result = await agentExecutionService.execute({ lease, prompt, runtimeTask: task, signal: ownership.signal, toolExecutor, executionInputSource:consultationService?.createInputSource?.(task,ownership), ...progress });
        if (result?.reason === "agent_dependency_waiting") return {settlement:{status:"waiting",
          waitReasonCode:result.executionWait?.waitReasonCode === "task_interaction_pending" ? "task_interaction_pending" : "group_question_pending",
          resultSummary:"Waiting for a task dependency or user response."}};
        if (result?.reason === "agent_turn_canceled") throw failure("agent_turn_canceled");
        if (["tool_authorization_required","tool_parameter_card_ready","tool_confirmation_card_ready","tool_parameter_card_unavailable","tool_target_rejected"].includes(result?.reason)) throw failure("execution_task_partial_result");
        if (result?.partial) throw failure(result.reason === "agent_run_token_budget_reached" ? result.reason : "execution_task_partial_result");
        if (!validText(result?.text)) throw failure("group_execution_output_invalid");
        let reviewDecision = null;
        if (context.stepKind === "review") {
          let verdict;
          try { verdict = JSON.parse(result.text); } catch { throw failure("group_review_result_invalid"); }
          if (!verdict || typeof verdict !== "object" || Array.isArray(verdict) ||
              Object.keys(verdict).some(key => !["decision", "opinionSummary"].includes(key)) ||
              !["approved", "rejected"].includes(verdict.decision) || typeof verdict.opinionSummary !== "string" ||
              !verdict.opinionSummary.trim() || verdict.opinionSummary.length > 4000) throw failure("group_review_result_invalid");
          reviewDecision = verdict.decision;
        }
        const latest = await authorize(task, ownership);
        if (groupContentDigest(context) !== groupContentDigest(latest.context)) throw failure("group_execution_context_changed");
        await consultationService?.assertCompletion(task);
        const consultationEvidence = await consultationService?.completedEvidence?.(task) || [];
        const workspace = await workspaceManager.workspaceForTask(task.taskId, { create: true });
        // The file is a deliverable, never an audit summary or Group metadata.
        await writeDeliverable(path.join(workspace.outputRoot, "group-result.md"), result.text);
        const artifacts = [...(toolExecutor?.publishedArtifacts?.() || [])];
        for (const output of [{ relativePath: "group-result.md" }, ...consultationEvidence]) {
          const text = output.content ?? result.text;
          if (output.content !== undefined) await writeDeliverable(path.join(workspace.outputRoot, output.relativePath), text);
          await authorize(task, ownership);
          const published = await publishTaskOutputArtifacts({ artifacts: [output], executionOwnership: ownership, taskArtifactService, now });
          if (published.length !== 1 || published[0].artifact?.sha256 !== crypto.createHash("sha256").update(text).digest("hex")) throw failure("artifact_publication_unavailable");
          artifacts.push(...published);
        }
        await authorize(task, ownership);
        await consultationService?.assertEvidenceCurrent?.(task, consultationEvidence);
        return { settlement: { status: reviewDecision === "rejected" ? "failed" : "completed",
          lastErrorCode: reviewDecision === "rejected" ? "group_review_rejected" : null,
          resultSummary: reviewDecision === "rejected" ? "Group review rejected; opinion Artifact published." : "Group step deliverable published.",
          terminalEvidenceDigest: groupContentDigest(artifacts) } };
      } catch (error) {
        if (error?.code === "group_execution_run_inactive") return {settlement:{status:"waiting",waitReasonCode:"group_resume_required",resultSummary:"Group execution requires explicit resume."}};
        const observedCode = /^[a-z][a-z0-9_]{0,100}$/.test(String(error?.code || "")) ? String(error.code) : "unknown";
        const safeCode = safeGroupExecutionErrorCode(observedCode);
        console.warn("[group-execution]", safeCode);
        throw failure(safeCode);
      } finally {
        try { await toolExecutor?.dispose?.(); }
        catch { console.warn("[group-execution]", "group_tool_cleanup_failed"); }
      }
    },
  });
}
function validText(text) { return typeof text === "string" && Boolean(text.trim()) && Buffer.byteLength(text, "utf8") <= 1024 * 1024; }
async function writeDeliverable(filePath, text) {
  try { await writeFile(filePath, text, { encoding: "utf8", flag: "wx", mode: 0o600 }); }
  catch (error) {
    if (error?.code !== "EEXIST") throw error;
    // Reuse only an identical regular file after a partial publication/crash.
    // Never overwrite an earlier or model-authored result on recovery.
    const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const bytes = Buffer.from(text), stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== bytes.length ||
          !(await handle.readFile()).equals(bytes)) throw failure("group_execution_output_invalid");
    } finally { await handle.close(); }
  }
}
function failure(code) { const error = new Error(code); error.code = code; return error; }
export { GROUP_TASK_EXECUTOR_CONTRACT };
