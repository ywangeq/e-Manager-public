import { projectDesktopTaskActivitySnapshot } from "../../desktop-channel-mvp/shared/desktop-task-activity.mjs";
export { desktopTaskActivityStatusLabel as runtimeActivityStatusLabel } from "../../desktop-channel-mvp/shared/desktop-task-activity.mjs";

export const RUNTIME_EVIDENCE_NOT_PROJECTED = Object.freeze({
  status: "模型调用证据未投影至任务台账",
  request: "任务台账未提供模型请求证据；无法据此判断是否调用",
  model: "任务台账未提供模型与等级",
  adapter: "任务台账未提供 Runtime Adapter",
  tool: "任务台账未提供模型 Tool 调用证据；无法据此判断是否调用",
  usage: "任务台账未提供 token 用量；不代表用量为 0",
  blocked: "模型调用证据未投影；请以执行摘要和任务状态判断失败阶段",
});

export function runtimeModelEvidenceCopy({
  executionStatus = "",
  hasEvidence = false,
  hasModelEvidence = false,
  processingRecorded = false,
  realModelRequested,
  requestCount = null,
  status = "",
} = {}) {
  const requested = realModelRequested === true;
  const explicitlyNotRequested = realModelRequested === false &&
    ["mock_no_model_request", "blocked_before_model_request"].includes(status);
  let statusLabel = RUNTIME_EVIDENCE_NOT_PROJECTED.status;
  if (!hasEvidence) statusLabel = "未记录执行证据";
  else if (requested) statusLabel = "真实模型请求已记录";
  else if (explicitlyNotRequested && status === "mock_no_model_request") statusLabel = "Mock：明确未发起真实模型请求";
  else if (explicitlyNotRequested) statusLabel = "模型前阻断：明确未发起模型请求";
  else if (processingRecorded) statusLabel = "已记录工具/Skill 分析；模型调用证据未投影";
  else if (executionStatus === "completed") statusLabel = "已记录执行摘要；模型调用证据未投影";

  const requestLabel = !hasModelEvidence
    ? RUNTIME_EVIDENCE_NOT_PROJECTED.request
    : requested
      ? `已请求模型${Number.isFinite(requestCount) ? ` ${requestCount} 次` : ""}`
      : explicitlyNotRequested
        ? statusLabel
        : "模型请求证据不完整；无法确认是否调用";
  return { requestLabel, statusLabel };
}

export function sortRuntimeTasksLatestFirst(tasks = []) {
  return (Array.isArray(tasks) ? tasks : [])
    .slice()
    .sort((left, right) => {
      const timestampOrder = runtimeTaskTimestamp(right).localeCompare(runtimeTaskTimestamp(left));
      if (timestampOrder) return timestampOrder;
      return String(right.id || "").localeCompare(String(left.id || ""));
    });
}
function runtimeTaskTimestamp(task = {}) {
  return String(task.updatedAt || task.submittedAt || task.trigger?.receivedAt || "");
}

export function runtimeRecordedActivities(task = {}) {
  return projectDesktopTaskActivitySnapshot({ task }, { expectedTaskId: task.id })?.activities || [];
}

export function runtimeCompletedToolWarning(task = {}) {
  if (task.status !== "completed") return null;
  const count = runtimeRecordedActivities(task).filter(item => ["blocked", "failed", "rejected", "target_rejected"].includes(item.status)).length;
  if (!count) return null;
  return {
    key: "completed_tool_warning", group: "success", tone: "warn",
    statusLabel: "已完成（含工具异常）", resultLabel: "本轮已完成，操作结果需核对",
    reason: `过程中有 ${count} 次工具或技能调用受阻或失败；本轮回复完成不代表业务操作成功，请查看结果后再决定是否重试。`,
  };
}

export function runtimePostExecutionBlock(task = {}) {
  if (task.status !== "blocked") return null;
  const evidence = task.execution?.agentRuntime;
  const activities = runtimeRecordedActivities(task);
  if (evidence?.realModelRequested !== true && !activities.some(item => ["running", "completed", "failed", "target_rejected"].includes(item.status))) return null;
  const code = String(task.execution?.resultSummary || task.execution?.summary || task.nextGate || task.lastErrorCode || "");
  const writebackUnknown = ["trigger_review_writeback_outcome_unknown", "external_effect_outcome_unknown"].includes(code);
  const onlyModelRequest = !activities.length && evidence?.status !== "model_response_received";
  return {
    key: "executed_blocked", group: "failed", tone: "warn", statusLabel: onlyModelRequest ? "已请求模型，后续受阻" : "已执行，后续受阻",
    resultLabel: onlyModelRequest ? "已请求模型，后续受阻" : writebackUnknown ? "已执行，写回待核对" : "已执行，后续受阻",
    reason: writebackUnknown ? "已记录执行；写回效果未确认，需核对回执。" : "已记录真实执行；后续环节未完成。",
  };
}
