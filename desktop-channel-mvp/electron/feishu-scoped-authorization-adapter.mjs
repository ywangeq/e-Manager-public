import { FEISHU_SCOPED_AUTHORIZATION_DESCRIPTOR, normalizeScopedAuthorizationInput, feishuScopePlan } from '../shared/feishu-scoped-authorization.mjs';

export function createFeishuScopedAuthorizationAdapter({authorization}) {
  return Object.freeze({...FEISHU_SCOPED_AUTHORIZATION_DESCRIPTOR, async execute(input, {signal} = {}) {
    const value = normalizeScopedAuthorizationInput(input);
    const blocked = {ok:false,status:'blocked',code:'connection_authorization_unavailable',data:{phase:'unavailable',requiresUserAction:true}};
    try {
      if (signal?.aborted) return blocked;
      let snapshot = await authorization.request({action:'inspect'});
      if (signal?.aborted || !snapshot?.ok || snapshot.setup?.app !== 'configured') return blocked;
      const plan = feishuScopePlan(snapshot.permissions, value.scopes);
      if (plan.nextAction === 'inspect') return blocked;
      if (plan.nextAction === 'unsupported') return {...blocked,data:{phase:'unsupported',requiresUserAction:true}};
      if (value.action === 'request' && plan.nextAction !== 'ready') {
        snapshot = await authorization.request({action:'request_scopes',scopes:value.scopes}, {signal});
        if (signal?.aborted || !snapshot?.ok || !['waiting','application_waiting','application_ready','already_authorized','needs_app_permission'].includes(snapshot.phase)) return blocked;
      }
      const finalPlan = feishuScopePlan(snapshot.permissions, value.scopes);
      const phase = finalPlan.nextAction === 'ready' ? 'ready' : finalPlan.nextAction === 'application' ? 'application_required' : finalPlan.nextAction === 'begin' ? 'user_consent_required' : 'unavailable';
      if (phase === 'unavailable') return blocked;
      return {ok:true,status:'completed',code:'',data:{phase,requiresUserAction:phase !== 'ready'}};
    } catch { return blocked; }
  }});
}
