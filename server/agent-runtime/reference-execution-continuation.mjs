import { groupContentDigest } from "./group-contracts-v1.mjs";

// Reference tasks have no employee chat session. Bind their private progress to
// canonical identity/input and the exact execution+Provider contracts instead.
export async function prepareReferenceExecutionContinuation({ repository, executionService, prompt, task, lease,
  ownership, authorize }) {
  if (!repository) return {};
  const binding = executionService.continuationBinding(prompt);
  if (!binding.supported) throw failure("agent_loop_continuation_completion_boundary_unsupported");
  const identity = Object.fromEntries(["tenantScope","taskId","actorIssuer","actorSubjectDigest","employeeId","inputDigest","executionDeadlineAt"].map(key=>[key,task[key]]));
  identity.sessionId = `task:${task.taskId}`;
  identity.routeDigest = groupContentDigest({scope:task.submissionScope,channelId:task.channelId,sourceSystemId:task.sourceSystemId});
  identity.executionBindingDigest = groupContentDigest({binding:binding.digest,provider:Object.fromEntries([
    "providerRouteId","providerCredentialId","baseUrl","provider","apiProtocol","authMode","upstreamDialect","compat",
    "capabilityProfileVersion","model","reasoningEffort"].map(key=>[key,lease[key]]))});
  const owner = Object.fromEntries(["leaseId","workerIdDigest","fencingToken"].map(key=>[key,ownership.lease[key]]));
  await authorize();
  // A claim can yield before the model starts (parallel capacity or paused
  // Group). Attempt count alone is not evidence of executed work.
  const hasProgress=Boolean(task.runtimeEvidence?.requestCount || task.runtimeEvidence?.activitySnapshot?.activities?.length || task.toolEfficiencySource?.calls?.length);
  let head = repository.load({identity,ownership:owner,requireExisting:hasProgress});
  if (head && (head.state.contractVersion!=="reference-execution-continuation.v1" || head.state.bindingDigest!==binding.digest)) throw failure("agent_loop_continuation_invalid");
  if (head && head.fencingToken!==owner.fencingToken) head=repository.adopt({identity,ownership:owner,expected:head});
  const restored = head;
  let authorizedRequestCount = head?.state.loop?.requestCount || 0;
  return {
    ...(restored?.state.loop ? {executionContinuation:restored.state.loop,recoveredPrompt:restored.state.prompt,recoveredBindingDigest:binding.digest} : {}),
    onExecutionContinuation:async loop=>{
      // The shared loop advances requestCount immediately before each Provider
      // attempt (including retry). Revalidate there, not on every local save.
      if (loop.providerPending && loop.requestCount > authorizedRequestCount) {
        await authorize();
        authorizedRequestCount = loop.requestCount;
      }
      if (ownership.isCancellationRequested?.() || ownership.signal?.aborted) throw failure("agent_turn_canceled");
      ownership.refreshCurrentLease();
      // The repository checks canonical identity, deadline and lease/fence
      // before/after synchronous publication. It does not grant Tool access.
      head=repository.save({identity,ownership:owner,expectedRevision:head?.revision||0,
        state:{contractVersion:"reference-execution-continuation.v1",bindingDigest:binding.digest,prompt:restored?.state.prompt||prompt,loop}});
    },
  };
}
function failure(code) { return Object.assign(new Error(code),{code}); }
