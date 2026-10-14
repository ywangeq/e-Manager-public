import { hash, failure, notificationAssignment, normalizeNotificationSnapshot, NOTIFICATION_TOOL_ID } from "../agent-runtime/schedule-notification-policy.mjs";
import { notificationOperations } from "./notification-contract.mjs";
import { governedOpenApiToolCall } from "../agent-runtime/openapi-contract.mjs";

import { normalizeReportPresentation } from "./report-presentation.mjs";

const LIST = "channel_notifications__listRecipients";
const REPORT = "channel_notifications__sendReport";
const SEND = "channel_notifications__sendNotice";
const CODES = new Set(["attention_required", "update_available"]);

// A common Channel capability, composed into the existing Agent Tool executor.
// Detailed report sharing is a separately enabled controlled operation. Recipient
// and frozen/current authority are identical; changing content cannot open a new slot.
export function createChannelNotificationTool({ task, snapshot, currentAuthority, authorizeToolCall, channelAuthority,
  channelSnapshot, publicationCurrent, toolEnabled = false, resolveRecipient,
  send, idempotentEffectService, operationReceiptProjector, operationReceiptContext, signal, publicOrigin } = {}) {
  const frozen = snapshot ? normalizeNotificationSnapshot(snapshot) : null;
  let targetOrigin = null;
  try { const parsed = new URL(publicOrigin); if (parsed.protocol === "https:" && !parsed.username && !parsed.password) targetOrigin = parsed; } catch { /* No managed HTTPS result origin: notifications unavailable. */ }
  const allowedRoles = toolEnabled && frozen?.policy.enabled && targetOrigin ? frozen.policy.recipientRoles : [];
  if (typeof currentAuthority !== "function" || typeof resolveRecipient !== "function" || typeof send !== "function") {
    throw new TypeError("channel_notification_tool_authorities_required");
  }
  async function authorize(role, operation) {
    if (signal?.aborted || !allowedRoles.includes(role)) throw failure("channel_notification_disabled");
    if (typeof authorizeToolCall !== "function" || typeof channelAuthority !== "function" ||
        typeof publicationCurrent !== "function" || await publicationCurrent() !== true) throw failure("channel_notification_tool_not_authorized");
    const decision = await authorizeToolCall(governedOpenApiToolCall(operation), operation, notificationOperations);
    if (decision?.status !== "allowed") throw failure("channel_notification_tool_not_authorized");
    const channel = await channelAuthority();
    if (channel?.enabled !== true || !channelSnapshot || hash(channel) !== hash(channelSnapshot)) throw failure("channel_notification_connection_changed");
    const current = await currentAuthority();
    if (!current?.snapshot?.policy?.enabled || hash(current.snapshot) !== hash(frozen)) throw failure("channel_notification_authority_changed");
    const binding = frozen.recipients.find(item => item.role === role);
    const assignment = notificationAssignment(current.employee, role);
    if (assignment.assignmentDigest !== binding?.assignmentDigest) throw failure("channel_notification_recipient_changed");
    return { ...assignment, employeeName: current.employee.name || "数字员工" };
  }
  async function requestFor(args, operation) {
    const assignment = await authorize(args.recipientRef, operation);
    const recipient = await resolveRecipient(assignment);
    if (!recipient?.feishuUserId || recipient.active !== true || recipient.principalId !== assignment.assigneeId) {
      throw failure("channel_notification_recipient_unavailable");
    }
    const authorizationDigest = hash({ policy: frozen.policy, assignmentDigest: assignment.assignmentDigest,
      channel: channelSnapshot, contractDigest: operation.contractDigest, writePolicyDigest: operation.writePolicyDigest });
    const slot = `notification-${hash({ taskId: task.taskId, employeeId: task.employeeId, principal: recipient.feishuUserId, purpose: "registered_notice" })}`;
    const request = operationReceiptProjector.project({ tenantScope: task.tenantScope, taskId: task.taskId,
      toolCallId: slot, effectKind: "channel_delivery", adapterId: NOTIFICATION_TOOL_ID,
      actionCode: operation.action, authorizationDigest, recoveryMode: "none",
      targetScope: { employeeId: task.employeeId, principal: recipient.feishuUserId },
      operation: { ...(operation.toolName === REPORT ? { reportDigest: hash(args.tables ? { reportText: args.reportText, tables: args.tables } : args.reportText) } : { notificationCode: args.notificationCode }), assignmentDigest: assignment.assignmentDigest, policy: frozen.policy } });
    return { request, recipient, assignment, authorizationDigest, slot };
  }
  async function execute(call, { historical = false } = {}) {
    try {
      const args = { ...(call.arguments || {}) };
      const operation = notificationOperations.find(item => item.toolName === call.name);
      if (!operation) throw failure("channel_notification_arguments_invalid");
      if (call.name === LIST) {
        if (Object.keys(args).length) throw failure("channel_notification_arguments_invalid");
        const recipients = [];
        const people = new Set();
        for (const role of allowedRoles) {
          const assignment = await authorize(role, operation);
          if (!people.has(assignment.assigneeId)) { people.add(assignment.assigneeId); recipients.push({ recipientRef: role }); }
        }
        return { ok: true, status: "completed", toolId: NOTIFICATION_TOOL_ID, data: { recipients } };
      }
      if (!allowedRoles.includes(args.recipientRef)) throw failure("channel_notification_arguments_invalid");
      if (call.name === REPORT) {
        if (!["recipientRef,reportText", "recipientRef,reportText,tables"].includes(Object.keys(args).sort().join()) || typeof args.reportText !== "string" ||
            !args.reportText.trim() || Buffer.byteLength(args.reportText) > 16000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(args.reportText)) throw failure("channel_notification_report_invalid");
        if (Object.hasOwn(args, "tables")) { args.tables = normalizeReportPresentation(args.reportText, args.tables); }
      } else if (call.name !== SEND || Object.keys(args).sort().join() !== "notificationCode,recipientRef" || !CODES.has(args.notificationCode)) throw failure("channel_notification_arguments_invalid");
      if (!idempotentEffectService || !operationReceiptProjector || !operationReceiptContext?.repositoryContext ||
          operationReceiptContext.repositoryContext.taskId !== task.taskId ||
          operationReceiptContext.repositoryContext.tenantScope !== task.tenantScope) throw failure("operation_receipt_required");
      const prepared = await requestFor(args, operation);
      const revalidate = async () => {
        const latest = await requestFor(args, operation);
        if (hash(latest.request) !== hash(prepared.request)) throw failure("channel_notification_authority_changed");
        return { status: "allowed", authorizationDigest: prepared.authorizationDigest };
      };
      const result = historical ? await idempotentEffectService.readRecordedResult({ request: prepared.request })
        : await idempotentEffectService.execute({ request: prepared.request, repositoryContext: operationReceiptContext.repositoryContext,
          authorizeCurrentOperation: revalidate,
          effect: () => send({ employeeId: task.employeeId, feishuUserId: prepared.recipient.feishuUserId,
            deliveryKey: prepared.slot, signal, beforeSend: revalidate,
            ...(call.name === REPORT && args.tables ? { tables: args.tables } : {}),
            text: call.name === REPORT ? args.reportText : `${prepared.assignment.employeeName}的定时任务${args.notificationCode === "attention_required" ? "有需要关注的事项" : "有运行更新"}。请登录数字员工中心，查看该员工的定时任务运行记录与结果：${targetOrigin.origin}` }) });
      if (!result) throw failure("channel_notification_receipt_unavailable");
      return { ok: result.status === "succeeded", toolId: NOTIFICATION_TOOL_ID,
        status: result.status === "succeeded" ? "completed" : "blocked",
        ...(result.status === "succeeded" ? {} : { error: result.status === "unknown" ? "external_effect_unknown" : "channel_notification_rejected" }),
        data: { deliveryState: result.status, safeResultCode: result.receipt?.safeResultCode || result.status } };
    } catch (error) {
      return { ok: false, status: "blocked", toolId: NOTIFICATION_TOOL_ID,
        error: /^channel_notification_|^operation_receipt_/.test(error?.code || "") ? error.code : "channel_notification_unavailable" };
    }
  }
  return {
    handledToolIds: () => [NOTIFICATION_TOOL_ID],
    execute, recoverRecordedResult: call => execute(call, { historical: true }),
    toolDefinitions: () => allowedRoles.length ? [
      { type: "function", name: LIST, description: "列出本轮已授权的飞书通知接收人引用；不得推断其他收件人。", parameters: { type: "object", properties: {}, additionalProperties: false } },
      { type: "function", name: REPORT, description: "直接发送本轮用户明确授权共享的报告全文到已登记责任人；必须独立启用sendReport。可用tables发送原生表格卡片，最多5个表，每表6列100行；姓名/日期/分数等值必须为纯文本。不得输出密钥/回答/原始响应。上限16000 UTF8字节，超限拒绝而不截断；每轮每人同notice共用一个发送槽，unknown不重发。", parameters: { type: "object", properties: { recipientRef: { type: "string", enum: allowedRoles }, reportText: { type: "string", minLength: 1, maxLength: 16000 }, tables: notificationOperations.find(op => op.toolName === REPORT).requestBody.schema.properties.tables }, required: ["recipientRef", "reportText"], additionalProperties: false } },
      { type: "function", name: SEND, description: "向一个已登记接收人发送安全运行提示及Center入口，不转发人员/分数或任意文本。每轮每目标最多一次；unknown不得重发。", parameters: {
        type: "object", properties: { recipientRef: { type: "string", enum: allowedRoles }, notificationCode: { type: "string", enum: [...CODES] } },
        required: ["recipientRef", "notificationCode"], additionalProperties: false } },
    ] : [],
    safeToolCatalog: () => allowedRoles.length ? [{ name: LIST, toolId: NOTIFICATION_TOOL_ID, risk: "read_only", action: "list_notification_recipients", scope: ["channel_notifications:registered_targets"], writebackBoundary: "none" },
      { name: REPORT, toolId: NOTIFICATION_TOOL_ID, risk: "controlled_write", action: "send_registered_report", scope: ["channel_notifications:registered_targets"], writebackBoundary: "feishu_registered_report" },
      { name: SEND, toolId: NOTIFICATION_TOOL_ID, risk: "controlled_write", action: "send_registered_notice", scope: ["channel_notifications:registered_targets"], writebackBoundary: "feishu_registered_notice" }] : [],
  };
}
