import { classifyCenterSessionIdentity } from "./center-session-identity.mjs";
import { awaitAbortableOperation } from '../shared/abortable-operation.mjs';

// The current Center session owns enterprise identity. Network/5xx failures are
// unavailable evidence; only explicit rejection or identity drift means absent.
export function createFeishuCenterIdentityReader({request,actorContext,isExpectedActor,normalizeActorKey}) {
  return async ({signal} = {}) => {
    const actor = actorContext();
    if (!actor?.key || !isExpectedActor(actor.key,actor.version)) return null;
    const requestSignal=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(10_000)]);
    try {
      const response=await awaitAbortableOperation(request('/api/me',{signal:requestSignal,headers:{Accept:'application/json'}}),requestSignal);
      if ([401,403].includes(response.status)) return null;
      if (!response.ok) throw Error();
      const data=await awaitAbortableOperation(response.json(),requestSignal);
      if (!isExpectedActor(actor.key,actor.version)) return null;
      const identity=classifyCenterSessionIdentity({response,data});
      if(identity.status==="rejected")return null;
      if(identity.status!=="valid")throw Error();
      const current=identity.session;
      const key=normalizeActorKey(current.employeeId || current.email || current.feishuUserId || current.employeeNo || '').toLowerCase();
      if (key !== actor.key) return null;
      return {key,version:actor.version,identitySource:current.identitySource,email:current.email,
        feishuUserId:current.feishuUserId,feishuUnionId:current.feishuUnionId};
    } catch {
      const code=signal?.aborted ? 'feishu_identity_check_canceled' : 'feishu_center_identity_unavailable';
      throw Object.assign(new Error(code),{code});
    }
  };
}
