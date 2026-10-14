const VERSION = "personal-automation-output-summary.v1";
export const unavailableAutomationOutputSummary = () => ({ contractVersion: VERSION, state: "unknown", textAvailable: false, artifactCount: 0 });

// Read-only projection from existing canonical result/Artifact authorities.
// Notification state and model prose never establish delivery availability.
export function personalAutomationOutputSummary({ repository, scope, definition, taskId, now }) {
  try {
    const task = repository.get(taskId, { tenantScope: scope.tenantScope });
    if (!task || !definition || task.tenantScope !== scope.tenantScope || task.actorIssuer !== scope.actorIssuer || task.actorSubjectDigest !== scope.actorSubjectDigest ||
      task.employeeId !== definition.employeeId || task.channelId !== "desktop" || !["completed", "failed", "blocked", "rejected", "canceled", "timed_out", "lost"].includes(task.status)) return unavailableAutomationOutputSummary();
    const textAvailable = task.status === "completed" && Boolean(task.sessionId) && repository.hasResultAvailable({ tenantScope: task.tenantScope, taskId });
    const artifactCount = task.status !== "completed" ? 0 : repository.listArtifacts({ tenantScope: task.tenantScope, taskId }).filter(artifact => {
      const record = repository.readArtifactForDownload({ ...scope, employeeId: task.employeeId, taskId, artifactId: artifact.artifactId });
      return record && record.taskStatus === "completed" && !record.retiredAt && record.objectState === "present" &&
        record.objectSizeBytes === record.artifact.sizeBytes && Date.parse(record.artifact.expiresAt) > Date.parse(now);
    }).length;
    return { contractVersion: VERSION, state: textAvailable || artifactCount > 0 ? "available" : "none", textAvailable: Boolean(textAvailable), artifactCount };
  } catch { return unavailableAutomationOutputSummary(); }
}
