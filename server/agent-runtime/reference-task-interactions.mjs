import { groupContentDigest, groupScope, groupContractError } from "./group-contracts-v1.mjs";

const READ = "read_task_interaction", TOOL = "reference-task-interactions";
// Adapter for existing conversation-keyed repositories. A task namespace is
// never a Session Foundation session or a fabricated employee conversation.
export function referenceTaskInteractionScope(task) {
  const routeDigest=groupContentDigest({...groupScope(task),taskId:task.taskId,employeeId:task.employeeId,
    employeeVersion:task.employeeVersion,inputDigest:task.inputDigest,submissionScope:task.submissionScope});
  return {employeeId:task.employeeId,routeDigest,sessionId:`task:${task.taskId}`};
}
export function referenceTaskConfirmationContext(task) {
  const scope=referenceTaskInteractionScope(task);
  return {...groupScope(task),employeeId:task.employeeId,actorId:task.actorSubjectDigest,
    taskId:task.taskId,sessionKey:`${scope.routeDigest}:${scope.sessionId}`};
}
export function createReferenceTaskInteractionService({taskRepository,parameterRepository,confirmationService,authorize,workerPump}) {
  const scopeFor=referenceTaskInteractionScope, contextFor=referenceTaskConfirmationContext;
  const inputId=(task,id)=>`interaction:${groupContentDigest({taskId:task.taskId,id})}`;
  function pendingDetail(task) {
    return {cards:parameterRepository.listDrafts({...scopeFor(task),sourceTaskId:task.taskId}),confirmations:confirmationService.pendingRequests(contextFor(task))};
  }
  async function read(task) {
    await authorize(task,{readOnly:true});
    return pendingDetail(task);
  }
  return Object.freeze({
    async list(actor) {
      const ids=taskRepository.groups.listInteractionTaskIds(actor);
      // The repository returns at most 201 IDs; overflow is incomplete, not empty.
      if(ids.length>200)throw failure("group_interactions_capacity_exceeded");
      const interactions=[];
      for(const taskId of ids){
        const task=taskRepository.get(taskId,{tenantScope:actor.tenantScope});
        // Local encrypted repositories identify candidates only. Do not recover
        // every active Group task on each inbox poll; authorize before exposure.
        const candidate=pendingDetail(task);
        if(!candidate.cards.length && !candidate.confirmations.length)continue;
        let detail;
        try{detail=await read(task);}catch(error){if(["group_execution_task_inactive","execution_task_entitlement_revoked","execution_task_permission_changed","execution_task_input_employee_version_changed","execution_task_identity_revalidation_failed"].includes(error?.code))continue;throw error;}
        const run=taskRepository.groups.readRun(actor,task.submissionScope.slice(6));
        const question=task.taskType==="group_consultation"?taskRepository.groups.listQuestions(actor,run.runId).find(q=>q.execution?.recipientTaskId===taskId):null;
        const stepId=question?.senderStepId||run.stepBindings.find(b=>b.taskId===taskId)?.stepId;
        for(const [kind,items] of [["parameter",detail.cards],["confirmation",detail.confirmations]])for(const item of items){
          interactions.push({id:item.id,kind,employeeId:task.employeeId,taskId,runId:run.runId,goalId:run.goalId,stepId,
            displayTitle:item.title||item.displayName||"待处理事项",createdAt:item.createdAt||item.issuedAt,expiresAt:item.expiresAt,
            ...(kind==="parameter"?{requestKind:item.requestKind||"business_fields"}:{})});
        }
      }
      return interactions;
    },
    read,
    async reconcile(task){
      const current=taskRepository.get(task.taskId,{tenantScope:task.tenantScope});
      if(current?.status!=="waiting" || current.waitReasonCode!=="task_interaction_pending")return;
      await authorize(current);
      const detail=pendingDetail(current);
      if(!detail.cards.length && !detail.confirmations.length){taskRepository.markReady({...groupScope(task),taskId:task.taskId});workerPump.wake();}
    },
    async submit({task,kind,id,schemaDigest,arguments:args,decision}){
      await authorize(task);
      if(kind==="parameter"){
        parameterRepository.submit({...scopeFor(task),cardId:id,schemaDigest,arguments:args,executionInputRefId:inputId(task,id)});
      }else if(kind==="confirmation" && decision==="approved"){
        const confirmation={contractVersion:"tool-call-confirmation.v1",id,decision};
        const context=contextFor(task), requestId=`reference:${task.taskId}:${id}`;
        if(!confirmationService.acceptApproval({confirmation,context,requestId,providerTimeoutPolicy:task.providerTimeoutPolicy})||
          !confirmationService.bindApprovalToExecutionInput({confirmation,context,requestId,executionInputId:task.executionInputRef.refId})||
          !confirmationService.bindApprovalToTask({confirmation,context,executionInputId:task.executionInputRef.refId,taskId:task.taskId,inputDigest:task.inputDigest}))throw failure("group_interaction_stale");
      }else throw failure("group_interaction_invalid");
      await authorize(task);
      const current=taskRepository.get(task.taskId,{tenantScope:task.tenantScope});
      if(current?.status==="waiting" && current.waitReasonCode==="task_interaction_pending"){
        taskRepository.markReady({...groupScope(task),taskId:task.taskId});workerPump.wake();
      }
      return {ok:true,taskId:task.taskId,status:"submitted"};
    },
    wrap({task,executor,setConfirmation}){
      const privateResults=new WeakMap();
      const pending=(kind,id)=>({ok:true,status:"interaction_pending",toolId:TOOL,interactionRef:{kind,id},
        externalEffectStatus:"succeeded",
        executionWait:{contractVersion:"agent-execution-wait.v1",dependencyId:id,waitReasonCode:"task_interaction_pending"},
        message:"Execution paused for user input. After resuming, use read_task_interaction with this kind/id. An approval does not execute an operation; invoke the exact approved operation only if still needed."});
      async function execute(call,options){
        await authorize(task);
        setConfirmation(confirmationService.approvalForExecutionInput({context:contextFor(task),executionInputId:task.executionInputRef.refId}));
        if(call.name===READ){
          const args=call.arguments;
          const blocked=error=>({ok:false,status:"blocked",toolId:TOOL,error});
          if(!args||typeof args!=="object"||Array.isArray(args)||Object.keys(args).some(k=>!["kind","id"].includes(k))||
            !["parameter","confirmation"].includes(args.kind)||typeof args.id!=="string"||!args.id.trim())return blocked("group_interaction_invalid");
          const {kind,id}=args;
          if(kind==="parameter"){
            const value=parameterRepository.continuationForExecutionInput(inputId(task,id),scopeFor(task));
            if(value){const safe={ok:true,status:"parameters_received",toolId:TOOL,id,externalEffectStatus:"succeeded"};privateResults.set(safe,{...safe,arguments:value.arguments});return safe;}
          }else if(kind==="confirmation"){
            const approval=confirmationService.approvalForExecutionInput({context:contextFor(task),executionInputId:task.executionInputRef.refId});
            if(approval?.id===id)return {ok:true,status:"approval_available",toolId:TOOL,id,externalEffectStatus:"succeeded",message:"Only the bound exact operation is approved; it has not been executed by reading this response."};
          }
          const detail=pendingDetail(task);if(!(kind==="parameter"?detail.cards:detail.confirmations).some(item=>item.id===id))return blocked("group_interaction_stale");
          return pending(kind,id);
        }
        const result=await executor.execute(call,options);
        if(result?.parameterCard){
          const card=parameterRepository.saveDraft({card:result.parameterCard,...scopeFor(task),sourceTaskId:task.taskId});
          return pending("parameter",card.id);
        }
        if(result?.confirmationRequest)return pending("confirmation",result.confirmationRequest.id);
        return result;
      }
      return {...executor,execute,recoverRecordedResult:async(call,options)=>{
        if(call.name===READ)return execute(call,options);
        // Uncertain prepared business effects remain owned by their receipt adapter.
        return executor.recoverRecordedResult?.(call,options)||{ok:false,status:"blocked",error:"external_effect_unknown"};
      },
        supportsExecutionWait:name=>name===READ||executor.toolDefinitions().some(item=>item.name===name),
        canRecoverPreparedCall:call=>call.name===READ||executor.canRecoverPreparedCall?.(call)===true,
        agentResultFor:result=>privateResults.get(result)||executor.agentResultFor?.(result)||result,
        safeToolCatalog:()=>[...executor.safeToolCatalog(),{name:READ,toolId:TOOL,displayName:"读取本任务人工答复"}],
        safeActivityDescriptor:(call,options)=>call.name===READ?{kind:"tool",subjectId:TOOL,actionCode:"conversation.interaction.read"}:executor.safeActivityDescriptor?.(call,options),
        toolDefinitions:()=>[...executor.toolDefinitions(),{type:"function",name:READ,strict:true,
          description:"读取本任务已提交的参数/澄清答案或精确操作审批状态。只使用本任务工具返回的交互ID，不能读取其他任务或咨询答复。审批只对原操作有效，不代表操作已经执行。",
          parameters:{type:"object",additionalProperties:false,properties:{kind:{type:"string",enum:["parameter","confirmation"]},id:{type:"string"}},required:["kind","id"]}}],
      };
    },
  });
}
function failure(code){return groupContractError(code);}
