import { createDeviceExecutionSessionRegistry } from "./device-execution-session-registry.mjs";
import { createDeviceExecutionDispatchService } from "./device-execution-dispatch-service.mjs";
import { createDeviceExecutionRuntimeTools } from "./device-execution-runtime-tools.mjs";
import { createDeviceExecutionTransport } from "./device-execution-transport.mjs";
import { deviceExecutionAdapterDigest } from "../../desktop-channel-mvp/shared/device-execution-operation-v1.mjs";

// Neutral host assembly. Fixed vendor operations are supplied by the capability
// registry; no vendor or employee branches belong in this service.
export function createDeviceExecutionCenterServices({ repository, operations, resolveActor, resolveRecoverySession,
  isPublished, isManagedHttpsRequest, authorizePlatformOperation = null, authorizeTaskOperation = null, now = () => Date.now(), idempotentEffectService, operationReceiptProjector } = {}) {
  if (!repository?.deviceReads || !Array.isArray(operations) || !operations.length) return null;
  const descriptors = operations.map(entry => entry.descriptor);
  const sessions = createDeviceExecutionSessionRegistry({ resolveActor, adapterDigests: descriptors.map(deviceExecutionAdapterDigest), now });
  const validateLiveContext = async (binding, { tenantScope, ownership, input }) => {
    let task, session;
    try {
      task = repository.canPublishArtifactWithLease({ tenantScope, taskId: binding.taskId, ...ownership, now: new Date(now()) });
      if (!task || task.inputDigest !== binding.taskInputDigest || task.actorSubjectDigest !== binding.actorDigest) return false;
      session = await resolveRecoverySession(task);
    } catch { return false; }
    const entry = operations.find(item => item.descriptor.toolId === binding.toolId && item.descriptor.operationId === binding.operationId &&
      deviceExecutionAdapterDigest(item.descriptor) === binding.adapterDigest);
    if (!entry || isPublished(entry) !== true) return false;
    if(authorizeTaskOperation && await authorizeTaskOperation({task,session,entry})!==true)return false;
    if(entry.platformBuiltin===true && (!authorizePlatformOperation || await authorizePlatformOperation({task,session,entry,input})!==true))return false;
    return sessions.resolveTask({ task, session, adapterDigest: binding.adapterDigest })?.deviceSessionDigest === binding.deviceSessionDigest;
  };
  const dispatch = createDeviceExecutionDispatchService({ attempts: repository.deviceReads, descriptors, validateLiveContext, now });
  const tools = createDeviceExecutionRuntimeTools({ repository, sessionRegistry: sessions, dispatchService: dispatch, operations, isPublished, now, idempotentEffectService, operationReceiptProjector });
  const transport = createDeviceExecutionTransport({ sessions, dispatch, isManagedHttpsRequest });
  return Object.freeze({ tools, transport,
    connection({req,session}) {
      if(isManagedHttpsRequest({requestContext:{req,session}})!==true)return null;
      return sessions.connection({deviceSessionId:req?.headers?.["x-digital-workforce-execution-device"],session});
    },
    bindTask({ task, session, req, created }) {
      const id = req?.headers?.["x-digital-workforce-execution-device"];
      return typeof id === "string" && sessions.bindTask({ deviceSessionId: id, session, task, created });
    },
    close: dispatch.close,
  });
}
