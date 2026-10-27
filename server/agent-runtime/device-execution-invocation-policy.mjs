import { isDeepStrictEqual } from 'node:util';
import { CLI_TOOL_ID, cliOperation } from '../../desktop-channel-mvp/shared/cli-execution-contract.mjs';
import {cliReadOperation} from '../../desktop-channel-mvp/shared/cli-read-contract.mjs';
import { openApiToolInvocationCheck } from './openapi-tool-executor.mjs';

// Reuse the platform's structured capability/risk/confirmation policy. The
// owning CLI adapter rechecks official command risk before any external effect.
export function deviceExecutionInvocationCheck({employee = {},toolCall = {},operation,...context} = {}) {
  const binding = (employee.toolBindings || employee.tools || []).find(value => (value.toolId || value.id) === CLI_TOOL_ID && value.enabled === true);
  const blocked = {status:'blocked',reason:'tool_invocation_not_allowed',nextGate:'本机CLI调用未通过结构化权限校验。'};
  if (!binding || binding.credentialMode !== 'device_local_current_user') return blocked;
  try {
    const resolveOperation=operation?.operationId==='cli.read'?cliReadOperation:cliOperation;
    const expected = {...resolveOperation(toolCall.arguments),toolName:toolCall.name};
    if (!isDeepStrictEqual(operation, expected)) return blocked;
    if (expected.risk !== 'read_only' && binding.writebackBoundary !== 'external_write') return blocked;
    return openApiToolInvocationCheck({...context,binding,operation:expected,toolCall,allOperations:[expected]});
  } catch { return blocked; }
}
