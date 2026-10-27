import { awaitAbortableOperation } from "../shared/abortable-operation.mjs";
import { allowedTime } from "../shared/local-calendar-schedule.mjs";
export { allowedTime } from "../shared/local-calendar-schedule.mjs";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { CALENDAR_CACHE_CONTRACT as contract } from "../shared/calendar-cache-contract.mjs";

// Main-owned local rule, not a mirror of Center's employee automation records.
// This SQLite store contains only anonymous rules; the separate encrypted
// display cache owns historical calendar bodies and never restores executions.
export function createLocalCalendarService({ databasePath, employee, submitInstruction, connection, context, projection,
  notify = () => {}, onClockTick = async () => {}, now = () => Date.now(), intervalMs = 12*60*60_000 }) {
  fs.mkdirSync(path.dirname(databasePath),{recursive:true,mode:0o700});
  const db = new DatabaseSync(databasePath);
  fs.chmodSync(databasePath,0o600);
  db.exec("CREATE TABLE IF NOT EXISTS local_calendar_rule_v1 (actor_digest TEXT PRIMARY KEY, enabled INTEGER NOT NULL, next_due INTEGER NOT NULL)");
  const columns=new Set(db.prepare("PRAGMA table_info(local_calendar_rule_v1)").all().map(column=>column.name));
  const migrating=!columns.has("interval_minutes");
  db.exec("BEGIN");
  for(const [name,value] of [["interval_minutes",intervalMs/60_000],["window_start",0],["window_end",0],["calendar_periods","'[]'"]]){
    if(!columns.has(name))db.exec(`ALTER TABLE local_calendar_rule_v1 ADD COLUMN ${name} ${name==='calendar_periods'?'TEXT':'INTEGER'} NOT NULL DEFAULT ${value}`);
  }
  if(migrating)db.prepare("UPDATE local_calendar_rule_v1 SET next_due=?").run(now()+intervalMs);
  db.exec("COMMIT");
  const getRule=key=>key && db.prepare("SELECT * FROM local_calendar_rule_v1 WHERE actor_digest=?").get(key);
  const period=(row,at)=>({effectiveFrom:at,anchor:row.next_due,enabled:Boolean(row.enabled),intervalMinutes:row.interval_minutes,windowStart:row.window_start,windowEnd:row.window_end});
  // Older sync rules have no original anchor. Retain from observation onward;
  // never backdate an advancing next_due into invented historical evidence.
  const observe=(row,at)=>{
    const periods=JSON.parse(row.calendar_periods);
    if(periods.length)return periods;
    const initial=[period(row,at)];
    db.prepare("UPDATE local_calendar_rule_v1 SET calendar_periods=? WHERE actor_digest=?").run(JSON.stringify(initial),row.actor_digest);
    return initial;
  };
  for(const row of db.prepare("SELECT * FROM local_calendar_rule_v1").all())observe(row,now());
  const nextDue=(timestamp,row={interval_minutes:intervalMs/60_000,window_start:0,window_end:0})=>allowedTime(timestamp+row.interval_minutes*60_000,row.window_start,row.window_end);
  let suspended = false, closed = false, busy = false, lastPhase = "not_synced", phaseActor = "", timer = null, scanning = false, firstReadPending = true, generation = 0;
  const actor = () => {const value=context();return value?.actorKey ? {key:crypto.createHash("sha256").update(JSON.stringify([value.center,value.actorKey])).digest("hex"),version:value.actorVersion} : null;};
  let verificationController = new AbortController();
  let executionController = new AbortController();
  const available = () => Boolean(employee()?.id && submitInstruction);
  const cancel = () => {executionController.abort();executionController=new AbortController();};
  const same = original => JSON.stringify(context())===JSON.stringify(original);
  const scope = () => actor()?.key;
  const clearPhase = () => {if(phaseActor!==scope()){phaseActor=scope();lastPhase="not_synced";firstReadPending=true;}};
  function read() {
    clearPhase();const key=scope();const row=getRule(key);
    return {ok:Boolean(key),source:"local",employeeId:employee()?.id,employeeName:employee()?.name,configured:Boolean(row),enabled:Boolean(row?.enabled),intervalMinutes:row?.interval_minutes ?? intervalMs/60_000,windowStart:row?.window_start ?? 0,windowEnd:row?.window_end ?? 0,nextAt:row?.enabled?new Date(row.next_due).toISOString():null,
      calendarPeriods:row ? JSON.parse(row.calendar_periods) : [],phase:busy?"syncing":lastPhase,available:available(),policy:"app_running_no_catchup"};
  }
  async function sync(input = weekWindow(now())) {
    if(!scope() || !available() || closed || suspended) throw new Error("local_calendar_unavailable");
    if(busy) throw new Error("local_calendar_busy");
    const range=contract.normalizeInput(input), original=context(), revision=generation, startedAt=now();
    const signal=executionController.signal;
    busy=true;phaseActor=scope();lastPhase="syncing";notify();
    try {
      const completed=await awaitAbortableOperation(submitInstruction({employeeId:employee().id,
        requestId:crypto.randomUUID(),message:`请同步本周日程，设备时区 ${Intl.DateTimeFormat().resolvedOptions().timeZone}，范围 ${range.start} 至 ${range.end}（结束不含）。完整读取当前用户主日历的日程及所有后续分页，保留实际来源链接，区分成功空结果、无权限、未接入及查询失败。只读，不创建或修改日程。`,signal}),signal);
      if(!same(original) || revision!==generation || closed || suspended)throw new Error("local_calendar_actor_changed");
      if(completed?.ok!==true)throw new Error("local_calendar_query_failed");
      // Task success alone cannot overwrite the historical display. Only fresh,
      // acknowledged result coverage proves that the displayed week was read.
      const fresh=(projection.read(original).snapshots||[]).filter(item=>Date.parse(item.fetchedAt)>=startedAt)
        .sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
      let covered=Date.parse(range.start);
      for(const item of fresh){if(Date.parse(item.start)<=covered)covered=Math.max(covered,Date.parse(item.end));}
      if(covered<Date.parse(range.end))throw new Error("local_calendar_projection_unavailable");
      lastPhase="ready";
      return {ok:true,source:"local"};
    } catch {
      if(same(original) && revision===generation){lastPhase="unavailable";projection.failed(original,{toolId:contract.toolId,operationId:contract.operationId});}
      throw new Error("local_calendar_sync_failed");
    } finally {busy=false;notify();}
  }
  return Object.freeze({read,sync,
    configure(input) {
      const keys=input && Object.keys(input).sort().join(",");
      const toggling=keys==="enabled" && typeof input.enabled==="boolean";
      const setting=keys==="intervalMinutes,windowEnd,windowStart" && Number.isInteger(input.intervalMinutes) && input.intervalMinutes>=15 && input.intervalMinutes<=10080
        && [input.windowStart,input.windowEnd].every(value=>Number.isInteger(value)&&value>=0&&value<1440);
      const row=getRule(scope());
      if((!toggling && !setting) || !row || closed)throw new Error("local_calendar_rule_invalid");
      const updated=setting?{...row,interval_minutes:input.intervalMinutes,window_start:input.windowStart,window_end:input.windowEnd}:{...row,enabled:Number(input.enabled)};
      const at=now(),due=nextDue(at,updated),periods=observe(row,at);
      const history=[...periods.slice(0,-1),{...periods.at(-1),effectiveUntil:at},period({...updated,next_due:due},at)];
      db.prepare("UPDATE local_calendar_rule_v1 SET enabled=?,next_due=?,interval_minutes=?,window_start=?,window_end=?,calendar_periods=? WHERE actor_digest=?")
        .run(updated.enabled,due,updated.interval_minutes,updated.window_start,updated.window_end,JSON.stringify(history),scope());
      generation++;verificationController.abort();verificationController=new AbortController();cancel();if(busy)lastPhase="not_synced";if(toggling && input.enabled)firstReadPending=true;
      notify();return read();
    },
    async tick() {
      if(closed || scanning || suspended || busy || !available())return;
      clearPhase();const key=scope();if(!key)return;
      const original=context(), revision=generation, timestamp=now();
      scanning=true;
      try {
        let row=db.prepare("SELECT * FROM local_calendar_rule_v1 WHERE actor_digest=?").get(key);
        if(row && !row.enabled)return;
        if(!row || firstReadPending){
          // Provision only after an existing account association is verified.
          // This never launches OAuth or grants missing calendar permissions.
          const signal=AbortSignal.any([verificationController.signal,AbortSignal.timeout(10_000)]);
          await awaitAbortableOperation(connection.check(undefined,{signal}),signal);const status=await awaitAbortableOperation(connection.status(),signal);
          if(closed || suspended || revision!==generation || !same(original))return;
          if(status.state!=="authenticated") {lastPhase="waiting_connection";notify();return;}
          db.prepare("INSERT INTO local_calendar_rule_v1 (actor_digest,enabled,next_due) VALUES(?,1,?) ON CONFLICT(actor_digest) DO NOTHING").run(key,timestamp);
          row=db.prepare("SELECT * FROM local_calendar_rule_v1 WHERE actor_digest=?").get(key);
          observe(row,timestamp);
          if(!row.enabled)return;
        }
        if(busy)return;
        firstReadPending=false;
        if(timestamp<row.next_due)return;
        if(allowedTime(timestamp,row.window_start,row.window_end)!==timestamp){
          db.prepare("UPDATE local_calendar_rule_v1 SET next_due=? WHERE actor_digest=?").run(allowedTime(timestamp,row.window_start,row.window_end),key);notify();return;
        }
        db.prepare("UPDATE local_calendar_rule_v1 SET next_due=? WHERE actor_digest=?").run(nextDue(timestamp,row),key);
        // Persisted due time survives startup/renewal; missed slots never replay.
        if(timestamp-row.next_due>60_000){notify();return;}
        try{await sync();}catch{/* Phase only; no private vendor error logging. */}
      } finally {scanning=false;}
    },
    start(){
      if(timer || closed)return;
      const tick=()=>{if(closed || suspended)return;void onClockTick().catch(()=>{});void this.tick().catch(()=>{});};
      timer=setInterval(tick,15_000);timer.unref?.();
      tick();
    },
    invalidate(){generation++;verificationController.abort();verificationController=new AbortController();cancel();projection.setContext(null);phaseActor="";firstReadPending=true;lastPhase="not_synced";notify();},
    suspend(){suspended=true;this.invalidate();},
    resume(){suspended=false;firstReadPending=true;notify();},
    async close(){if(closed)return;closed=true;verificationController.abort();clearInterval(timer);cancel();db.close();},
  });
}
export function weekWindow(timestamp) {
  const start=new Date(timestamp);start.setHours(0,0,0,0);start.setDate(start.getDate()-(start.getDay()+6)%7);
  const end=new Date(start);end.setDate(end.getDate()+7);
  return {start:start.toISOString(),end:end.toISOString()};
}
