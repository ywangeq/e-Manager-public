import { FEISHU_PERMISSIONS, FEISHU_BATCH_EXCLUDED_SCOPES } from './feishu-authorization-scopes.mjs';

export const FEISHU_SCOPE_CATALOG = Object.freeze([...new Set(FEISHU_PERMISSIONS.flatMap(item => item.scopes))].sort());
export function normalizeFeishuScopes(scopes) {
  if (!Array.isArray(scopes) || !scopes.length || scopes.length > 300 || new Set(scopes).size !== scopes.length ||
      !scopes.every(scope => FEISHU_SCOPE_CATALOG.includes(scope))) throw Error('connection_scopes_invalid');
  return [...scopes];
}
// A diagnostic projection, never a replacement for target-system authorization.
export function feishuScopePlan(permissions, value) {
  const scopes = normalizeFeishuScopes(value);
  const states = new Map((permissions?.items || []).flatMap(item => item.scopeStates || []).map(item => [item.scope, item]));
  const missingApplicationScopes = [], missingUserScopes = [], readyScopes = [], unknownScopes = [], unsupportedScopes = [];
  for (const scope of scopes) {
    const state = states.get(scope);
    if (!state || !['enabled','not_enabled'].includes(state.appState)) unknownScopes.push(scope);
    else if (state.appState === 'not_enabled') missingApplicationScopes.push(scope);
    else if (state.userState === 'granted') readyScopes.push(scope);
    else if (FEISHU_BATCH_EXCLUDED_SCOPES.includes(scope)) unsupportedScopes.push(scope);
    else if (state.userState === 'needs_authorization') missingUserScopes.push(scope);
    else unknownScopes.push(scope);
  }
  const nextAction = unknownScopes.length ? 'inspect' : unsupportedScopes.length ? 'unsupported'
    : missingApplicationScopes.length ? 'application' : missingUserScopes.length ? 'begin' : 'ready';
  return { scopes, missingApplicationScopes, missingUserScopes, readyScopes, unknownScopes, unsupportedScopes, nextAction };
}

export const FEISHU_SCOPED_AUTHORIZATION_TOOL_ID = 'device-connection-scoped-authorization';
export function normalizeScopedAuthorizationInput(value) {
  if (!value || Object.keys(value).sort().join(',') !== 'action,scopes' || !['status','request'].includes(value.action)) throw Error('connection_scopes_invalid');
  return { action: value.action, scopes: normalizeFeishuScopes(value.scopes) };
}
const phases = ['ready','application_required','user_consent_required','unavailable','unsupported'];
export const FEISHU_SCOPED_AUTHORIZATION_DESCRIPTOR = Object.freeze({
  toolId: FEISHU_SCOPED_AUTHORIZATION_TOOL_ID, operationId: 'connection.feishu.scoped-authorization',
  adapterVersion: 'feishu-scoped-authorization.v2', credentialMode: 'device_local_current_user',
  inputErrorCodes: ['connection_scopes_invalid'],
  inputSchema: {type:'object',additionalProperties:false,required:['action','scopes'],properties:{
    action:{type:'string',enum:['status','request']},scopes:{type:'array',items:{type:'string',enum:FEISHU_SCOPE_CATALOG},minItems:1,maxItems:300,uniqueItems:true},
  }},
  resultSchema:{type:'object',required:['ok','status','code','data']},normalizeInput:normalizeScopedAuthorizationInput,
  normalizeResult(value) {
    if (!value || Object.keys(value).sort().join(',') !== 'code,data,ok,status' || typeof value.ok !== 'boolean' ||
        value.status !== (value.ok ? 'completed' : 'blocked') || value.code !== (value.ok ? '' : 'connection_authorization_unavailable') ||
        !value.data || Object.keys(value.data).sort().join(',') !== 'phase,requiresUserAction' || !phases.includes(value.data.phase) ||
        typeof value.data.requiresUserAction !== 'boolean' || value.data.requiresUserAction !== (value.data.phase !== 'ready') ||
        value.ok !== ['ready','application_required','user_consent_required'].includes(value.data.phase)) throw Error('connection_authorization_result_invalid');
    return structuredClone(value);
  },
});
export const feishuScopedAuthorizationRegistration = Object.freeze({name:'feishu_authorization_scoped',platformBuiltin:true,
  descriptor:FEISHU_SCOPED_AUTHORIZATION_DESCRIPTOR,operation:{
    toolId:FEISHU_SCOPED_AUTHORIZATION_TOOL_ID,operationId:FEISHU_SCOPED_AUTHORIZATION_DESCRIPTOR.operationId,
    action:'read',risk:'read_only',writebackBoundary:'none',scope:['current_user'],capabilities:['connection.authorization.prepare'],
    summary:'检查本次操作明确需要的飞书用户身份权限，只传CLI inspect/help或结构化权限错误中确认的具体scopes；不能扩大为整个业务组，也不能猜测权限。按实时检查自动区分应用尚未开通用户身份API、当前用户尚未同意。request仅在本机准备当前缺失项的申请入口；开通/扫码不是授权成功，必须回读。未知时先检查，不改用机器人/应用身份，不把资源访问403当作缺少OAuth权限。授权后让用户明确继续任务，未知写入不得重放。链接、二维码只在本机显示。',
  }});
