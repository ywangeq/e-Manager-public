import crypto from "node:crypto";
import { conciseWorkItemTitle } from "./work-item-display.mjs";
import { groupPlanningInputSnapshot, readGroupPlanningInputSnapshot } from "./agent-runtime/group-planning-input-v1.mjs";
import { safeGroupRequestErrorCode } from "./agent-runtime/group-execution-errors.mjs";
import { projectGroupPlannerDisplay } from "./agent-runtime/group-planner-display-v1.mjs";
import { groupContentDigest, groupContractError } from "./agent-runtime/group-contracts-v1.mjs";

export function createGroupStudioSessionService({ runtimeTaskPersistence, runtimeSessionPersistence, resolveCenterSessionRoute, runtimeSessionKey, actorFromSession, readTenantScope = () => process.env.SESSION_FOUNDATION_TENANT_SCOPE }) {
async function persistGroupTextReference({ session, goalId, idempotencyKey, text, sessionId = "" }) {
  const route = resolveCenterSessionRoute({ channelId: "group_orchestrator", employeeId: "group-orchestrator", session, sessionKey: `group:${goalId}` });
  const opened = sessionId
    ? await runtimeSessionPersistence.sessionRepository.readSession(sessionId)
    : await runtimeSessionPersistence.sessionRepository.openSession({ route });
  const storedRoute = opened && await runtimeSessionPersistence.sessionRepository.readVerifiedRoute(opened.sessionId);
  if (!opened || !storedRoute || storedRoute.routeDigest !== route.routeDigest || opened.status !== "active") throw groupContractError("group_objective_reference_invalid");
  const appended = await runtimeSessionPersistence.sessionRepository.appendTranscriptEntry({
    route, sessionId: opened.sessionId, expectedRevision: opened.revision, idempotencyKey,
    entry: { type: "message", message: { role: "user", content: text } },
  });
  return { kind: "transcript_entry", refId: appended.entry.entryId };
}

function groupTurnPlanningState({ plannerTask = null, planDraft = null, goalRevision, adopted = false } = {}) {
  if (planDraft) return {
    planningStatus: "draft_ready",
    result: { kind: "plan_draft", goalRevision, ...(adopted ? { adopted: true } : {}) },
  };
  const status = plannerTask?.status;
  if (["queued", "running", "waiting", "pending"].includes(status)) return { planningStatus: "planning" };
  if (status === "canceled") return { planningStatus: "canceled" };
  if (["failed", "timed_out", "lost"].includes(status)) return {
    planningStatus: "failed",
    ...(plannerTask?.lastErrorCode ? { errorCode: safeGroupRequestErrorCode(plannerTask.lastErrorCode) } : {}),
  };
  return { planningStatus: "unknown" };
}

async function findGroupPlannerTask({ actor, session, goal }) {
  const context = goal?.planningContext;
  if (!context?.plannerRequestId || !goal?.goalId) return null;
  const sessionKey = runtimeSessionKey({ channelId: "management_console", employeeId: "task-planner-agent", session, conversationScope: `goal:${goal.goalId}` });
  const route = resolveCenterSessionRoute({ channelId: "management_console", employeeId: "task-planner-agent", session, sessionKey });
  const current = await runtimeSessionPersistence.sessionRepository.readCurrentSession(route);
  if (!current) return null;
  const turnKey = `runtime-turn:${crypto.createHash("sha256").update(`${context.plannerRequestId}:message:user`).digest("hex")}`;
  const transcript = await runtimeSessionPersistence.sessionRepository.readTranscript(current.sessionId);
  const input = transcript.find(entry => entry.type === "message" && entry.message?.role === "user" && entry.idempotencyKey === turnKey);
  if (!input) return null;
  const tasks = runtimeTaskPersistence.repository.listByActor({ ...actor, employeeIds: ["task-planner-agent"], limit: 64, order: "recent" });
  const task = tasks.find(item => item.channelId === "management_console" && item.taskType === "digital_employee_chat" &&
    item.sessionId === current.sessionId && item.executionInputRef?.refId === input.entryId);
  let plannerInput = null;
  try {
    const parsed = JSON.parse(String(input.message?.content || ""));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      plannerInput = {
        objective: typeof parsed.objective === "string" ? parsed.objective : "",
        inputRefs: Array.isArray(parsed.inputRefs) ? parsed.inputRefs : [],
        planningHints: Array.isArray(parsed.constraints) ? parsed.constraints : [],
        resourceScope: Array.isArray(parsed.resourceScope) ? parsed.resourceScope : [],
        completionConditions: Array.isArray(parsed.completionConditions) ? parsed.completionConditions : [],
        budget: parsed.budget && typeof parsed.budget === "object" ? parsed.budget : null,
      };
    }
  } catch { /* encrypted transcript input remains unavailable to the route */ }
  return task ? { taskId: task.taskId, status: task.status, lastErrorCode: task.lastErrorCode || null, plannerInput } : null;
}

async function groupGoalDisplayEntry({ session, goal }) {
  const sessionId = goal.transcriptSessionId;
  if (!sessionId || goal.objectiveRef?.kind !== "transcript_entry") return null;
  const storedRoute = await runtimeSessionPersistence.sessionRepository.readVerifiedRoute(sessionId);
  const expectedRoute = resolveCenterSessionRoute({ channelId: "group_orchestrator", employeeId: "group-orchestrator", session, sessionKey: `group:${goal.goalId}` });
  if (!storedRoute || storedRoute.routeDigest !== expectedRoute.routeDigest) return null;
  const transcript = await runtimeSessionPersistence.sessionRepository.readTranscript(sessionId);
  return transcript.find(item => item.entryId === goal.objectiveRef.refId && item.type === "message" && item.message?.role === "user") || null;
}
  async function readTextReference({session,goalId,reference}) {
    if(reference?.kind!=="transcript_entry")return null;
    const route=resolveCenterSessionRoute({channelId:"group_orchestrator",employeeId:"group-orchestrator",session,sessionKey:`group:${goalId}`});
    const current=await runtimeSessionPersistence.sessionRepository.readCurrentSession(route);
    if(!current || (await runtimeSessionPersistence.sessionRepository.readVerifiedRoute(current.sessionId))?.routeDigest!==route.routeDigest)return null;
    const entries=await runtimeSessionPersistence.sessionRepository.readTranscript(current.sessionId);
    return entries.find(entry=>entry.entryId===reference.refId && entry.type==="message")?.message?.content || null;
  }
  return Object.freeze({ persistGroupTextReference, findGroupPlannerTask, readTextReference, readers: Object.freeze({
resolveGoalCreatedAt: async context => (await groupGoalDisplayEntry(context))?.createdAt || null,
savePlannerInput: async (input) => {
    await persistGroupTextReference({ session: input.session, goalId: input.planContext.goalId,
      idempotencyKey: `group-planning-input:${input.requestId}`, text: JSON.stringify(groupPlanningInputSnapshot(input)) });
  },
readPlannerInput: async ({ session, goal, groupVersion }) => {
    const route = resolveCenterSessionRoute({ channelId: "group_orchestrator", employeeId: "group-orchestrator", session, sessionKey: `group:${goal.goalId}` });
    const current = await runtimeSessionPersistence.sessionRepository.readCurrentSession(route);
    if (!current) return null;
    const transcript = await runtimeSessionPersistence.sessionRepository.readTranscript(current.sessionId);
    const entry = transcript.find(item => item.type === "message" && item.idempotencyKey === `group-planning-input:${goal.planningContext.plannerRequestId}`);
    if (!entry) return null;
    let snapshot;
    try { snapshot = JSON.parse(entry.message.content); } catch { throw groupContractError("group_planner_input_unavailable"); }
    return readGroupPlanningInputSnapshot(snapshot, goal, groupVersion);
  },
resolveGoalTitle: async ({ session, goal }) => {
    const originalGoal = runtimeTaskPersistence.repository.groups.readGoal(actorFromSession({ session, tenantScope: readTenantScope(), resolveRoute: resolveCenterSessionRoute }), goal.goalId, 1) || goal;
    const entry = await groupGoalDisplayEntry({ session, goal: originalGoal });
    return conciseWorkItemTitle(entry?.message?.content) || null;
  },
readObjectiveReference: async ({ session, goal }) => {
    const sessionId = goal.transcriptSessionId;
    if (!sessionId) throw groupContractError("group_objective_reference_invalid");
    const expectedRoute = resolveCenterSessionRoute({ channelId: "group_orchestrator", employeeId: "group-orchestrator", session, sessionKey: `group:${goal.goalId}` });
    const storedRoute = await runtimeSessionPersistence.sessionRepository.readVerifiedRoute(sessionId);
    if (!storedRoute || storedRoute.routeDigest !== expectedRoute.routeDigest) throw groupContractError("group_objective_reference_invalid");
    const transcript = await runtimeSessionPersistence.sessionRepository.readTranscript(sessionId) || [];
    const entry = transcript.find(item => item.entryId === goal.objectiveRef?.refId && item.type === "message" && item.message?.role === "user");
    const objective = typeof entry?.message?.content === "string" ? entry.message.content.trim() : "";
    if (!objective) throw groupContractError("group_objective_reference_invalid");
    return objective;
  },
resolveStepObjectives: async ({ actor, session, run, plan }) => {
    const storedPlan = runtimeTaskPersistence.repository.groups.readPlan(actor, run.planId, run.planRevision);
    const goal = runtimeTaskPersistence.repository.groups.readGoal(actor, run.goalId, run.goalRevision);
    if (!storedPlan || groupContentDigest(storedPlan) !== groupContentDigest(plan) ||
        plan.planId !== run.planId || plan.revision !== run.planRevision ||
        plan.groupId !== run.groupId || plan.groupVersion !== run.groupVersion ||
        plan.goalId !== run.goalId || plan.goalRevision !== run.goalRevision ||
        !goal || goal.goalId !== plan.goalId || goal.revision !== plan.goalRevision) return {};
    try {
      const route = resolveCenterSessionRoute({ channelId: "group_orchestrator", employeeId: "group-orchestrator", session, sessionKey: `group:${goal.goalId}` });
      const transcriptSession = goal.transcriptSessionId
        ? await runtimeSessionPersistence.sessionRepository.readSession(goal.transcriptSessionId)
        : await runtimeSessionPersistence.sessionRepository.readCurrentSession(route);
      if (!transcriptSession || (await runtimeSessionPersistence.sessionRepository.readVerifiedRoute(transcriptSession.sessionId))?.routeDigest !== route.routeDigest) return {};
      const entries = await runtimeSessionPersistence.sessionRepository.readTranscript(transcriptSession.sessionId) || [];
      return Object.fromEntries(plan.steps.flatMap(step => {
        if (step.instructionRef?.kind !== "transcript_entry") return [];
        const entry = entries.find(item => item.entryId === step.instructionRef.refId && item.type === "message" && item.message?.role === "user");
        const text = typeof entry?.message?.content === "string"
          ? entry.message.content.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 600) : "";
        return text ? [[step.stepId, text]] : [];
      }));
    } catch { return {}; }
  },
resolveGoalConversation: async ({ actor, session, goal, revisions }) => {
    const route = resolveCenterSessionRoute({ channelId: "group_orchestrator", employeeId: "group-orchestrator", session, sessionKey: `group:${goal.goalId}` });
    const transcriptSession = goal.transcriptSessionId
      ? await runtimeSessionPersistence.sessionRepository.readSession(goal.transcriptSessionId)
      : null;
    const transcriptRoute = goal.transcriptSessionId
      ? await runtimeSessionPersistence.sessionRepository.readVerifiedRoute(goal.transcriptSessionId)
      : null;
    if (!transcriptSession || transcriptSession.sessionId !== goal.transcriptSessionId ||
      !transcriptRoute || transcriptRoute.routeDigest !== route.routeDigest) {
      throw groupContractError("group_objective_reference_invalid");
    }
    const turnsByRef = new Map();
    let legacyUnreconstructible = false;
    const sortedRevisions = revisions.filter(item => item.goalId === goal.goalId).sort((a, b) => a.revision - b.revision);
    const transcriptBySession = new Map();
    const uniqueRefs = new Map();
    for (const revision of sortedRevisions.slice(-100)) {
      const ref = revision.turnInputRef?.kind === "transcript_entry" ? revision.turnInputRef
        : revision.revision === 1 && revision.objectiveRef?.kind === "transcript_entry" ? revision.objectiveRef : null;
      if (!ref || !revision.transcriptSessionId) { legacyUnreconstructible = true; continue; }
      const key = `${revision.transcriptSessionId}:${ref.refId}`;
      if (!uniqueRefs.has(key)) uniqueRefs.set(key, { revision: revision.revision, sessionId: revision.transcriptSessionId, refId: ref.refId });
    }
    const turnStateByRevision = new Map();
    for (const revision of sortedRevisions.slice(-100)) {
      const plannerTask = revision.planningContext
        ? await findGroupPlannerTask({ actor, session, goal: revision })
        : null;
      const planDraft = revision.planningContext?.plannerRequestId
        ? runtimeTaskPersistence.repository.groups.readDraft(actor, revision.planningContext.plannerRequestId, 0)
        : null;
      const state = groupTurnPlanningState({ plannerTask, planDraft, goalRevision: revision.revision,
        adopted: Boolean(planDraft && runtimeTaskPersistence.repository.groups.hasPlanOrRun(actor, revision.goalId, revision.revision)) });
      if (planDraft && plannerTask?.status === "completed" && plannerTask.taskId) {
        const plannerKey = runtimeSessionKey({ channelId: "management_console", employeeId: "task-planner-agent", session, conversationScope: `goal:${goal.goalId}` });
        const plannerRoute = resolveCenterSessionRoute({ channelId: "management_console", employeeId: "task-planner-agent", session, sessionKey: plannerKey });
        const plannerSession = await runtimeSessionPersistence.sessionRepository.readCurrentSession(plannerRoute);
        const groupVersion = runtimeTaskPersistence.repository.groups.readGroupVersion(actor, planDraft.groupId, planDraft.groupVersion);
        if (plannerSession && groupVersion) {
          const verified = await runtimeSessionPersistence.sessionRepository.readVerifiedRoute(plannerSession.sessionId);
          if (verified?.routeDigest === plannerRoute.routeDigest) {
            const entries = await runtimeSessionPersistence.sessionRepository.readTranscript(plannerSession.sessionId) || [];
            const output = entries.find(entry => entry.type === "message" && entry.message?.role === "assistant" && entry.message.taskId === plannerTask.taskId);
            const answer = output && projectGroupPlannerDisplay({ response: output.message.content, draft: planDraft, groupVersion });
            if (answer) state.answer = answer;
          }
        }
      }
      turnStateByRevision.set(revision.revision, state);
    }
    for (const [key, ref] of uniqueRefs) {
      let entries = transcriptBySession.get(ref.sessionId);
      if (!entries) {
        const storedRoute = await runtimeSessionPersistence.sessionRepository.readVerifiedRoute(ref.sessionId);
        if (storedRoute?.routeDigest !== route.routeDigest) { legacyUnreconstructible = true; continue; }
        entries = await runtimeSessionPersistence.sessionRepository.readTranscript(ref.sessionId) || [];
        transcriptBySession.set(ref.sessionId, entries);
      }
      const entry = entries.find(item => item.entryId === ref.refId && item.type === "message" && item.message?.role === "user");
      if (typeof entry?.message?.content === "string") turnsByRef.set(key, {
        revision: ref.revision, text: entry.message.content, createdAt: entry.createdAt,
        ...turnStateByRevision.get(ref.revision),
      });
      else legacyUnreconstructible = true;
    }
    const turns = [...turnsByRef.values()].sort((a, b) => a.revision - b.revision);
    const latestTurnState = turnStateByRevision.get(goal.revision) || { planningStatus: "unknown" };
    return {
      contractVersion: "group-goal-display-history.v1",
      transcriptSessionId: goal.transcriptSessionId,
      sessionRevision: transcriptSession.revision,
      sessionStatus: transcriptSession.status,
      sessionUpdatedAt: transcriptSession.updatedAt,
      turns,
      status: latestTurnState.planningStatus,
      ...(latestTurnState.errorCode ? { errorCode: latestTurnState.errorCode } : {}),
      ...(latestTurnState.result ? { result: latestTurnState.result } : {}),
      ...(legacyUnreconstructible ? { warning: "历史原话无法按轮次还原，未对累计目标作推测拆分。" } : {}),
      ...(sortedRevisions.length > 100 ? { truncated: true } : {}),
    };
  },
createObjectiveReference: async ({ session, goalId, objective, previousObjectiveRef = null, previousTranscriptSessionId = "", operationId = "" }) => {
    const route = resolveCenterSessionRoute({ channelId: "group_orchestrator", employeeId: "group-orchestrator", session, sessionKey: `group:${goalId}` });
    let previousObjective = "";
    let previousSessionId = previousTranscriptSessionId;
    if (previousObjectiveRef?.kind === "transcript_entry" && previousObjectiveRef.refId) {
      const current = previousSessionId
        ? await runtimeSessionPersistence.sessionRepository.readSession(previousSessionId)
        : await runtimeSessionPersistence.sessionRepository.readCurrentSession(route);
      if (!current?.sessionId) throw groupContractError("group_objective_reference_invalid");
      const storedRoute = await runtimeSessionPersistence.sessionRepository.readVerifiedRoute(current.sessionId);
      if (!storedRoute || storedRoute.routeDigest !== route.routeDigest) throw groupContractError("group_objective_reference_invalid");
      const transcript = await runtimeSessionPersistence.sessionRepository.readTranscript(current.sessionId) || [];
      const entry = transcript.find(item => item.entryId === previousObjectiveRef.refId && item.type === "message" && item.message?.role === "user");
      previousObjective = typeof entry?.message?.content === "string" ? entry.message.content.trim() : "";
      if (!previousObjective) throw groupContractError("group_objective_reference_invalid");
      previousSessionId = current.sessionId;
    }
    const currentObjective = [previousObjective, String(objective || "").trim()].filter(Boolean).join("\n\n");
    if (!currentObjective || currentObjective.length > 12000) throw groupContractError("group_objective_context_too_large");
    const suffix = operationId ? `:${operationId}` : "";
    const activeSession = await runtimeSessionPersistence.sessionRepository.readCurrentSession(route);
    let transcriptSessionId = activeSession?.status === "active" ? activeSession.sessionId : "";
    if (!transcriptSessionId) {
      const opened = await runtimeSessionPersistence.sessionRepository.openSession({ route });
      transcriptSessionId = opened.sessionId;
    }
    const turnInputRef = operationId && previousObjectiveRef?.kind === "transcript_entry"
      ? await persistGroupTextReference({ session, goalId, idempotencyKey: `group-turn:${goalId}:${operationId}`, text: String(objective || "").trim(), sessionId: transcriptSessionId })
      : await persistGroupTextReference({ session, goalId, idempotencyKey: `group-objective:${goalId}${suffix}`, text: String(objective || "").trim(), sessionId: transcriptSessionId });
    const objectiveRef = operationId && previousObjectiveRef?.kind === "transcript_entry"
      ? await persistGroupTextReference({ session, goalId, idempotencyKey: `group-objective:${goalId}${suffix}`, text: currentObjective, sessionId: transcriptSessionId, createdAt: turnInputRef.createdAt })
      : turnInputRef;
    return {
      objectiveRef,
      turnInputRef: previousObjectiveRef?.kind === "transcript_entry" ? turnInputRef : objectiveRef,
      transcriptSessionId,
      objectiveDigest: groupContentDigest({ objective: currentObjective }),
      objective: currentObjective,
    };
  }
  }) });
}
