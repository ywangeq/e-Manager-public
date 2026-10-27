import crypto from 'node:crypto';
import {normalizeLocalPersonalAutomationInput,localPersonalAutomationOperation} from './local-personal-automation-contract.mjs';
const editable=['employeeId','executionInstruction','intervalSeconds','startAt','expiresAt','maxRuns','timezone'];
const plain={create:editable,list:[],detail:['automationId'],pause:['automationId','expectedRevision'],resume:['automationId','expectedRevision'],disable:['automationId','expectedRevision'],update:['automationId','expectedRevision']};
const token=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(value);
const invalid=()=>{throw Error('personal_automation_request_invalid');};
export function normalizeLocalPersonalAutomationInputV2(value){
 if(!value || !plain[value.action] || !token(value.callerEmployeeId) || !['self','delegate'].includes(value.configScope))invalid();
 const {callerEmployeeId,configScope,...input}=value;
 if(input.action==='update'){
  const allowed=['action',...plain.update,...editable];
  if(Object.keys(input).some(key=>!allowed.includes(key)) || !token(input.automationId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision<1 || !editable.some(key=>Object.hasOwn(input,key)))invalid();
  if(Object.hasOwn(input,'employeeId') && !token(input.employeeId))invalid();
  if(Object.hasOwn(input,'executionInstruction') && (typeof input.executionInstruction!=='string' || !input.executionInstruction.trim() || input.executionInstruction.length>8000))invalid();
  for(const [key,min,max] of [['intervalSeconds',60,2592000],['maxRuns',1,1000]])if(Object.hasOwn(input,key) && (!Number.isSafeInteger(input[key]) || input[key]<min || input[key]>max))invalid();
  for(const key of ['startAt','expiresAt'])if(Object.hasOwn(input,key) && (typeof input[key]!=='string' || !Number.isFinite(Date.parse(input[key])) || new Date(input[key]).toISOString()!==input[key]))invalid();
  if(Object.hasOwn(input,'timezone')){try{if(new Intl.DateTimeFormat('en',{timeZone:input.timezone}).resolvedOptions().timeZone!==input.timezone)invalid();}catch{invalid();}}
 }else normalizeLocalPersonalAutomationInput(input);
 return structuredClone(value);
}
const digest=crypto.createHash('sha256').update('local-personal-automation.v2').digest('hex');
export const LOCAL_PERSONAL_AUTOMATION_DESCRIPTOR_V2=Object.freeze({contractDigest:digest,toolId:'personal-automations',operationId:'local.personal_automation.manage.v2',adapterVersion:'local-personal-automation.v2',credentialMode:'device_local_current_user',risk:'dynamic',
 inputSchema:{type:'object',additionalProperties:false,required:['action','callerEmployeeId','configScope'],properties:{action:{type:'string',enum:Object.keys(plain)},callerEmployeeId:{type:'string'},configScope:{type:'string',enum:['self','delegate']},employeeId:{type:'string'},executionInstruction:{type:'string'},intervalSeconds:{type:'integer'},startAt:{type:'string'},expiresAt:{type:'string'},maxRuns:{type:'integer'},timezone:{type:'string'},automationId:{type:'string'},expectedRevision:{type:'integer'}}},
 resultSchema:{type:'object',required:['ok','status','code','data']},normalizeInput:normalizeLocalPersonalAutomationInputV2,
 normalizeResult(value){if(!value || Object.keys(value).sort().join(',')!=='code,data,ok,status' || typeof value.ok!=='boolean' || value.ok!==(value.status==='completed') || !['completed','blocked','failed','unknown'].includes(value.status) || !/^[a-z0-9_]*$/.test(value.code||''))invalid();return structuredClone(value);},
 resolveOperation(value){normalizeLocalPersonalAutomationInputV2(value);const read=['list','detail'].includes(value.action);return {...operation,action:read?'read':'write',risk:read?'read_only':'controlled_write',sideEffectFree:read,writebackBoundary:read?'none':'workspace_write',writePolicyDigest:digest};}
});
const operation={...localPersonalAutomationOperation,contractDigest:digest,operationId:'local.personal_automation.manage.v2',summary:localPersonalAutomationOperation.summary.replace('其他动作不得携带这些字段。','除update外其他动作不得携带这些字段。')+' create可选targetEmployeeId指定当前用户可用的执行员工，缺省为当前员工；代配需要员工资产delegate能力。update需automationId和expectedRevision，只传要改的executionInstruction/intervalSeconds/startAt/expiresAt/maxRuns/timezone/targetEmployeeId，保存不启动任务。先detail获取revision；有未知或正在提交的任务不得改配置；已有运行历史时执行员工不可更换，请新建安排以保留历史归属。'};
export const localPersonalAutomationRegistrationV2=Object.freeze({name:'personal_automations_v2',platformBuiltin:true,descriptor:LOCAL_PERSONAL_AUTOMATION_DESCRIPTOR_V2,operation});
