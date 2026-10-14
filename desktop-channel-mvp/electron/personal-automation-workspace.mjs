// Reuse the existing task workspace grant/runner; no task queue or persisted input.
export function createPersonalAutomationWorkspace({context,createSelection,discardSelection,bindTask,execute,now=()=>Date.now()}) {
  const pending=new Map();
  const same=captured=>JSON.stringify(captured)===JSON.stringify(context());
  function prepare({key,employeeId}) {
    const captured=structuredClone(context());
    if(!captured?.actorKey || !employeeId)throw Error("personal_automation_device_unavailable");
    for(const [id,value] of pending)if(!same(value.context) || Date.parse(value.material.expiresAt)<=now()) {
      discardSelection(value.material.selectionRef);pending.delete(id);
    }
    const existing=pending.get(key);
    if(existing) {
      if(existing.employeeId!==employeeId)throw Error("personal_automation_device_unavailable");
      return existing.material;
    }
    if(pending.size>=200)throw Error("personal_automation_device_unavailable");
    const material=createSelection({employeeId});
    pending.set(key,{context:captured,employeeId,material});
    return material;
  }
  function accept({key,task,binding}) {
    const value=pending.get(key);
    if(!value)return false;
    pending.delete(key);
    try {
      if(!same(value.context) || Date.parse(value.material.expiresAt)<=now() || !binding)return false;
      if(binding.contractVersion!=="device-sandbox-task-material-binding.v1" || task?.id!==binding.taskId ||
        task.employeeId!==value.employeeId || !/^[a-f0-9]{64}$/.test(binding.taskInputDigest || "") ||
        binding.workspaceInputDigest!==value.material.workspaceInputDigest)throw Error("personal_automation_device_unavailable");
      const bound=bindTask({taskId:binding.taskId,inputDigest:binding.taskInputDigest,selectionId:value.material.selectionRef,workspaceInputDigest:binding.workspaceInputDigest});
      if(!bound)throw Error("personal_automation_device_unavailable");
      void execute({taskId:bound.taskId}).catch(()=>{});
      return true;
    } finally {discardSelection(value.material.selectionRef);}
  }
  return Object.freeze({prepare,accept});
}
