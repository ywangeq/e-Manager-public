import crypto from "node:crypto";
import { createReportCard } from "./report-card.mjs";
import { FEISHU_REPLY_MESSAGE_URL } from "../../feishu-integration-support.mjs";

// Channel-owned transport only. No HR workflow, recipient inference or credentials
// in arguments/results; caller owns current authorization and durable receipts.
export function createFeishuNotificationSender({ tokenLeaseService, fetch = globalThis.fetch, timeoutMs = 8000 } = {}) {
  if (typeof tokenLeaseService?.acquireForOperation !== "function" || typeof fetch !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000) throw new TypeError("feishu_notification_sender_invalid");
  return async ({ employeeId, feishuUserId, deliveryKey, text, tables, signal, beforeSend }) => {
    let dispatched = false;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) cancel();
    signal?.addEventListener?.("abort", cancel, { once: true });
    const timer = setTimeout(cancel, timeoutMs); timer.unref?.();
    try {
      if (!employeeId || !feishuUserId || !deliveryKey || typeof text !== "string" ||
          Buffer.byteLength(text) > 16000 || typeof beforeSend !== "function") throw new Error("invalid delivery");
      const payload = { receive_id: feishuUserId, msg_type: tables ? "interactive" : "text",
        content: JSON.stringify(tables ? createReportCard(text, tables) : { text }), uuid: deliveryUuid(deliveryKey) };
      const encodedPayload = JSON.stringify(payload);
      if (Buffer.byteLength(encodedPayload) > 28000) throw new Error("delivery exceeds bounded wire size");
      const lease = await tokenLeaseService.acquireForOperation({ employeeId, signal: controller.signal });
      await beforeSend();
      if (controller.signal.aborted) throw new Error("canceled delivery");
      dispatched = true;
      const response = await fetch(`${FEISHU_REPLY_MESSAGE_URL}?receive_id_type=user_id`, {
        method: "POST", signal: controller.signal,
        headers: { Authorization: lease.authorization, "Content-Type": "application/json" },
        body: encodedPayload,
      });
      const body = await response.json().catch(() => null);
      if (response.ok && body?.code === 0 && typeof body.data?.message_id === "string" && body.data.message_id) {
        // Only an opaque digest is durable; no message body/recipient/credential.
        return { status: "succeeded", safeResultCode: "channel_notification_sent",
          receiptPayload: { deliveryDigest: crypto.createHash("sha256").update(body.data.message_id).digest("hex") } };
      }
      if (body && Number.isInteger(body.code) && body.code !== 0 && response.status < 500) {
        return { status: "definitive_failed", safeResultCode: "channel_notification_rejected", receiptPayload: null };
      }
      return { status: "unknown", safeResultCode: "channel_notification_outcome_unknown", receiptPayload: null };
    } catch {
      return { status: dispatched ? "unknown" : "definitive_failed",
        safeResultCode: dispatched ? "channel_notification_outcome_unknown" : "channel_notification_not_dispatched", receiptPayload: null };
    } finally { clearTimeout(timer); signal?.removeEventListener?.("abort", cancel); }
  };
}

function deliveryUuid(value) {
  const bytes = crypto.createHash("sha1").update("digital-workforce-channel-notification.v1\0" + value).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 80; bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
