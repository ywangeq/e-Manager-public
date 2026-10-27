import { conversationTaskId } from "../agent-runtime/runtime-task-submission-projector.mjs";

// Read only: absence is not permission to replay a possibly delayed submission.
export async function conversationSubmissionStatus({runtimeTaskService,sessionRepository,route,requestId}) {
  const task=runtimeTaskService.readCanonicalExecutionTask(conversationTaskId({route,requestId}),{tenantScope:route.tenantScope});
  const matches=value=>value && value.tenantScope===route.tenantScope && value.actorIssuer===route.actorIssuer && value.actorSubjectDigest===route.actorSubjectDigest && value.employeeId===route.employeeId && value.channelId===route.channelId;
  if(!matches(task) || task.submissionScope!==`route:${route.routeDigest}`)return {status:"unconfirmed"};
  const stored=await sessionRepository.readVerifiedRoute(task.sessionId);
  if(!matches(stored) || stored.routeDigest!==route.routeDigest)return {status:"unconfirmed"};
  return {status:"submitted",taskId:task.taskId,taskStatus:task.status};
}
