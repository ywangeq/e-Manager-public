import { localPersonalAutomationState } from "../shared/local-personal-automation-state.mjs";
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { retainSchedulePeriods, schedulePeriods } from '../shared/automation-schedule-history.mjs';

// Main-owned encrypted rules. Center only receives an ordinary task per slot.
export function createLocalPersonalAutomationStore({databasePath,encryption,context,now=()=>Date.now()}) {
  fs.mkdirSync(path.dirname(databasePath),{recursive:true,mode:0o700});
  const db=new DatabaseSync(databasePath);fs.chmodSync(databasePath,0o600);
  db.exec('CREATE TABLE IF NOT EXISTS local_personal_rules_v1 (actor TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(actor,id))');
  db.exec('CREATE TABLE IF NOT EXISTS local_personal_migration_v1 (actor TEXT PRIMARY KEY,complete INTEGER NOT NULL)');
  let tail=Promise.resolve();
  const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const identity=()=>{const value=context();if(!value?.actorKey)throw Error('personal_automation_authentication_required');return hash([value.center,value.actorKey]);};
  const same=actor=>actor===identity();
  const ready=async()=>{if(!await encryption.isAvailable())throw Error('personal_automation_encryption_unavailable');};
  async function read(actor,id) {
    await ready();const row=db.prepare('SELECT revision,payload FROM local_personal_rules_v1 WHERE actor=? AND id=?').get(actor,id);
    if(!row)return null;
    const value=JSON.parse(await encryption.decrypt(row.payload));
    if(value.actor!==actor || value.rule.automationId!==id || value.rule.revision!==row.revision)throw Error('personal_automation_storage_invalid');
    return value.rule;
  }
  function update(id,expectedRevision,apply,incrementRevision=true) {
    const captured=identity(),capturedContext=JSON.stringify(context());
    const run=tail.then(async()=>{const previous=await read(captured,id);if((previous?.revision||0)!==expectedRevision)throw Error('personal_automation_revision_conflict');
      const before=previous && structuredClone(previous);
      const rule=apply(previous);rule.revision=expectedRevision+(incrementRevision?1:0);
      rule.schedulePeriods=retainSchedulePeriods(before,rule,now());
      const payload=await encryption.encrypt(JSON.stringify({actor:captured,rule}));
      if(!same(captured) || JSON.stringify(context())!==capturedContext)throw Error('personal_automation_actor_changed');
      db.exec('BEGIN IMMEDIATE');try {
        const current=db.prepare('SELECT revision FROM local_personal_rules_v1 WHERE actor=? AND id=?').get(captured,id);
        if((current?.revision||0)!==expectedRevision)throw Error('personal_automation_revision_conflict');
        db.prepare('INSERT INTO local_personal_rules_v1 VALUES(?,?,?,?) ON CONFLICT(actor,id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload').run(captured,id,rule.revision,payload);db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return structuredClone(rule);
    });tail=run.catch(()=>{});return run;
  }
  async function list(){const actor=identity();await ready();const rows=db.prepare('SELECT id FROM local_personal_rules_v1 WHERE actor=? ORDER BY id LIMIT 101').all(actor);if(rows.length>100)throw Error('personal_automation_limit_invalid');const values=await Promise.all(rows.map(row=>read(actor,row.id)));if(!same(actor))throw Error('personal_automation_actor_changed');return values;}
  const project=(rule,options={})=>{
    const defaults={state:localPersonalAutomationState(rule),dispatchOwner:'device',storageOwner:'device',manualExecutionAvailable:!rule.historyOnly,schedulePeriods:schedulePeriods(rule)};
    return Object.fromEntries(['automationId','employeeId','sourceTaskId','intervalSeconds','startAt','expiresAt','timezone','maxRuns','runCount','state','revision','reasonCode','lastTaskId','dispatchOwner','storageOwner','manualExecutionAvailable','historyOnly',...(options.includeSchedulePeriods===true?['schedulePeriods']:[])].map(key=>[key,defaults[key]??rule[key]]));
  };
  return Object.freeze({list,update,project,migrationComplete:()=>Boolean(db.prepare("SELECT complete FROM local_personal_migration_v1 WHERE actor=?").get(identity())?.complete),finishMigration:()=>db.prepare("INSERT INTO local_personal_migration_v1 VALUES(?,1) ON CONFLICT(actor) DO UPDATE SET complete=1").run(identity()),async get(id){const actor=identity();const rule=await read(actor,id);if(!same(actor))throw Error('personal_automation_actor_changed');return rule;},
    async importInactive(rule){const existing=await this.get(rule.automationId);if(existing){if(existing.migration?.digest!==hash(rule))throw Error('personal_automation_migration_conflict');return existing;}
      return update(rule.automationId,0,()=>({...rule,state:'migration_pending',migration:{digest:hash(rule),originalState:rule.state,centerRevision:rule.revision,token:crypto.randomBytes(32).toString("hex")},revision:0}));},
    async refreshInactive(rule){const old=await this.get(rule.automationId);if(!old || old.state!=="migration_pending" || old.migration.confirmed)throw Error("personal_automation_migration_conflict");if(old.snapshotDigest===rule.snapshotDigest)return old;return update(rule.automationId,old.revision,()=>({...rule,state:"migration_pending",migration:{...old.migration,digest:hash(rule),originalState:rule.state,centerRevision:rule.revision,previousSnapshotDigest:old.snapshotDigest},revision:old.revision}));},
    async activateMigration(id,proof){const rule=await this.get(id);if(!rule || proof?.automationId!==id || proof?.reasonCode!=='migrated_to_device' || proof?.revision!==rule.migration?.centerRevision+1 || proof?.state!=='disabled' || proof.snapshotDigest!==rule.snapshotDigest || proof.receivingDeviceDigest!==hash(rule.migration.token))throw Error('personal_automation_migration_unconfirmed');
      if(rule.state!=='migration_pending')return rule;
      return update(id,rule.revision,old=>{
        const preserved=['automationId','employeeId','sourceTaskId','intervalSeconds','startAt','expiresAt','timezone','maxRuns','runCount','runs','notifications','legacyDefinition','historyOnly','executionInstruction'];
        const next={...old,state:old.migration.originalState,cursorAfter:new Date(now()).toISOString()};
        const originalDigest=hash(preserved.map(key=>[key,old[key]??null])),localDigest=hash(preserved.map(key=>[key,next[key]??null]));
        if(originalDigest!==localDigest)throw Error('personal_automation_migration_preservation_failed');
        return {...next,migration:{...old.migration,confirmed:true,audit:{contractVersion:'local-personal-migration-receipt.v1',ruleDigest:hash(id),originalDigest,localDigest,state:next.state,runCount:next.runCount,historyCount:(next.runs||[]).length,notificationCount:(next.notifications||[]).length,historyOnly:next.historyOnly===true,confirmedAt:new Date(now()).toISOString()}}};
      });},
    async markRead(id,taskId,expectedRevision){return update(id,expectedRevision,old=>{
      if(!old)throw Error('personal_automation_not_found');
      return {...old,notifications:(old.notifications||[]).map(value=>value.taskId===taskId?{...value,readAt:value.readAt||new Date(now()).toISOString()}:value)};
    },false);},
    async change(id,{action,expectedRevision}){if(!['pause','resume','disable'].includes(action))throw Error('personal_automation_request_invalid');return update(id,expectedRevision,old=>{if(!old || old.historyOnly || old.state==='migration_pending' || old.state==='disabled' || action==='resume' && old.pendingSlot && old.pendingSlot.state!=='unknown')throw Error('personal_automation_terminal');return {...old,state:{pause:'paused',resume:'active',disable:'disabled'}[action],cursorAfter:new Date(now()).toISOString()};});},
    async close(){await tail;db.close();},
  });
}
