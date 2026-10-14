import crypto from "node:crypto";

export const NOTIFICATION_TOOL_ID = "channel-notifications";
export const NOTIFICATION_ROLES = ["business_owner", "alert_receiver"];
const ROLE_FIELDS = { business_owner: "businessOwner", alert_receiver: "alertReceiver" };
export const disabledNotificationPolicy = () => ({ contractVersion: "schedule-notification-policy.v1", enabled: false, recipientRoles: ["business_owner"] });

// This extension is absent from historical v3 definitions/runs. Absence means no
// notification authority; old ciphertext/hashes are never rewritten or backfilled.
export function normalizeNotificationPolicy(value) {
  exact(value, ["contractVersion", "enabled", "recipientRoles"]);
  if (value.contractVersion !== "schedule-notification-policy.v1" || typeof value.enabled !== "boolean" ||
      !Array.isArray(value.recipientRoles) || !value.recipientRoles.length || value.recipientRoles.length > 2 ||
      new Set(value.recipientRoles).size !== value.recipientRoles.length ||
      value.recipientRoles.some(role => !NOTIFICATION_ROLES.includes(role))) throw failure("schedule_notification_policy_invalid");
  return { contractVersion: value.contractVersion, enabled: value.enabled, recipientRoles: [...value.recipientRoles].sort() };
}

export function notificationAssignment(employee, role) {
  if (!NOTIFICATION_ROLES.includes(role)) throw failure("schedule_notification_recipient_invalid");
  const assignment = employee?.responsibilityAssignments?.[ROLE_FIELDS[role]];
  if (assignment?.status !== "assigned" || assignment.assigneeType !== "user" || !assignment.assigneeId) {
    throw failure("schedule_notification_recipient_unassigned");
  }
  return { role, assigneeId: assignment.assigneeId, assignmentDigest: hash(assignment) };
}

export function createNotificationSnapshot(employee, policy) {
  policy = normalizeNotificationPolicy(policy);
  return { contractVersion: "schedule-notification-snapshot.v1", policy,
    recipients: policy.enabled ? policy.recipientRoles.map(role => {
      const assignment = notificationAssignment(employee, role);
      return { role, assignmentDigest: assignment.assignmentDigest };
    }) : [] };
}

export function normalizeNotificationSnapshot(value) {
  exact(value, ["contractVersion", "policy", "recipients"]);
  const policy = normalizeNotificationPolicy(value.policy);
  if (value.contractVersion !== "schedule-notification-snapshot.v1" || !Array.isArray(value.recipients) ||
      value.recipients.length !== (policy.enabled ? policy.recipientRoles.length : 0)) throw failure("schedule_notification_snapshot_invalid");
  const recipients = value.recipients.map(item => {
    exact(item, ["role", "assignmentDigest"]);
    if (!policy.recipientRoles.includes(item.role) || !/^[a-f0-9]{64}$/.test(item.assignmentDigest)) throw failure("schedule_notification_snapshot_invalid");
    return { ...item };
  });
  if (new Set(recipients.map(item => item.role)).size !== recipients.length) throw failure("schedule_notification_snapshot_invalid");
  return { contractVersion: value.contractVersion, policy, recipients };
}

export function hash(value) { return crypto.createHash("sha256").update(canonical(value)).digest("hex"); }
function canonical(value) { return Array.isArray(value) ? `[${value.map(canonical)}]` : value && typeof value === "object"
  ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`)}}` : JSON.stringify(value); }
function exact(value, fields) { if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
  Object.keys(value).length !== fields.length || Object.keys(value).some(key => !fields.includes(key))) throw failure("schedule_notification_contract_invalid"); }
export function failure(code) { return Object.assign(new Error(code), { code }); }
