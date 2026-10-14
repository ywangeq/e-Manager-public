// Observe late completion while allowing ownership cancellation to stop waiting.
export function awaitAbortableOperation(value, signal, code = "operation_canceled") {
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(new Error(code));
    signal?.addEventListener("abort",abort,{once:true});
    Promise.resolve(value).then(resolve,reject).finally(()=>signal?.removeEventListener("abort",abort));
    if(signal?.aborted)abort();
  });
}
