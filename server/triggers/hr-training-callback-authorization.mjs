import crypto from "node:crypto";

export function createHrTrainingCallbackAuthorization({ triggerBindingRegistry, triggerTaskDefinitionRegistry,
  currentDigitalEmployees, deriveTriggerServerKey, readEnvironment = name => process.env[name] }) {
function isAllowedHrTrainingContextUrl(value) {
  return isAllowedHrTrainingUrl(value, "HR_TRAIN_CONTEXT_URL_ALLOWED_ORIGINS");
}

function isAllowedHrTrainingCallbackUrl(value) {
  return isAllowedHrTrainingUrl(value, "HR_TRAIN_CALLBACK_URL_ALLOWED_ORIGINS");
}

function isAllowedHrTrainingUrl(value, originEnvName) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return false;
    const configuredOrigin = hrTrainingUrlOrigin(readEnvironment(originEnvName) || "");
    return Boolean(configuredOrigin) && configuredOrigin.startsWith("https://") && url.origin === configuredOrigin;
  } catch {
    return false;
  }
}

function hrTrainingUrlOrigin(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password &&
      !url.hash ? url.origin : "";
  } catch {
    return "";
  }
}

function currentHrTrainingCallbackAuthorization({ authorizationDigest, input, triggerEvent }) {
  const snapshot = triggerEvent.executionSnapshot;
  const currentBinding = triggerBindingRegistry.get(snapshot.bindingId);
  const resolvedBinding = currentBinding && triggerBindingRegistry.resolve({
    bindingId: snapshot.bindingId,
    eventType: triggerEvent.event.eventType,
    sourceAdapterId: snapshot.sourceAdapterId,
    sourceSystemId: snapshot.sourceSystemId,
  });
  const currentDefinition = triggerTaskDefinitionRegistry.resolve({
    taskDefinitionId: snapshot.taskDefinitionId,
    taskDefinitionVersion: snapshot.taskDefinitionVersion,
    handlerVersion: snapshot.handlerVersion,
  });
  const currentEmployee = currentDigitalEmployees()
    .find((employee) => employee.id === snapshot.targetEmployeeId);
  const allowed = Boolean(resolvedBinding && currentDefinition && currentEmployee &&
    snapshot.sourceSystemId === "hr-train" &&
    snapshot.sourceAdapterId === "capability-run.v1" &&
    input?.tenantScope === triggerEvent.tenantScope &&
    input?.capability === triggerEvent.event.eventType &&
    input?.runInputId === triggerEvent.event.subject.objectId &&
    isAllowedHrTrainingContextUrl(input?.contextUrl) &&
    isAllowedHrTrainingCallbackUrl(input?.callbackUrl) &&
    triggerEvent.event.subject.objectApiName === "HrTrainingEvaluation" &&
    resolvedBinding.bindingVersion === snapshot.bindingVersion &&
    resolvedBinding.taskDefinitionId === snapshot.taskDefinitionId &&
    resolvedBinding.targetEmployeeId === snapshot.targetEmployeeId &&
    currentEmployee.version === snapshot.targetEmployeeVersion &&
    ["在线", "试运行"].includes(String(currentEmployee.status || "").trim()) &&
    currentDefinition.skillPolicyRef === snapshot.skillPolicyRef &&
    currentDefinition.toolPolicyRef === snapshot.toolPolicyRef &&
    currentDefinition.outputPolicyRef === snapshot.outputPolicyRef &&
    currentDefinition.writebackPolicyRef === snapshot.writebackPolicyRef &&
    hrTrainingCallbackAuthorizationDigest({ input, triggerEvent }) === authorizationDigest);
  return {
    status: allowed ? "allowed" : "denied",
    authorizationDigest,
    reasonCode: allowed ? null : "hr_training_callback_policy_changed",
  };
}

function hrTrainingCallbackAuthorizationDigest({ input, triggerEvent }) {
  const snapshot = triggerEvent.executionSnapshot;
  const payload = JSON.stringify([
    "hr-training-callback-authorization.v1",
    triggerEvent.tenantScope,
    triggerEvent.triggerEventId,
    triggerEvent.event.eventType,
    triggerEvent.event.subject.objectApiName,
    triggerEvent.event.subject.objectId,
    snapshot.bindingId,
    snapshot.bindingVersion,
    snapshot.taskDefinitionId,
    snapshot.taskDefinitionVersion,
    snapshot.handlerVersion,
    snapshot.skillPolicyRef,
    snapshot.toolPolicyRef,
    snapshot.outputPolicyRef,
    snapshot.writebackPolicyRef,
    snapshot.targetEmployeeId,
    snapshot.targetEmployeeVersion,
    input.capability,
    input.runInputId,
    input.contextUrlDigest,
    input.callbackUrlDigest,
  ]);
  return crypto.createHmac("sha256", deriveTriggerServerKey("hr-training-callback-authorization.v1"))
    .update(payload)
    .digest("hex");
}

  return Object.freeze({ isAllowedHrTrainingContextUrl, isAllowedHrTrainingCallbackUrl,
    currentHrTrainingCallbackAuthorization, hrTrainingCallbackAuthorizationDigest });
}
