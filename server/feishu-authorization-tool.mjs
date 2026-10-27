import { FEISHU_SCOPED_AUTHORIZATION_TOOL_ID } from "../desktop-channel-mvp/shared/feishu-scoped-authorization.mjs";
import { FEISHU_AUTHORIZATION_TOOL_ID } from '../desktop-channel-mvp/shared/feishu-authorization-operation.mjs';

// Filter the shared platform Device executor; no Provider/CLI/identity bypass.
export function createFeishuAuthorizationTool({executor, task}) {
  const available = executor?.toolDefinitions() || [];
  const name = available.some(item => item.name === 'feishu_authorization_scoped') ? 'feishu_authorization_scoped' : 'feishu_authorization';
  const toolId = name === 'feishu_authorization_scoped' ? FEISHU_SCOPED_AUTHORIZATION_TOOL_ID : FEISHU_AUTHORIZATION_TOOL_ID;
  const definitions = available.filter(item => item.name === name);
  if (!definitions.length || task?.sourceSystemId === 'local-personal-automation') return null;
  return Object.freeze({
    handledToolIds: () => [toolId],
    toolDefinitions: () => definitions,
    safeToolCatalog: () => executor.safeToolCatalog().filter(item => item.name === name),
    safeActivityDescriptor: () => ({kind:'tool',subjectId:toolId,actionCode:name === 'feishu_authorization_scoped' ? 'connection.feishu.scoped-authorization' : 'connection.feishu.authorization'}),
    execute: (call, options) => call.name === name ? executor.execute(call, options)
      : {ok:false,status:'blocked',error:'tool_invocation_blocked'},
    agentResultFor: result => executor.agentResultFor(result),
  });
}
