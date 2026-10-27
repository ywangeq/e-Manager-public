import crypto from "node:crypto";
import { triggerWritebackPolicyRef } from "./trigger-writeback-binding-registry.mjs";

// Resolve current governed authorities at effect time. This service does not
// execute writes, cache authorization or own another registry/receipt store.
export function createTriggerReviewWritebackAuthorization({
  triggerBindingRegistry,
  triggerTaskDefinitionRegistry,
  triggerWritebackBindingRegistry,
  currentDigitalEmployees,
  deriveTriggerServerKey,
  getWritebackAdapterId,
}) {
  function currentTriggerReviewWritebackAuthorization({ authorizationDigest, triggerEvent,
    writebackBinding }) {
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
    const currentWriteback = triggerWritebackBindingRegistry.resolve({
      sourceObjectApiName: triggerEvent.event.subject.objectApiName,
      sourceSystemId: snapshot.sourceSystemId,
      taskDefinitionId: snapshot.taskDefinitionId,
    });
    const currentEmployee = currentDigitalEmployees()
      .find((employee) => employee.id === snapshot.targetEmployeeId);
    const allowed = Boolean(resolvedBinding && currentDefinition && currentWriteback && currentEmployee &&
      resolvedBinding.bindingVersion === snapshot.bindingVersion &&
      resolvedBinding.taskDefinitionId === snapshot.taskDefinitionId &&
      resolvedBinding.targetEmployeeId === snapshot.targetEmployeeId &&
      currentEmployee.version === snapshot.targetEmployeeVersion &&
      ["在线", "试运行"].includes(String(currentEmployee.status || "").trim()) &&
      currentDefinition.skillPolicyRef === snapshot.skillPolicyRef &&
      currentDefinition.toolPolicyRef === snapshot.toolPolicyRef &&
      currentDefinition.outputPolicyRef === snapshot.outputPolicyRef &&
      currentDefinition.writebackPolicyRef === snapshot.writebackPolicyRef &&
      triggerWritebackPolicyRef(currentWriteback) === snapshot.writebackPolicyRef &&
      currentWriteback.writebackBindingId === writebackBinding.writebackBindingId &&
      currentWriteback.bindingVersion === writebackBinding.bindingVersion &&
      triggerReviewAuthorizationDigest({
        triggerEvent,
        writebackBinding: currentWriteback,
      }) === authorizationDigest);
    return {
      status: allowed ? "allowed" : "denied",
      authorizationDigest,
      reasonCode: allowed ? null : "trigger_review_writeback_policy_changed",
    };
  }

  function triggerReviewAuthorizationDigest({ triggerEvent, writebackBinding }) {
    const snapshot = triggerEvent.executionSnapshot;
    const payload = JSON.stringify([
      "trigger-review-writeback-authorization.v1",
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
      writebackBinding.writebackBindingId,
      writebackBinding.bindingVersion,
      writebackBinding.sourceSystemId,
      writebackBinding.sourceObjectApiName,
      writebackBinding.commentFieldApiName,
      writebackBinding.receiptFieldApiName,
      writebackBinding.maxCommentChars,
      writebackBinding.triggerWorkflow,
      writebackBinding.objectLockPolicy,
      getWritebackAdapterId(),
    ]);
    return crypto.createHmac("sha256", deriveTriggerServerKey("writeback-authorization.v1"))
      .update(payload)
      .digest("hex");
  }

  return { currentTriggerReviewWritebackAuthorization, triggerReviewAuthorizationDigest };
}
