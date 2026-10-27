// Compatibility for earlier clients that stopped an entire rule on one lost acknowledgement.
// Unknown occurrences remain durable; only future independent occurrences are enabled.
export function localPersonalAutomationState(rule) {
  return rule.state === "attention_required" && rule.reasonCode === "submission_unknown" ? "active" : rule.state;
}
