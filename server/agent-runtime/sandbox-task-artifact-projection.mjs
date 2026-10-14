import { normalizeArtifactRef } from "./artifact-ref-contract-v1.mjs";

// Metadata of the live, lease-owned task only; no file paths, content or stdout.
export function sandboxTaskArtifactRefs({repository,runtimeTask,taskOwnership,now=new Date()}={}) {
  const taskId=runtimeTask?.taskId || runtimeTask?.id;
  const ownedTask=taskOwnership?.task;
  if(ownedTask?.taskId!==taskId || !ownedTask.tenantScope ||
    (runtimeTask.tenantScope && runtimeTask.tenantScope!==ownedTask.tenantScope))throw Error("sandbox_artifact_context_unavailable");
  const task=repository.canPublishArtifactWithLease({tenantScope:ownedTask.tenantScope,taskId,
    leaseId:taskOwnership.lease?.leaseId,workerIdDigest:taskOwnership.lease?.workerIdDigest,fencingToken:taskOwnership.lease?.fencingToken,now});
  if(!task || task.inputDigest!==runtimeTask.inputDigest)throw Error("sandbox_artifact_context_unavailable");
  return repository.listArtifacts({tenantScope:task.tenantScope,taskId}).flatMap(artifact=>{
    const record=repository.readArtifactForDownload({tenantScope:task.tenantScope,taskId,artifactId:artifact.artifactId,
      employeeId:task.employeeId,actorIssuer:task.actorIssuer,actorSubjectDigest:task.actorSubjectDigest});
    if(!record || record.taskStatus!=="running" || record.retiredAt || record.objectState!=="present" ||
      record.objectSizeBytes!==record.artifact.sizeBytes || Date.parse(record.artifact.expiresAt)<=new Date(now).getTime())return [];
    const ref=normalizeArtifactRef(record.artifact);
    if(ref.taskId!==taskId || ref.employeeId!==task.employeeId)throw Error("sandbox_artifact_context_unavailable");
    return [ref];
  });
}
