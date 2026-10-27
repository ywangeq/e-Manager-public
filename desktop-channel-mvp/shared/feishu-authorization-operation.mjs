import { FEISHU_PERMISSIONS } from './feishu-authorization-scopes.mjs';

const groups = FEISHU_PERMISSIONS.map(item => item.id);
export const FEISHU_AUTHORIZATION_TOOL_ID = 'device-connection-authorization';
export function normalizeFeishuAuthorizationInput(value) {
  if (!value || Object.keys(value).sort().join(',') !== 'action,permissionType,permissions' ||
    !['status','request'].includes(value.action) || !['user','application'].includes(value.permissionType) ||
    !Array.isArray(value.permissions) || !value.permissions.length || value.permissions.length > groups.length ||
    new Set(value.permissions).size !== value.permissions.length || !value.permissions.every(id => groups.includes(id))) throw Error('connection_authorization_input_invalid');
  return structuredClone(value);
}
export const feishuAuthorizationOperation = Object.freeze({
  toolId: FEISHU_AUTHORIZATION_TOOL_ID, operationId: 'connection.feishu.authorization', action: 'read', risk: 'read_only',
  writebackBoundary: 'none', scope: ['current_user'], capabilities: ['connection.authorization.prepare'],
  summary: '检查或在当前用户本机展示飞书权限申请入口、链接和二维码。permissions只选本次任务需要的业务组；permissionType=user代表用户同意，application代表应用尚未开通的用户身份API权限。request只准备入口，必须由用户在飞书确认，必要时等待管理员审批，不代表授权成功，不执行邮件等业务操作。链接和二维码只在本机授权窗口展示，不返回给模型；告知用户查看授权窗口即可。',
});
export const FEISHU_AUTHORIZATION_DESCRIPTOR = Object.freeze({
  toolId: FEISHU_AUTHORIZATION_TOOL_ID, operationId: feishuAuthorizationOperation.operationId,
  adapterVersion: 'feishu-connection-authorization.v1', credentialMode: 'device_local_current_user',
  inputErrorCodes: ['connection_authorization_input_invalid'],
  inputSchema: {type:'object',additionalProperties:false,required:['action','permissionType','permissions'],properties:{
    action:{type:'string',enum:['status','request']},permissionType:{type:'string',enum:['user','application']},
    permissions:{type:'array',items:{type:'string',enum:groups},minItems:1,maxItems:groups.length},
  }},
  resultSchema: {type:'object',required:['ok','status','code','data']}, normalizeInput: normalizeFeishuAuthorizationInput,
  normalizeResult(value) {
    const phases = ['ready','entry_prepared','unavailable'];
    if (!value || Object.keys(value).sort().join(',') !== 'code,data,ok,status' || typeof value.ok !== 'boolean' ||
      !['completed','blocked'].includes(value.status) || value.ok !== (value.status === 'completed') ||
      value.code !== (value.ok ? '' : 'connection_authorization_unavailable') || !value.data ||
      Object.keys(value.data).sort().join(',') !== 'phase,requiresUserAction' || !phases.includes(value.data.phase) ||
      typeof value.data.requiresUserAction !== 'boolean') throw Error('connection_authorization_result_invalid');
    return structuredClone(value);
  },
});
export const feishuAuthorizationRegistration = Object.freeze({ name:'feishu_authorization',platformBuiltin:true,
  descriptor:FEISHU_AUTHORIZATION_DESCRIPTOR,operation:feishuAuthorizationOperation });
