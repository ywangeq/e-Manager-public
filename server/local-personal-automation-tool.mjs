import { LOCAL_PERSONAL_AUTOMATION_DESCRIPTOR, normalizeLocalPersonalAutomationInput } from '../desktop-channel-mvp/shared/local-personal-automation-contract.mjs';
import { normalizeLocalPersonalAutomationInputV2 } from '../desktop-channel-mvp/shared/local-personal-automation-contract-v2.mjs';
import { localScheduleConfigScope } from '../desktop-channel-mvp/shared/local-schedule-config-scope.mjs';
import { deviceExecutionFailureMessage } from '../desktop-channel-mvp/shared/device-operation-failures.mjs';

const failures=Object.freeze({
  personal_automation_request_invalid:'定时任务参数不符合约定。请核对必填字段、至少60秒的间隔、1至1000次的次数，以及包含毫秒的UTC ISO时间；未提交创建。',
  personal_automation_authorization_changed:'当前身份、员工或权限快照校验不一致；未提交本次操作。请核对企业登录及员工授权。',
  personal_automation_authorization_check_failed:'无法完成定时任务授权校验；未提交本次操作。不能据此认定权限已变化。',
  personal_automation_scope_denied:'当前助理无权为所选员工配置定时任务；未提交本次操作。',
  personal_automation_scheduled_action_forbidden:'定时执行中不能新建、修改或恢复其他定时安排；请从普通对话发起。',
  personal_automation_client_update_required:'当前桌面端不支持修改已有定时安排，请更新Group Studio。',
  personal_automation_execution_failed:'定时任务工具执行异常，结果尚未确认；请先查询任务列表，避免重复创建。',
  personal_automation_result_invalid:'定时任务结果处理失败，保存结果尚未确认；请先查询任务列表，避免重复创建。',
});
const reject=code=>{throw Object.assign(Error(code),{code});};

// Model arguments describe local configuration, never caller identity or authority.
// V1 remains a bounded compatibility path for installed clients through beta104.
export function createLocalPersonalAutomationTool({executor,task,service,session,resolveCaller=()=>({id:task?.employeeId}),availableTargets=()=>[{id:task?.employeeId}]}){
  const definition=executor?.toolDefinitions().find(d=>d.name==='personal_automations_v2') || executor?.toolDefinitions().find(d=>d.name==='personal_automations');
  if(!definition)return null;
  const v2=definition.name==='personal_automations_v2';
  const scheduled=task?.sourceSystemId==='local-personal-automation';
  const caller=resolveCaller();
  const targets=availableTargets().filter(item=>localScheduleConfigScope(caller)==='delegate' || item.id===task?.employeeId);
  const properties={...definition.parameters.properties};
  for(const field of ['employeeId','callerEmployeeId','configScope'])delete properties[field];
  if(v2)properties.targetEmployeeId={type:'string',enum:targets.map(item=>item.id),description:'执行员工；仅create/update可用。缺省创建给当前员工，修改时保留原执行员工。可选员工：'+targets.map(item=>`${item.name||item.id} (${item.id})`).join('、')};
  properties.action={...properties.action,enum:scheduled?['list','detail','pause','disable']:properties.action.enum};
  const definitions=[{...definition,name:'personal_automations',strict:false,parameters:{...definition.parameters,properties,required:definition.parameters.required.filter(key=>!['callerEmployeeId','configScope','employeeId'].includes(key))}}];
  const failure=error=>({ok:false,status:'blocked',toolId:LOCAL_PERSONAL_AUTOMATION_DESCRIPTOR.toolId,error,safeSummary:`${error}: ${failures[error]}`});
  return Object.freeze({toolDefinitions:()=>definitions,
    safeToolCatalog:()=>executor.safeToolCatalog().filter(d=>d.name===definition.name).map(d=>({...d,name:'personal_automations'})),
    safeActivityDescriptor:()=>({kind:'tool',subjectId:'personal-automations',actionCode:'local.personal_automation.manage'}),
    async execute(call,options={}){
      let phase='request';
      try{
        if(call.name!=='personal_automations')reject('personal_automation_request_invalid');
        if((options.runtimeTask?.taskId||options.runtimeTask?.id)!==task.taskId)reject('personal_automation_authorization_changed');
        const raw=call.arguments||{};
        if(['authorization','employeeId','callerEmployeeId','configScope'].some(key=>Object.hasOwn(raw,key)))reject('personal_automation_request_invalid');
        if(scheduled && !['list','detail','pause','disable'].includes(raw.action))reject('personal_automation_scheduled_action_forbidden');
        phase='authorization';
        await service.authorizeConversation(session,task.taskId);
        const current=resolveCaller();if(current?.id!==task.employeeId)reject('personal_automation_authorization_changed');
        phase='request';
        const scope=localScheduleConfigScope(current),{targetEmployeeId,...command}=raw;
        if(Object.hasOwn(raw,'targetEmployeeId') && (!v2 || !['create','update'].includes(raw.action)))reject('personal_automation_request_invalid');
        const target=raw.action==='create'?(targetEmployeeId??task.employeeId):targetEmployeeId;
        if(target!==undefined && (!availableTargets().some(item=>item.id===target) || scope!=='delegate' && target!==task.employeeId))reject('personal_automation_scope_denied');
        // Legacy wire cannot carry a read/write scope. Keep self creation and
        // filtered reads; require upgrade for mutations of existing definitions.
        if(!v2 && !['create','list','detail'].includes(raw.action))return failure('personal_automation_client_update_required');
        const args=v2?normalizeLocalPersonalAutomationInputV2({...command,...(target!==undefined?{employeeId:target}:{}),callerEmployeeId:task.employeeId,configScope:scope})
          :normalizeLocalPersonalAutomationInput({...command,...(raw.action==='create'?{employeeId:task.employeeId}:{})});
        phase='execution';
        const result=await executor.execute({...call,name:definition.name,arguments:args},options);
        phase='result';
        const privateResult=executor.agentResultFor(result);
        const data=privateResult?.data?.ok===true?structuredClone(privateResult.data.data):null;
        if(!v2 && data){
          if(data.automations)data.automations=data.automations.filter(rule=>rule.employeeId===task.employeeId);
          if(data.automation && data.automation.employeeId!==task.employeeId)reject('personal_automation_scope_denied');
        }
        if(result?.ok===false){
          const code=Object.hasOwn(failures,result.error)?result.error:null;
          const summary=code?failures[code]:deviceExecutionFailureMessage(result.error);
          return {...result,safeSummary:summary?`${result.error}: ${summary}`:failure('personal_automation_execution_failed').safeSummary};
        }
        return {...result,...data};
      }catch(error){
        const code=error?.code||error?.message;
        return failure(Object.hasOwn(failures,code)?code:phase==='authorization'?'personal_automation_authorization_check_failed':phase==='execution'?'personal_automation_execution_failed':phase==='result'?'personal_automation_result_invalid':'personal_automation_request_invalid');
      }
    },
  });
}
