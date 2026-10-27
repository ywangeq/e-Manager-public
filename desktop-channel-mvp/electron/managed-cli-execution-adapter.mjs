import {CLI_EXECUTION_DESCRIPTOR,normalizeCliInput} from '../shared/cli-execution-contract.mjs';
import {CLI_READ_DESCRIPTOR,normalizeCliReadInput} from '../shared/cli-read-contract.mjs';

export function officialCliFailureCode(response) {
  if (!response?.failed && response?.value?.ok !== false) return '';
  const category=response.value?.error?.type || response.value?.error?.category;
  const outputCode=response.value?.error?.code;
  if (category==='policy' && outputCode==='cli_read_only_required') return outputCode;
  if (category==='execution' && ['cli_timeout','cli_output_too_large','cli_unavailable','cli_result_invalid','cli_query_failed'].includes(outputCode)) return outputCode;
  return category==='authorization' ? 'cli_permission_denied' : category==='authentication' ? 'cli_authorization_required'
    : category==='config' ? 'cli_not_configured'
    : category==='output' && ['cli_output_too_large','cli_output_format_not_supported','cli_result_invalid','group_cli_output_path_invalid','group_cli_output_read_failed'].includes(outputCode) ? outputCode : 'cli_query_failed';
}

export function createManagedCliReadAdapter({cli,connection}) {
  return Object.freeze({...CLI_READ_DESCRIPTOR,
    async execute(value,{signal} = {}) {
      const input=normalizeCliReadInput(value);
      const generation=connection.associationGeneration?.();
      try {
        const responses=await connection.executeAssociatedOperation(() => cli.readCommands(input.commands,{signal}),{signal});
        for (const response of responses) connection.observeCliResult?.(response,generation);
        const results=responses.map((response,index)=>({index,ok:!response.failed && response.value?.ok!==false,
          code:officialCliFailureCode(response),data:response.value}));
        const ok=results.length===input.commands.length && results.every(result=>result.ok);
        return {ok,status:ok?'completed':'failed',code:ok?'':results.find(result=>!result.ok)?.code || 'cli_result_invalid',
          data:{results,notStartedCount:input.commands.length-results.length}};
      } catch(error) {
        return managedCliExceptionResult(error);
      }
    },
  });
}

// Official CLI owns schemas, permissions and refresh. This adapter only binds
// the current Group account and transports structured private results.
export function createManagedCliExecutionAdapter({cli,connection}) {
  return Object.freeze({...CLI_EXECUTION_DESCRIPTOR,
    async execute(value,{signal}) {
      const input=normalizeCliInput(value);
      const generation=connection.associationGeneration?.();
      const write=input.mode==='execute' && input.operation.risk!=='read';
      try {
        const call=() => input.mode==='help' ? cli.help(input.argv,{signal}) : input.mode==='inspect'
          ? cli.inspect(input.argv,{signal}) : cli.execute(input.argv,input.operation,{signal});
        const response=input.mode==='execute' ? await connection.executeAssociatedOperation(call,{signal}) : await call();
        if (input.mode === 'execute') connection.observeCliResult?.(response,generation);
        const category=response.value?.error?.type || response.value?.error?.category;
        if (response.failed || response.value?.ok===false) {
          const definitive=['validation','authentication','authorization','config','policy','confirmation'].includes(category);
          const code=officialCliFailureCode(response);
          return {ok:false,status:write && !definitive ? 'unknown' : 'failed',code,data:response.value};
        }
        if (input.mode === 'inspect' && response.value?.ok !== true) return {ok:false,status:write ? 'unknown' : 'failed',code:'cli_result_invalid',data:null};
        return {ok:true,status:'completed',code:'',data:response.value};
      } catch(error) {
        return managedCliExceptionResult(error,write);
      }
    },
  });
}

function managedCliExceptionResult(error,write=false) {
  const code=['cli_authorization_required','cli_post_verification_unavailable','cli_resources_invalid','cli_resources_unavailable','cli_center_identity_unavailable','cli_verification_required','cli_verification_unavailable','cli_account_mismatch','cli_not_configured','cli_permission_denied','cli_not_connected','cli_authorization_in_progress','cli_actor_changed','cli_canceled','cli_timeout','cli_output_too_large','cli_unavailable','cli_arguments_invalid'].includes(error?.code || error?.message)
    ? error.code || error.message : 'cli_query_failed';
  return {ok:false,status:['cli_resources_invalid','cli_resources_unavailable','cli_center_identity_unavailable','cli_verification_required','cli_verification_unavailable','cli_account_mismatch','cli_not_configured','cli_permission_denied','cli_not_connected','cli_authorization_in_progress','cli_arguments_invalid'].includes(code) ? 'blocked' : write ? 'unknown' : 'failed',code,data:null};
}
