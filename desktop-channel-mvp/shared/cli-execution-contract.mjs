import crypto from 'node:crypto';
import build from './lark-cli-build.cjs';

export const CLI_TOOL_ID = 'device-cli';
export const CLI_CATALOG_DIGEST = `sha256:${crypto.createHash('sha256').update(JSON.stringify(build.LARK_CLI_BUILD)).digest('hex')}`;
const metadataFields = ['path','domain','risk','argvDigest'];
export function effectiveCliArgv(argv, mode = 'execute') {
  if (!Array.isArray(argv) || !argv.length || argv.length > 128 ||
    !argv.every(value => typeof value === 'string' && !value.includes('\0')) ||
    Buffer.byteLength(JSON.stringify(argv)) > 128 * 1024) throw new Error('cli_arguments_invalid');
  const seen = new Set();
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index], match = /^--(as|format)(?:=(.*))?$/.exec(value);
    if (match) {
      const setting = match[2] === undefined ? argv[++index] : match[2];
      if (seen.has(match[1]) || setting !== (match[1] === 'as' ? 'user' : 'json')) throw new Error('cli_managed_flag_invalid');
      seen.add(match[1]);
    }
  }
  // Keep business argument values intact, including values that look like
  // flags. A fixed trailing identity/output overrides the same official flags.
  const args = mode === 'help' && ['--help','-h'].includes(argv.at(-1)) ? argv.slice(0,-1) : [...argv];
  if (!args.length || ['auth','config','profile','update','install','skills','event'].includes(args[0]) ||
    args.some(value => value === '--' || value === '-q' || /^--(?:profile|jq|api-base|config|output-format|dry-run)(?:=|$)/.test(value))) throw new Error('cli_arguments_invalid');
  if (mode === 'help') {
    if (!args.every(value => /^(?:[a-z][a-z0-9-]*|\+[a-z][a-z0-9-]*)$/.test(value))) throw new Error('cli_help_arguments_invalid');
    return [...args,'--help'];
  }
  return [...args,'--as','user','--format','json'];
}
export function cliArgvDigest(argv) {
  const encoded = JSON.stringify(effectiveCliArgv(argv)).replace(/[<>&\u2028\u2029]/g, value => `\\u${value.charCodeAt(0).toString(16).padStart(4,'0')}`);
  return crypto.createHash('sha256').update(encoded).digest('hex');
}
export function normalizeCliInput(input) {
  if (!input || Object.keys(input).sort().join(',') !== 'argv,catalogDigest,executableId,mode,operation') throw new Error('cli_input_shape_invalid');
  if (input.executableId !== 'lark-cli') throw new Error('cli_executable_invalid');
  if (input.catalogDigest !== CLI_CATALOG_DIGEST) throw new Error('cli_catalog_digest_invalid');
  if (!['help','inspect','execute'].includes(input.mode)) throw new Error('cli_mode_invalid');
  effectiveCliArgv(input.argv, input.mode);
  if (input.mode !== 'execute') { if (input.operation !== null) throw new Error('cli_inspection_operation_invalid'); }
  else {
    const value = input.operation;
    if (!value || Object.keys(value).sort().join(',') !== [...metadataFields].sort().join(',') ||
      !['read','write','high-risk-write'].includes(value.risk) || !/^[a-z][a-z0-9-]*$/.test(value.domain) ||
      !/^[a-z0-9+/_-]{1,240}$/.test(value.path) || value.argvDigest !== cliArgvDigest(input.argv)) throw new Error('cli_operation_metadata_invalid');
  }
  return structuredClone(input);
}
export function cliOperation(input) {
  normalizeCliInput(input);
  const risk = input.mode === 'execute' ? input.operation.risk : 'read';
  return { toolId:CLI_TOOL_ID,operationId:'cli.execute',action:risk === 'read' ? 'read' : 'write',
    risk:risk === 'read' ? 'read_only' : risk === 'write' ? 'controlled_write' : 'high_impact_write',
    writebackBoundary:risk === 'read' ? 'none' : 'external_write',scope:['current_user'],capabilities:['cli.execute'],
    sideEffectFree:risk === 'read',confirmationPolicy:risk === 'high-risk-write' ? 'explicit_per_call' : risk === 'write' ? 'operation_allowlist' : 'not_required',
    operationIdSource:'contract',contractDigest:CLI_CATALOG_DIGEST,writePolicyDigest:CLI_CATALOG_DIGEST,
    summary:'执行已登记的本机官方CLI。argv是参数数组，不包含lark-cli可执行文件名或shell命令。help只传命令路径（可带末尾--help）；help和inspect的operation必须为null。inspect检查目标命令，execute必须原样使用inspect返回的operation及相同argv，不自行计算摘要。平台固定当前用户和JSON输出，官方--as user及--format json也可使用。查询条件、时间范围、排序覆盖、分页和正文读取由Agent自主选择。失败不代表成功空结果。' };
}
const operationSchema = {type:['object','null'],additionalProperties:false,properties:{path:{type:'string'},domain:{type:'string'},risk:{type:'string',enum:['read','write','high-risk-write']},argvDigest:{type:'string'}},required:metadataFields};
export const CLI_EXECUTION_DESCRIPTOR = Object.freeze({toolId:CLI_TOOL_ID,operationId:'cli.execute',adapterVersion:'official-lark-cli-1.0.97-v2',credentialMode:'device_local_current_user',risk:'dynamic',
  inputErrorCodes:Object.freeze(['cli_input_shape_invalid','cli_executable_invalid','cli_catalog_digest_invalid','cli_mode_invalid','cli_arguments_invalid','cli_managed_flag_invalid','cli_help_arguments_invalid','cli_inspection_operation_invalid','cli_operation_metadata_invalid']),
  inputSchema:{type:'object',additionalProperties:false,properties:{executableId:{type:'string',enum:['lark-cli']},catalogDigest:{type:'string',enum:[CLI_CATALOG_DIGEST]},mode:{type:'string',enum:['help','inspect','execute']},argv:{type:'array',items:{type:'string'},minItems:1},operation:operationSchema},required:['executableId','catalogDigest','mode','argv','operation']},
  resultSchema:{type:'object',required:['ok','status','code','data']},normalizeInput:normalizeCliInput,
  normalizeResult(value) {
    if (!value || Object.keys(value).sort().join(',') !== 'code,data,ok,status' || typeof value.ok !== 'boolean' ||
      (value.ok !== (value.status === 'completed')) || (value.ok && value.code !== '') || (!value.ok && !value.code) ||
      !['completed','failed','blocked','unknown'].includes(value.status) || typeof value.code !== 'string' || !/^[a-z0-9_]*$/.test(value.code)) throw new Error('cli_result_invalid');
    return structuredClone(value);
  },resolveOperation:cliOperation });
