// Recoverable inactive-import -> Center CAS fence -> local activation.
export function createLocalPersonalAutomationMigration({store,request,headers,context,onMigrated=async()=>{},onDiagnostic=()=>{}}){
  let pending=null;
  return async function migrate(){if(store.migrationComplete())return true;if(pending)return pending;const captured=JSON.stringify(context());
    const call=async(suffix,options={})=>{const response=await request('/api/me/personal-automations'+suffix,{...options,headers:{Accept:'application/json',...headers(),...(options.body?{'Content-Type':'application/json'}:{})}});const data=await response.json();if(JSON.stringify(context())!==captured)throw Error('personal_automation_actor_changed');if(!response.ok || data.ok!==true)throw Object.assign(Error('personal_automation_migration_unavailable'),{code:/^personal_automation_[a-z_]+$/.test(data.error||'')?data.error:'personal_automation_migration_unavailable'});return data;};
    pending=(async()=>{
      const page=await call('');
      // One-time ownership migration includes inert history references. Only an
      // originally active/paused local rule may trigger; history stays inert.
      const listed=new Set((page.automations||[]).map(rule=>rule.automationId));
      const eligible=rule=>["active","paused","disabled","exhausted","attention_required"].includes(rule.state);
      const remaining=(await store.list()).filter(rule=>rule.state==="migration_pending" && eligible({...rule,state:rule.migration?.originalState})).map(rule=>({automationId:rule.automationId,dispatchOwner:"device"}));
      const items=new Map([...remaining,...(page.automations||[]).filter(eligible)].map(rule=>[rule.automationId,rule]));
      let deferred=false;
      try{for(const item of items.values()){
        try{

        let local=await store.get(item.automationId);
        if(local?.migration?.confirmed)continue;
        if(!local){const {migration}=await call('/'+encodeURIComponent(item.automationId)+'/migration');local=await store.importInactive(migration);}
        if(local.state!=='migration_pending')continue;
        if(listed.has(item.automationId)){const {migration}=await call('/'+encodeURIComponent(item.automationId)+'/migration');local=await store.refreshInactive(migration);}
        const {automation}=await call('/'+encodeURIComponent(item.automationId)+'/migration',{method:'POST',body:JSON.stringify({expectedRevision:local.migration.centerRevision,token:local.migration.token,snapshotDigest:local.snapshotDigest})});
        await store.activateMigration(item.automationId,automation);
        }catch(error){if(error.code!=="personal_automation_busy")throw error;deferred=true;}
      }
      }finally{const receipts=(await store.list()).filter(rule=>rule.migration?.confirmed).map(rule=>rule.migration.audit);
      await onMigrated(receipts);}
      if(!deferred)store.finishMigration();return !deferred;
    })().catch(error=>{onDiagnostic({stage:"personal_migration",code:/^personal_automation_[a-z_]+$/.test(error.code||error.message||"")?(error.code||error.message):error.code==="encryption_unavailable"?error.code:"personal_automation_migration_unavailable"});throw error;});try{return await pending;}finally{pending=null;}
  };
}
