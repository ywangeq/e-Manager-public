import {CLI_EXECUTION_DESCRIPTOR,normalizeCliInput} from '../shared/cli-execution-contract.mjs';

export function officialCliFailureCode(response) {
  if (!response?.failed && response?.value?.ok !== false) return '';
  const category=response.value?.error?.type || response.value?.error?.category;
  const outputCode=response.value?.error?.code;
  return category==='authorization' ? 'cli_permission_denied' : category==='authentication' ? 'cli_authorization_required'
    : category==='config' ? 'cli_not_configured'
    : category==='output' && ['cli_output_too_large','cli_output_format_not_supported','cli_result_invalid','group_cli_output_path_invalid','group_cli_output_read_failed'].includes(outputCode) ? outputCode : 'cli_query_failed';
}

// Official CLI owns schemas, permissions and refresh. This adapter only binds
// the current Group account and transports structured private results.
export function createManagedCliExecutionAdapter({cli,connection}) {
  return Object.freeze({...CLI_EXECUTION_DESCRIPTOR,
    async execute(value,{signal}) {
      const input=normalizeCliInput(value);
      const write=input.mode==='execute' && input.operation.risk!=='read';
      try {
        const call=() => input.mode==='help' ? cli.help(input.argv,{signal}) : input.mode==='inspect'
          ? cli.inspect(input.argv,{signal}) : cli.execute(input.argv,input.operation,{signal});
        const response=input.mode==='execute' ? await connection.executeAssociatedOperation(call,{signal}) : await call();
        const category=response.value?.error?.type || response.value?.error?.category;
        if (response.failed || response.value?.ok===false) {
          const definitive=['validation','authentication','authorization','config','policy','confirmation'].includes(category);
          const code=officialCliFailureCode(response);
          return {ok:false,status:write && !definitive ? 'unknown' : 'failed',code,data:response.value};
        }
        if (input.mode === 'inspect' && response.value?.ok !== true) return {ok:false,status:write ? 'unknown' : 'failed',code:'cli_result_invalid',data:null};
        return {ok:true,status:'completed',code:'',data:response.value};
      } catch(error) {
        const code=['cli_not_connected','cli_authorization_in_progress','cli_actor_changed','cli_canceled','cli_timeout','cli_output_too_large','cli_unavailable','cli_arguments_invalid'].includes(error?.code || error?.message)
          ? error.code || error.message : 'cli_query_failed';
        return {ok:false,status:['cli_not_connected','cli_authorization_in_progress','cli_arguments_invalid'].includes(code) ? 'blocked' : write ? 'unknown' : 'failed',code,data:null};
      }
    },
  });
}
