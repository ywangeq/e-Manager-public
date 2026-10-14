import { awaitAbortableOperation } from "../../desktop-channel-mvp/shared/abortable-operation.mjs";
import crypto from "node:crypto";
import { createSqliteExecutionTaskRepository } from "./sqlite-runtime-task-repository.mjs";
import { createExecutionTaskWorkerPump } from "./execution-task-worker-pump.mjs";
import { createCanonicalRuntimeTaskService } from "./canonical-runtime-task-service.mjs";
import { createSessionRouteAuthority } from "./session-route.mjs";
import { createEmployeeToolExecutor } from "./employee-tool-executor.mjs";

// Host composition for explicitly requested registered read operations. This is
// the same canonical task/Worker/Tool implementation, with no Center transport.
// Bodies and task state are transient; no recovery/replay of a private read.
export function createLocalExecutionTaskHost({ employee, adapter, authorize, actorContext }) {
  const authority = createSessionRouteAuthority({ routeDigestKey: crypto.randomBytes(32) });
  const repository = createSqliteExecutionTaskRepository({ databasePath: ":memory:", efficiencyFingerprintKey: crypto.randomBytes(32) });
  const tenantScope = "group-local-execution";
  const pump = createExecutionTaskWorkerPump({ repository, tenantScope, workerIdDigest: crypto.randomBytes(32).toString("hex"), pollIntervalMs: 5 });
  const routeFor = ({ actor, employeeId = employee.id, channelId = "desktop" }) => authority.create({
    centerInstanceId: "group-local", tenantScope, actorIssuer: "group-local-session", actorSubjectId: actor.key,
    employeeId, channelId, accountId: "local", conversationType: "direct", conversationId: actor.key,
  });
  const runtime = createCanonicalRuntimeTaskService({ executionTaskRepository: repository,
    resolveActorRoute: routeFor, routeVerifier: authority.verify, workerPump: pump });
  const active = new Map();
  let closed = false, generation = 0;
  const pending = new Set(), controllers = new Set();
  async function execute(input, signal) {
      if (closed) throw new Error("local_execution_closed");
      const revision = generation;
      const actor = actorContext();
      if (!actor?.key) throw new Error("local_execution_authentication_required");
      const args = adapter.normalizeInput(input);
      const operation = adapter.resolveOperation(args);
      if (operation.risk !== "read_only") throw new Error("local_execution_sync_read_required");
      const route = routeFor({ actor });
      const requestId = crypto.randomUUID(), sessionId = `local-${requestId}`;
      const current = () => !closed && revision === generation && actorContext()?.key === actor.key && actorContext()?.version === actor.version;
      const declared = () => (employee.toolBindings || []).some(binding => (binding.toolId || binding.id)===adapter.toolId && binding.enabled===true && binding.credentialMode===adapter.credentialMode );
      const allowed = async (ownershipSignal = signal) => { const authorizationSignal=AbortSignal.any([signal,ownershipSignal]); return !authorizationSignal.aborted && current() && declared() && await awaitAbortableOperation(authorize({actor,toolId:adapter.toolId,operationId:adapter.operationId,action:operation.action,risk:operation.risk,writebackBoundary:operation.writebackBoundary,signal:authorizationSignal}),authorizationSignal,"local_execution_not_authorized") === true && current() && declared(); };
      if (!await allowed()) throw new Error("local_execution_not_authorized");
      const task = runtime.createConversationTask({ employee, route, requestId, sourceSystemId:"group-local-operation",
        taskType:"digital_employee_chat", executionInput:{session:{sessionId},entry:{contractVersion:"transcript-entry.v1",
          entryId:requestId,idempotencyKey:requestId,sessionId,seq:1,type:"message",createdAt:new Date().toISOString(),
          message:{role:"user",content:JSON.stringify({toolId:adapter.toolId,operationId:adapter.operationId,input:args})}}} });
      active.set(task.id,actor);
      try {
        const completed = await runtime.runConversationTask(task,async ownership => {
          const name = "local_registered_operation";
          const executor = await createEmployeeToolExecutor({employee,additionalExecutors:[{
            handledToolIds:()=>[adapter.toolId],toolDefinitions:()=>[{name,description:"Explicit registered read",parameters:adapter.inputSchema}],
            async execute(call,options) {
              if (call.name !== name || !await allowed(options.signal) || options.signal?.aborted) throw new Error("local_execution_not_authorized");
              const data = await adapter.execute(adapter.normalizeInput(call.arguments),options);
              if (!await allowed(options.signal) || options.signal?.aborted) throw new Error("local_execution_actor_changed");
              return {ok:true,status:"completed",data:adapter.normalizeResult(data)};
            },
          }]});
          const result = await executor.execute({name,arguments:args},{signal:ownership.signal});
          if (result.ok !== true) throw new Error("local_execution_failed");
          return {ok:true,privateResult:result.data,settlement:{status:"completed",resultSummary:"Registered local read completed."}};
        });
        if (!current() || completed.task.status !== "completed" || !completed.settled) throw new Error("local_execution_not_completed");
        return {taskId:task.id,status:"completed",input:args,result:completed.value.privateResult};
      } finally { active.delete(task.id); }
  }
  return Object.freeze({
    execute(input) { const controller = new AbortController(); controllers.add(controller); const result = execute(input,controller.signal); pending.add(result); return result.finally(() => {pending.delete(result);controllers.delete(controller);}); },
    cancel() { generation++; for (const controller of controllers) controller.abort(); for (const [taskId,actor] of active) runtime.cancelTask({actor,employeeId:employee.id,taskId,reasonCode:"resource_reclaimed"}); },
    async close() { closed=true; this.cancel(); await Promise.allSettled([...pending]); await pump.close(); repository.close(); },
  });
}
