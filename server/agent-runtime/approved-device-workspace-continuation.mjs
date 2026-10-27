import crypto from "node:crypto";
import { normalizeTaskMaterialBindingDescriptor } from "./task-material-binding.mjs";

const ADAPTER = "approved-device-workspace-continuation.v1";
const unavailable = () => Object.assign(new Error("tool_confirmation_source_unavailable"), { code: "tool_confirmation_source_unavailable" });
const isApprovedDeviceWorkspaceContinuation = value => value?.sourceKind === "predecessor_task_input" && value.adapterId === ADAPTER;

function approvedDeviceWorkspaceDescriptor(source) {
  const binding = source?.nativeBinding;
  if (!binding || binding.sourceKind !== "device_workspace_input" || !/^[a-f0-9]{64}$/.test(binding.payload?.workspaceInputDigest || "")) throw unavailable();
  return normalizeTaskMaterialBindingDescriptor({ contractVersion: "task-material-binding-descriptor.v1",
    sourceKind: "predecessor_task_input", adapterId: ADAPTER, sourceTaskId: source.taskId,
    sourceBindingDigest: binding.bindingDigest, expiresAt: binding.expiresAt,
    sourceIdentityDigest: crypto.createHash("sha256").update(JSON.stringify([ADAPTER, source.taskId, binding.bindingDigest])).digest("hex") });
}

function verifyApprovedDeviceWorkspaceContinuation(binding, source) {
  const expected = approvedDeviceWorkspaceDescriptor(source);
  if (!isApprovedDeviceWorkspaceContinuation(binding) || Object.keys(expected).filter(key => key !== "contractVersion").some(key => binding[key] !== expected[key])) {
    throw unavailable();
  }
  return source;
}
export { approvedDeviceWorkspaceDescriptor, isApprovedDeviceWorkspaceContinuation, verifyApprovedDeviceWorkspaceContinuation };
