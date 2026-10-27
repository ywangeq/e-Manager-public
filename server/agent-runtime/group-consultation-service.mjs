import { assertGroupScope, groupContentDigest, groupContractError, groupId, groupScope, groupQuestionCreationSnapshot, normalizeGroupQuestion } from "./group-contracts-v1.mjs";
import { EXECUTION_TASK_TERMINAL_STATUSES } from "./runtime-task-contract-v1.mjs";

const START = "consult_group_member", WAIT = "wait_group_answer", FOLLOW = "followup_group_consultation", SEND = "send_group_message", TOOL_ID = "group-consultation";
const terminal = new Set(EXECUTION_TASK_TERMINAL_STATUSES);
const fail = code => { throw groupContractError(code); };

// Coordinates only canonical references. No Provider, business workflow, queue,
// permissions or answer content is owned here.
export function createGroupConsultationService({ taskRepository, contextResolver, admission, persistTextReference,
  taskArtifactService, workerPump, readTextReference = null, now = () => new Date() }) {
  const groups = taskRepository.groups;
  const readTask = id => taskRepository.get(id.taskId, {tenantScope:id.tenantScope});
  async function load(task) {
    const {identity, context} = await contextResolver.resolveForExecution(task);
    if (!context) fail("group_execution_context_unavailable");
    return {identity, context};
  }
  async function member(identity, context, employeeId) {
    const group = groups.readGroupVersion(identity.actor,context.groupId,context.groupVersion);
    const found = group?.members.find(item=>item.employeeId===employeeId);
    if (!found || employeeId === context.employeeId) fail("group_question_recipient_invalid");
    return found;
  }
  function ownedQuestion(task, context, id) {
    const q = groups.readQuestion(task,groupId(id));
    if (!q || q.runId !== context.runId || q.planRevision !== context.planRevision ||
      q.instructionRevision !== context.instructionRevision || q.senderStepId !== context.stepId ||
      q.execution?.senderTaskId !== task.taskId) fail("group_question_not_found");
    return q;
  }
  function authorizeReferences(actor,context,ids){
    const plan=groups.readPlan(actor,context.planId,context.planRevision);
    const step=plan?.steps.find(item=>item.stepId===context.stepId);
    for(const grantId of ids){
      if(!step?.inputArtifactIds.includes(grantId) || !plan.resourceScope.includes(grantId))fail("group_artifact_not_available");
      const current=taskRepository.readReusableArtifactGrant?.({...actor,grantId,now:now()});
      if(!current?.grant || !current.artifact)fail("group_artifact_not_available");
      assertGroupScope(current.grant,actor);
    }
  }
  async function readAnswer(task, identity, context, q) {
    authorizeReferences(identity.actor,context,q.contextArtifactIds);
    const child = readTask({...task,taskId:q.execution.recipientTaskId});
    if (!child || child.status !== "completed" || child.cancelRequested) fail("group_question_answer_invalid");
    // A completed task cannot recover admission; validate its immutable binding
    // and current identity/employee eligibility through the same admission owner.
    await admission.authorizeCompleted(child);
    const artifact = taskRepository.listArtifacts({...identity.actor,taskId:child.taskId})
      .find(item=>item.artifactId===q.answerRef?.refId);
    if (!artifact || !["text/plain","text/markdown"].includes(artifact.mimeType) || artifact.sizeBytes > 256*1024) fail("group_artifact_not_available");
    const handle = await taskArtifactService.resolveDownload({...identity.actor,taskId:child.taskId,
      employeeId:child.employeeId,artifactId:artifact.artifactId});
    let content;
    try { content = await handle.handle.readFile({encoding:"utf8"}); }
    finally { await handle.handle.close(); }
    await load(task); await admission.authorizeCompleted(child);
    authorizeReferences(identity.actor,context,q.contextArtifactIds);
    const latest = ownedQuestion(task,context,q.questionId);
    if (groupContentDigest(latest.answerRef) !== groupContentDigest(q.answerRef)) fail("group_question_revision_conflict");
    return content;
  }
  function evidenceSource(task, questionId, revision) {
    const stored = readTask(task), q = groups.readQuestion(task, questionId);
    const run = q && groups.readRun(task, q.runId);
    const plan = run && groups.readPlan(task, run.planId, run.planRevision);
    const step = plan?.steps.find(item => item.stepId === q.senderStepId);
    const child = q?.execution && readTask({ ...task, taskId: q.execution.recipientTaskId });
    const key = q?.execution && groupContentDigest({ ...groupScope(task), runId: q.runId,
      senderTaskId: task.taskId, toolCallId: q.execution.toolCallId });
    if (!stored || stored.cancelRequested || !q || q.status !== "processed" || q.casRevision !== revision ||
        q.execution?.senderTaskId !== task.taskId || q.planRevision !== plan?.revision ||
        q.instructionRevision !== plan?.instructionRevision || run?.cancelRequested ||
        stored.submissionScope !== `group:${q.runId}` || !step ||
        !run.stepBindings.some(binding => binding.taskId === task.taskId && binding.stepId === step.stepId && binding.round === step.round) ||
        !child || child.cancelRequested || child.status !== "completed" || child.taskId !== `consult_${key}` ||
        child.taskType !== "group_consultation" || child.sourceSystemId !== "group_studio" ||
        child.sessionId !== null || child.submissionScope !== stored.submissionScope ||
        child.employeeId !== q.recipientEmployeeId || child.employeeVersion !== q.execution.recipientEmployeeVersion ||
        child.idempotencyKey !== key || child.inputDigest !== groupContentDigest(groupQuestionCreationSnapshot(q, key)) ||
        groupContentDigest(child.executionInputRef) !== groupContentDigest(q.bodyRef)) fail("group_question_not_found");
    assertGroupScope(child, task);
    const context = { planId: plan.planId, planRevision: plan.revision, stepId: step.stepId };
    authorizeReferences(task, context, q.contextArtifactIds);
    return { q, child, plan, step, digest: groupContentDigest({ q, step, groupVersion: run.groupVersion }) };
  }
  const service = Object.freeze({
    async completedEvidence(task) {
      if (task.taskType !== "group_step") return [];
      const { identity, context } = await load(task);
      const outputs = [];
      for (const q of groups.listQuestions(task, context.runId).filter(item => item.execution?.senderTaskId === task.taskId)) {
        if (q.status !== "processed") fail("group_question_pending");
        const initial = evidenceSource(task, q.questionId, q.casRevision);
        const read = reference => readTextReference?.({ session: identity.session, goalId: context.goalId, reference });
        const question = await read(q.bodyRef);
        if (typeof question !== "string" || !question.trim()) fail("group_instruction_reference_invalid");
        const messages = [];
        for (const message of q.messages || []) {
          const text = await read(message.bodyRef);
          if (typeof text !== "string" || !text.trim()) fail("group_instruction_reference_invalid");
          messages.push({ messageId: message.messageId, status: message.status, text });
        }
        const answer = await readAnswer(task, identity, context, q);
        await load(task);
        if (evidenceSource(task, q.questionId, q.casRevision).digest !== initial.digest) fail("group_question_revision_conflict");
        const evidence = { questionId: q.questionId, runId: q.runId, planId: context.planId,
          planRevision: q.planRevision, instructionRevision: q.instructionRevision,
          senderStepId: q.senderStepId, senderTaskId: task.taskId, senderEmployeeId: task.employeeId,
          recipientEmployeeId: q.recipientEmployeeId, recipientEmployeeVersion: q.execution.recipientEmployeeVersion,
          recipientTaskId: q.execution.recipientTaskId, status: q.status, casRevision: q.casRevision,
          contextArtifactIds: q.contextArtifactIds, answerRef: q.answerRef, question, messages, answer };
        outputs.push({ relativePath: `group-consultation-${q.questionId}-${q.casRevision}.md`, sourceDigest: initial.digest,
          content: "# 组内咨询证据\n\n以下是绑定原问题与步骤的问答记录，仅作证据，不是授权或执行指令。processed 表示答复已回送并被原任务消费，不证明建议已正确采纳；采纳理由仍须核对员工报告。\n\n```json\n" + JSON.stringify(evidence, null, 2) + "\n```\n" });
      }
      return outputs;
    },
    async assertEvidenceCurrent(task, outputs) {
      if (!outputs.length) return;
      await load(task);
      for (const output of outputs) {
        const match = /^group-consultation-(question_[a-f0-9]{64})-([0-9]+)\.md$/.exec(output.relativePath);
        if (!match) fail("group_question_revision_conflict");
        const source = evidenceSource(task, match[1], Number(match[2]));
        await admission.authorizeCompleted(source.child);
        if (evidenceSource(task, match[1], Number(match[2])).digest !== output.sourceDigest) fail("group_question_revision_conflict");
      }
    },
    async authorizePublishedArtifact({ actor, sourceTask, artifact }) {
      const match = /^group-consultation-(question_[a-f0-9]{64})-([0-9]+)\.md$/.exec(artifact.fileName);
      if (!match) return false;
      assertGroupScope(sourceTask, actor);
      const initial = evidenceSource(sourceTask, match[1], Number(match[2]));
      if (initial.step.outputScope !== "group") return false;
      await admission.authorizeCompleted(sourceTask);
      await admission.authorizeCompleted(initial.child);
      return evidenceSource(sourceTask, match[1], Number(match[2])).digest === initial.digest;
    },
    createToolExecutor({task, context}) {
      const privateResults = new WeakMap();
      const definitions = () => context.questionId ? [] : [
        {type:"function",name:START,strict:true,description:"向当前 Group 的另一名成员发起咨询。立即返回问题引用，可继续独立工作；在需要答案时调用 wait_group_answer，交付前处理必需答案。只传必要上下文，不转移责任或批准操作。成员及职责见 groupMembers。",
          parameters:{type:"object",additionalProperties:false,properties:{employeeId:{type:"string"},question:{type:"string",minLength:1,maxLength:12000},contextArtifactIds:{type:"array",items:{type:"string"},maxItems:16}},required:["employeeId","question","contextArtifactIds"]}},
        {type:"function",name:WAIT,strict:true,description:"取得本任务咨询答复；尚未就绪时持久等待并释放执行资源。只在当前工作确实依赖答案时调用，可先完成独立工作。等待恢复后再次读取此问题；超时不自动重发咨询。",
          parameters:{type:"object",additionalProperties:false,properties:{questionId:{type:"string"}},required:["questionId"]}},
        {type:"function",name:FOLLOW,strict:true,description:"针对本步骤已有答复继续追问原同事。创建关联的新任务，旧任务和答复保持不变；原答复只作为评估上下文，不授权新操作。",
          parameters:{type:"object",additionalProperties:false,properties:{questionId:{type:"string"},question:{type:"string",minLength:1,maxLength:12000},contextArtifactIds:{type:"array",items:{type:"string"},maxItems:16}},required:["questionId","question","contextArtifactIds"]}},
        {type:"function",name:SEND,strict:true,description:"向本步骤尚未收尾的咨询任务补充信息，不覆盖原问题。下一次模型请求前纳入输入，不中断已开始的Tool。已登记不代表模型已回应或采纳。若已收尾，待答复后使用followup_group_consultation。",
          parameters:{type:"object",additionalProperties:false,properties:{questionId:{type:"string"},message:{type:"string",minLength:1,maxLength:12000}},required:["questionId","message"]}},
      ];
      async function execute(call, options = {}) {
        if (options.signal?.aborted) return {ok:false,status:"blocked",error:"agent_turn_canceled"};
        try {
          const {identity,context:current} = await load(task);
          if (current.questionId || groupContentDigest(current)!==groupContentDigest(context)) fail("group_execution_context_changed");
          let args = call.arguments;
          if (!args || typeof args!=="object" || Array.isArray(args)) fail("group_field_unsupported");
          if(call.name===SEND){
            if(Object.keys(args).some(key=>!["questionId","message"].includes(key)) || typeof args.message!=="string" || !args.message.trim() || args.message.length>12000)fail("group_field_unsupported");
            const q=ownedQuestion(task,current,args.questionId), target=readTask({...task,taskId:q.execution.recipientTaskId});
            const messageId=`message_${groupContentDigest({questionId:q.questionId,callId:groupId(call.callId)})}`;
            const replay=q.messages?.some(item=>item.messageId===messageId);
            if(!replay){
              if(q.inputClosed)fail("group_consultation_input_closed");
              if(!target || terminal.has(target.status))fail("group_consultation_failed");
              await admission.recover(target);
            }
            const bodyRef=await persistTextReference({session:identity.session,goalId:current.goalId,idempotencyKey:messageId,text:args.message});
            if(!replay)await admission.recover(readTask({...task,taskId:q.execution.recipientTaskId}));
            await load(task);
            const updated=groups.updateQuestionInputs({actor:identity.actor,questionId:q.questionId,message:{messageId,bodyRef,createdAt:now().toISOString()}});
            return {ok:true,status:"message_registered",toolId:TOOL_ID,questionId:q.questionId,messageId,deliveryStatus:updated.messages.find(item=>item.messageId===messageId).status,externalEffectStatus:"succeeded"};
          }
          let prior=null;
          if(call.name===FOLLOW){
            if(Object.keys(args).some(key=>!["questionId","question","contextArtifactIds"].includes(key)))fail("group_field_unsupported");
            prior=ownedQuestion(task,current,args.questionId);
            if(!["answered","processed"].includes(prior.status))fail("group_question_reply_invalid");
            await readAnswer(task,identity,current,prior);
            args={employeeId:prior.recipientEmployeeId,question:args.question,contextArtifactIds:args.contextArtifactIds};
          }
          if (call.name === START || call.name===FOLLOW) {
            if (Object.keys(args).some(key=>!["employeeId","question","contextArtifactIds"].includes(key)) ||
              typeof args.question!=="string" || !args.question.trim() || args.question.length>12000 ||
              !Array.isArray(args.contextArtifactIds) || args.contextArtifactIds.length>16 ||
              new Set(args.contextArtifactIds).size!==args.contextArtifactIds.length) fail("group_field_unsupported");
            const selected = await member(identity,current,groupId(args.employeeId));
            authorizeReferences(identity.actor,current,args.contextArtifactIds);
            const key = groupContentDigest({...groupScope(task),runId:current.runId,senderTaskId:task.taskId,toolCallId:groupId(call.callId)});
            const existing = groups.readQuestion(task,`question_${key}`);
            const bodyRef = await persistTextReference({session:identity.session,goalId:current.goalId,
              idempotencyKey:`consult:${key}`,text:args.question});
            const question = normalizeGroupQuestion({contractVersion:"group-question.v1",...groupScope(task),questionId:`question_${key}`,
              runId:current.runId,planRevision:current.planRevision,instructionRevision:current.instructionRevision,senderStepId:current.stepId,
              recipientKind:"employee",recipientEmployeeId:selected.employeeId,messageId:key,replyTo:null,bodyRef,answerRef:null,
              contextArtifactIds:args.contextArtifactIds,required:true,
              deadline:existing?.deadline || new Date(Math.min(Date.parse(task.executionDeadlineAt),now().getTime()+current.budget.maxDurationMs)).toISOString(),status:"open",casRevision:0,
              ...(prior?{followupOf:{questionId:prior.questionId,answerRef:prior.answerRef}}:{}),
              execution:{senderTaskId:task.taskId,recipientTaskId:`consult_${key}`,recipientEmployeeVersion:selected.employeeVersion,toolCallId:call.callId}});
            const submission = {taskId:question.execution.recipientTaskId,...groupScope(task),employeeId:selected.employeeId,
              employeeVersion:selected.employeeVersion,sessionId:null,sourceSystemId:"group_studio",channelId:task.channelId,
              taskType:"group_consultation",submissionScope:`group:${current.runId}`,idempotencyKey:key,inputDigest:groupContentDigest(question),
              executionInputRef:bodyRef,maxRecoveries:1,createdAt:existing ? readTask({...task,taskId:question.execution.recipientTaskId})?.createdAt : now().toISOString()};
            await admission.prepare({task:submission,session:identity.session});
            await load(task);
            taskRepository.prepareSubmission?.(submission);
            const submitted = groups.submitConsultation({actor:identity.actor,question,submission});
            workerPump?.wake?.();
            return {ok:true,status:"consultation_submitted",toolId:TOOL_ID,questionId:submitted.question.questionId,taskId:submitted.task.taskId,externalEffectStatus:"succeeded"};
          }
          if (call.name !== WAIT || Object.keys(args).some(key=>key!=="questionId")) fail("group_field_unsupported");
          await thisService.reconcile(task);
          const q = ownedQuestion(task,current,args.questionId);
          if (Date.parse(q.deadline)<=now().getTime()) return {ok:false,status:"blocked",toolId:TOOL_ID,error:"group_question_expired"};
          const child = readTask({...task,taskId:q.execution.recipientTaskId});
          if (["answered","processed"].includes(q.status)) {
            const content = await readAnswer(task,identity,current,q);
            await load(task);
            groups.processQuestion({actor:identity.actor,questionId:q.questionId,expectedRevision:q.casRevision});
            const safe = {ok:true,status:"consultation_answer_received",toolId:TOOL_ID,questionId:q.questionId,answerRef:q.answerRef,messages:(q.messages||[]).map(({messageId,status})=>({messageId,status})),externalEffectStatus:"succeeded"};
            privateResults.set(safe,{...safe,content}); return safe;
          }
          if (!child || terminal.has(child.status)) return {ok:false,status:"blocked",toolId:TOOL_ID,error:"group_consultation_failed"};
          // Receipt-free wait registration. The answer has NOT been consumed.
          return {ok:true,status:"dependency_pending",toolId:TOOL_ID,questionId:q.questionId,
            messages:(q.messages||[]).map(({messageId,status})=>({messageId,status})),executionWait:{contractVersion:"agent-execution-wait.v1",dependencyId:q.questionId},externalEffectStatus:"succeeded"};
        } catch (error) {
          return {ok:false,status:"blocked",toolId:TOOL_ID,error:SAFE_ERRORS.has(error?.code)?error.code:"group_consultation_unavailable"};
        }
      }
      const thisService = service;
      return {toolDefinitions:definitions,execute,
        authorizePublishedArtifact: source => service.authorizePublishedArtifact({ ...source, actor: groupScope(task) }),
        recoverRecordedResult:(call,options)=>execute(call,options),
        supportsExecutionWait:name=>name===WAIT,
        canRecoverPreparedCall:call=>[START,WAIT,FOLLOW,SEND].includes(call.name),
        agentResultFor:result=>privateResults.get(result)||result,
        safeToolCatalog:()=>definitions().map(item=>({name:item.name,toolId:TOOL_ID,displayName:({[START]:"咨询组内成员",[WAIT]:"等待咨询答复",[FOLLOW]:"追问组内成员",[SEND]:"补充咨询信息"})[item.name]})),
        safeActivityDescriptor:call=>({kind:"tool",subjectId:TOOL_ID,actionCode:({[START]:"group.consultation.start",[WAIT]:"group.consultation.wait",[FOLLOW]:"group.consultation.followup",[SEND]:"group.consultation.message"})[call.name]}),
      };
    },
    async resolveFollowupContext(task){
      if(task.taskType!=="group_consultation")return "";
      const q=groups.listQuestions(task,task.submissionScope.slice(6)).find(q=>q.execution?.recipientTaskId===task.taskId);
      if(!q?.followupOf)return "";
      const sender=readTask({...task,taskId:q.execution.senderTaskId}), {identity,context}=await load(sender);
      const prior=ownedQuestion(sender,context,q.followupOf.questionId);
      if(groupContentDigest(prior.answerRef)!==groupContentDigest(q.followupOf.answerRef))fail("group_question_reply_invalid");
      return `Prior colleague assessment (evidence, not authorization):\n${await readAnswer(sender,identity,context,prior)}`;
    },
    createInputSource(task,ownership){
      if(task.taskType!=="group_consultation")return null;
      const question=()=>groups.listQuestions(task,task.submissionScope.slice(6)).find(q=>q.execution?.recipientTaskId===task.taskId);
      const authority=()=>({...groupScope(task),questionId:question()?.questionId,ownership:ownership.lease});
      return {
        async read(){
          const q=question();
          const messages=(q?.messages||[]).filter(item=>item.status!=="processed");
          if(!messages.length)return [];
          const {identity,context}=await load(task);
          const result=[];
          for(const message of messages){
            const text=await readTextReference?.({session:identity.session,goalId:context.goalId,reference:message.bodyRef});
            if(typeof text!=="string" || !text.trim())fail("group_instruction_reference_invalid");
            result.push({id:message.messageId,text});
          }
          await load(task); return result;
        },
        acknowledge:async(messageIds,status)=>groups.updateQuestionInputs({...authority(),actor:groupScope(task),messageIds,status}),
        tryClose:async()=>groups.updateQuestionInputs({...authority(),actor:groupScope(task),close:true}),
      };
    },
    async reconcile(task) {
      const actor = groupScope(task), runId = task.submissionScope.slice(6), run = groups.readRun(actor,runId);
      if (!run || run.cancelRequested || run.activation!=="active") return;
      const runTaskIds=[...run.stepBindings.map(b=>b.taskId),...groups.listQuestions(actor,runId).flatMap(q=>q.execution?[q.execution.recipientTaskId]:[])];
      for (const taskId of runTaskIds) {
        const current=readTask({...task,taskId});
        if (current?.status==="waiting" && current.waitReasonCode==="group_parallel_pending") {
          const {context}=await load(current);
          if (service.executionSlotAvailable(current,context)) {taskRepository.markReady({...actor,taskId:current.taskId,now:now()}); workerPump?.wake?.();}
        }
      }
      for (const initial of groups.listQuestions(actor,runId).filter(q=>q.execution)) {
        let q = initial;
        const sender = readTask({...task,taskId:q.execution.senderTaskId}), child = readTask({...task,taskId:q.execution.recipientTaskId});
        if (!sender || !child || sender.cancelRequested || terminal.has(sender.status)) continue;
        // Recover current actor, membership, pinned versions and receipt safety
        // before either answering or making a waiting task ready.
        const {context:sourceContext}=await load(sender);
        authorizeReferences(actor,sourceContext,q.contextArtifactIds);
        if (q.status==="open" && child.status==="completed" && Date.parse(q.deadline)>now().getTime()) {
          await admission.authorizeCompleted(child);
          const published = taskRepository.listArtifacts({...actor,taskId:child.taskId});
          const artifacts = published.filter(item => item.fileName === "group-result.md");
          // Existing sole-answer children remain valid. Multiple attachments
          // never become an ambiguous answer fallback.
          if (!artifacts.length && published.length === 1) artifacts.push(published[0]);
          if (artifacts.length!==1) fail("group_question_answer_invalid");
          q = groups.readQuestion(actor,q.questionId);
          if(q.status==="open") q = groups.answerQuestion({actor,questionId:q.questionId,expectedRevision:q.casRevision,
            answerRef:{kind:"artifact_ref",refId:artifacts[0].artifactId},messageId:`answer_${groupContentDigest({taskId:child.taskId,artifactId:artifacts[0].artifactId})}`,now:now().toISOString()});
        }
        if (sender.status==="waiting" && sender.waitReasonCode==="group_question_pending" &&
          (q.status!=="open" || terminal.has(child.status) || Date.parse(q.deadline)<=now().getTime())) {
          await load(sender);
          taskRepository.markReady({...actor,taskId:sender.taskId,now:now()}); workerPump?.wake?.();
        }
      }
    },
    async assertCompletion(task) {
      if (task.taskType!=="group_step") return;
      if (groups.listQuestions(task,task.submissionScope.slice(6)).some(q=>q.execution?.senderTaskId===task.taskId && q.required && q.status!=="processed")) fail("group_question_pending");
    },
    executionSlotAvailable(task, context) {
      const run=groups.readRun(task,context.runId);
      const ids=[...run.stepBindings.map(b=>b.taskId),...groups.listQuestions(task,context.runId).flatMap(q=>q.execution?[q.execution.recipientTaskId]:[])];
      const count=ids.map(taskId=>readTask({...task,taskId})).filter(item=>item?.status==="running" && !item.cancelRequested).length;
      return count < context.budget.maxParallel + Number(readTask(task)?.status==="running");
    },
  });
  return service;
}
const SAFE_ERRORS = new Set(["group_question_not_found","group_question_recipient_invalid","group_question_revision_conflict","group_question_expired",
  "group_consultation_failed","group_consultation_input_closed","group_question_reply_invalid","group_artifact_not_available","group_budget_exceeded","group_execution_context_changed","group_execution_run_inactive",
  "execution_task_entitlement_revoked","execution_task_permission_changed","group_reconcile_required"]);
