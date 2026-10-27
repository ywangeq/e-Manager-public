import {CLI_CATALOG_DIGEST, CLI_EXECUTION_DESCRIPTOR, effectiveCliArgv} from './cli-execution-contract.mjs';

// Additive capability: old clients keep cli.execute and its exact digest.
export function normalizeCliReadInput(value) {
  if (!value || Object.keys(value).sort().join(',') !== 'catalogDigest,commands,executableId' ||
    value.executableId !== 'lark-cli' || value.catalogDigest !== CLI_CATALOG_DIGEST ||
    !Array.isArray(value.commands) || !value.commands.length ||
    Buffer.byteLength(JSON.stringify(value)) > 128 * 1024) throw Error('cli_read_input_invalid');
  for (const argv of value.commands) effectiveCliArgv(argv);
  return structuredClone(value);
}

export function cliReadOperation(input) {
  normalizeCliReadInput(input);
  return {toolId:'device-cli', operationId:'cli.read', action:'read', risk:'read_only',
    writebackBoundary:'none', scope:['current_user'], capabilities:['cli.execute'], sideEffectFree:true,
    confirmationPolicy:'not_required', operationIdSource:'contract', contractDigest:CLI_CATALOG_DIGEST,
    writePolicyDigest:CLI_CATALOG_DIGEST,
    summary:'读取本机官方 CLI 数据。commands 是非空的独立argv参数数组列表，不含可执行文件名或shell；批量受现有输入字节、结果总字节和本次执行时限约束，不设命令条数上限。平台在本机逐条使用官方inspect验证风险和参数摘要，只执行read；写入命令被拒绝。无需先调用device_cli的inspect，也不要自行计算operation。已知参数且互不依赖的查询优先合并为一次调用；依赖前一步结果的查询留到下一轮。结果按index对应commands；部分失败时保留已成功结果，只补查失败或未开始项。查询范围、材料选择和何时已有足够证据由Agent决定；不要为凑齐数量扩大检索。旧device_cli仍用于help和受控写入。'};
}

export const CLI_READ_DESCRIPTOR = Object.freeze({toolId:'device-cli', operationId:'cli.read',
  adapterVersion:'official-lark-cli-read.v1', credentialMode:'device_local_current_user', risk:'read',
  inputErrorCodes:Object.freeze(['cli_read_input_invalid', ...CLI_EXECUTION_DESCRIPTOR.inputErrorCodes]),
  inputSchema:{type:'object', additionalProperties:false, required:['executableId','catalogDigest','commands'],
    properties:{executableId:{type:'string', enum:['lark-cli']}, catalogDigest:{type:'string', enum:[CLI_CATALOG_DIGEST]},
      commands:{type:'array', minItems:1, items:{type:'array', minItems:1, maxItems:128, items:{type:'string'}}}}},
  resultSchema:CLI_EXECUTION_DESCRIPTOR.resultSchema, normalizeInput:normalizeCliReadInput,
  normalizeResult:CLI_EXECUTION_DESCRIPTOR.normalizeResult, resolveOperation:cliReadOperation});

export const cliReadRegistration = Object.freeze({name:'device_cli_read', descriptor:CLI_READ_DESCRIPTOR,
  operation:Object.freeze(cliReadOperation({executableId:'lark-cli',catalogDigest:CLI_CATALOG_DIGEST,commands:[['mail']]}))});
