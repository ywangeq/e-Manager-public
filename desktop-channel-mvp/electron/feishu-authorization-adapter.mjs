import { FEISHU_AUTHORIZATION_DESCRIPTOR, normalizeFeishuAuthorizationInput } from '../shared/feishu-authorization-operation.mjs';

// Only safe readiness crosses the Device result channel. URLs/QR stay in the
// actor-bound main-process service and are fetched by the local renderer IPC.
export function createFeishuAuthorizationAdapter({ authorization }) {
  return Object.freeze({...FEISHU_AUTHORIZATION_DESCRIPTOR, async execute(input, {signal} = {}) {
    const value = normalizeFeishuAuthorizationInput(input);
    let snapshot;
    try {
      if (signal?.aborted) throw Error();
      snapshot = await authorization.request({action:'inspect'});
      if (signal?.aborted || !snapshot?.ok || snapshot.setup?.app !== 'configured') throw Error();
      const items = snapshot.permissions?.items?.filter(item => value.permissions.includes(item.id)) || [];
      const ready = items.length === value.permissions.length && items.every(item => value.permissionType === 'application'
        ? item.scopeStates.every(scope => scope.appState === 'enabled') : item.state === 'granted');
      if (value.action === 'request' && !ready) {
        snapshot = await authorization.request({action:value.permissionType === 'application' ? 'application' : 'begin',permissions:value.permissions}, {signal});
        if (signal?.aborted) throw Error();
        if (!snapshot?.ok || !['waiting','application_waiting','application_ready','already_authorized','needs_app_permission','existing_login_unverified'].includes(snapshot.phase)) throw Error();
      }
      return {ok:true,status:'completed',code:'',data:{phase:ready?'ready':value.action === 'request'?'entry_prepared':'unavailable',requiresUserAction:!ready}};
    } catch {
      return {ok:false,status:'blocked',code:'connection_authorization_unavailable',data:{phase:'unavailable',requiresUserAction:true}};
    }
  }});
}
