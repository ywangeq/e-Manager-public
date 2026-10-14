import { compileOpenApiOperations } from "../agent-runtime/openapi-contract.mjs";
import { NOTIFICATION_TOOL_ID } from "../agent-runtime/schedule-notification-policy.mjs";

// Local Channel contracts; recipients remain platform references, never arbitrary addresses.
const policy = (action, risk, writebackBoundary) => ({ action, risk, writebackBoundary,
  capabilities: ["registered_notifications"], scope: ["channel_notifications:registered_targets"],
  confirmationPolicy: risk === "read_only" ? "not_required" : "operation_allowlist" });
export const notificationOperations = compileOpenApiOperations({ toolId: NOTIFICATION_TOOL_ID,
  toolNamePrefix: "channel_notifications", document: { openapi: "3.1.0",
    info: { title: "Registered Channel Notifications", version: "1" }, paths: {
      "/registered-recipients": { get: { operationId: "listRecipients", summary: "列出本轮已登记的通知目标引用",
        "x-digital-workforce": policy("list_notification_recipients", "read_only", "none"), responses: { 200: { description: "Role references only" } } } },
      "/registered-reports": { post: { operationId: "sendReport", summary: "向已登记目标直接发送本轮授权共享的完整报告；独立发送操作授权",
        "x-digital-workforce": policy("send_registered_report", "controlled_write", "feishu_registered_report"),
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", additionalProperties: false,
          properties: { recipientRef: { type: "string", enum: ["business_owner", "alert_receiver"] },
            reportText: { type: "string", minLength: 1, maxLength: 16000 },
            tables: { type: "array", minItems: 1, maxItems: 5, items: { type: "object", additionalProperties: false,
              properties: { title: { type: "string", minLength: 1, maxLength: 80 }, columns: { type: "array", minItems: 1, maxItems: 6, items: { type: "string", minLength: 1, maxLength: 40 } }, rows: { type: "array", minItems: 1, maxItems: 100, items: { type: "array", minItems: 1, maxItems: 6, items: { type: "string", maxLength: 300 } } } }, required: ["title", "columns", "rows"] } } }, required: ["recipientRef", "reportText"] } } } },
        responses: { 200: { description: "Receipt status only; complete bounded report, never silently truncated" } } } },
      "/registered-notices": { post: { operationId: "sendNotice", summary: "向已登记目标发送固定运行提示",
        "x-digital-workforce": policy("send_registered_notice", "controlled_write", "feishu_registered_notice"),
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", additionalProperties: false,
          properties: { recipientRef: { type: "string", enum: ["business_owner", "alert_receiver"] },
            notificationCode: { type: "string", enum: ["attention_required", "update_available"] } }, required: ["recipientRef", "notificationCode"] } } } },
        responses: { 200: { description: "Receipt status only" } } } },
    } } });
