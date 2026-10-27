// Optional shared-loop input boundary. The source owns authorization and durable
// references; the existing encrypted continuation owns exact-once inclusion.
export function createAgentExecutionInputDelivery({source,state,input,persist}) {
  if(!source)return null;
  for(const name of ["read","acknowledge","tryClose"])if(typeof source[name]!=="function")throw new TypeError("execution input source invalid");
  const delivery=state || {deliveredIds:[],processedIds:[]};
  return {
    state:delivery,
    async receive(){
      const messages=await source.read();
      if(!Array.isArray(messages))throw new TypeError("execution input messages invalid");
      let added=0;
      for(const message of messages){
        if(!message || typeof message.id!=="string" || !message.id || typeof message.text!=="string" || !message.text.trim())throw new TypeError("execution input message invalid");
        if(!delivery.deliveredIds.includes(message.id)){
          input.push({role:"user",content:`Additional task input (${message.id}):\n${message.text}`});
          delivery.deliveredIds.push(message.id);added++;
        }
      }
      if(added)await persist();
      // A crash after checkpoint but before source acknowledgement is safe:
      // restored IDs reconcile progress without appending the text again.
      const ids=messages.map(message=>message.id);
      const processed=ids.filter(id=>delivery.processedIds.includes(id));
      const delivered=ids.filter(id=>!delivery.processedIds.includes(id));
      if(processed.length)await source.acknowledge(processed,"processed");
      if(delivered.length)await source.acknowledge(delivered,"delivered");
      return added;
    },
    async processed(){
      const ids=delivery.deliveredIds.filter(id=>!delivery.processedIds.includes(id));
      if(!ids.length)return;
      delivery.processedIds.push(...ids);await persist();
      await source.acknowledge(ids,"processed");
    },
    tryClose:()=>source.tryClose(),
  };
}
