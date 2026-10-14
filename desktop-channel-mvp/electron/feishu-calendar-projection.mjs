import { CALENDAR_CACHE_CONTRACT as contract } from "../shared/calendar-cache-contract.mjs";

// Display of acknowledged reads or an encrypted account-scoped historical copy.
// Only the trusted main transport supplies results. Renderer may only read.
export function createFeishuCalendarProjection({ notify = () => {}, now = () => Date.now(), persist = () => false } = {}) {
  let context = null, snapshots = [], failed = false, cached = false;
  let observation = "calendar_query_unrecognized";
  const primaryIds = new Set(), pages = new Map();
  const same = value => context && value && ["actorKey", "actorVersion", "center", "associationGeneration"].every(key => value[key] === context[key]);
  return Object.freeze({
    acceptOfficial(value, acknowledged) {
      if(!same(value))return false;
      const claim=acknowledged.claim;
      if(claim?.input?.mode!=="execute" || claim.input.operation?.domain!=="calendar")return false;
      try {
        const data=officialData(acknowledged.result);
        if(claim.input.operation.path==="calendar/calendars/primary") {
          if(!Array.isArray(data?.calendars))throw Error();
          for(const item of data.calendars)if(item?.calendar?.type==="primary" && typeof item.calendar.calendar_id==="string")primaryIds.add(item.calendar.calendar_id);
          observation="calendar_primary_identified";return false;
        }
        const query=officialCalendarQuery(claim,primaryIds);
        if(!query){observation="calendar_query_unrecognized";return false;}
        const rows=Array.isArray(data)?data:data?.items;
        if(!Array.isArray(rows))throw Error();
        let events=projectEvents(rows).events;
        if(query.paged) {
          if(typeof claim.taskId!=="string" || !claim.taskId)throw Error();
          if(typeof data.has_more!=="boolean")throw Error();
          const key=JSON.stringify([claim.taskId,query.calendarId,query.input,claim.input.operation.path]);
          let page=query.pageToken?pages.get(key):{nextToken:"",events:[],seen:new Set()};
          if(!page || page.nextToken!==query.pageToken)throw Error();
          events=[...page.events,...events];
          const seen=new Set([...page.seen,query.pageToken]);
          if(data.has_more) {
            if(typeof data.page_token!=="string" || !data.page_token || seen.has(data.page_token))throw Error();
            if(pages.size>=128 && !pages.has(key))pages.delete(pages.keys().next().value);
            pages.set(key,{nextToken:data.page_token,events,seen});
            observation="calendar_query_partial";return false;
          }
          pages.delete(key);
        } else if(data?.has_more===true)throw Error();
        events=[...new Map(events.map(event=>[JSON.stringify([event.eventRef,event.start,event.end]),event])).values()];
        const accepted=this.accept(value,{claim:{toolId:contract.toolId,operationId:contract.operationId,input:query.input},result:{events}});
        observation=accepted?"calendar_query_complete":"calendar_query_failed";return accepted;
      } catch {observation="calendar_query_failed";return false;}
    },
    observation:()=>observation,
    retireTask(taskId) {for(const key of pages.keys())if(JSON.parse(key)[0]===taskId)pages.delete(key);},
    setContext(value) {
      if (same(value) || (!value && !context)) return;
      context = value ? Object.freeze({ ...value }) : null;
      primaryIds.clear();pages.clear();observation="calendar_query_unrecognized";
      snapshots = []; failed = false; cached = false; notify();
    },
    restore(value, saved) {
      if (!same(value) || snapshots.length || !Array.isArray(saved) || !saved.length || saved.length > 4) return false;
      try {
        const restored = saved.map(snapshot => ({...contract.normalizeInput(snapshotRange(snapshot)),
          fetchedAt: snapshot.fetchedAt, ...contract.normalizeResult({events:snapshot.events})}));
        if (restored.some(snapshot => !Number.isFinite(Date.parse(snapshot.fetchedAt)))) return false;
        snapshots = restored; cached = true; notify(); return true;
      } catch { return false; }
    },
    accept(value, { claim, result }) {
      if (!same(value) || claim.toolId !== contract.toolId || claim.operationId !== contract.operationId) return false;
      let range, data;
      try { range = contract.normalizeInput(claim.input); data = contract.normalizeResult(result); } catch { return false; }
      const previous=new Map(snapshots.flatMap(snapshot=>snapshot.events).map(event=>[JSON.stringify([event.eventRef,event.start,event.end]),event]));
      data.events=data.events.map(event=>{
        const old=previous.get(JSON.stringify([event.eventRef,event.start,event.end]));
        return {...(old?.calendarUrl?{calendarUrl:old.calendarUrl}:{}),...(old?.meetingUrl?{meetingUrl:old.meetingUrl}:{}),...event};
      });
      // Replace only the queried coverage, including a successful empty read.
      // A daily query must preserve the untouched parts of a weekly snapshot.
      snapshots = [...snapshots.flatMap(old => {
        if (Date.parse(old.end) <= Date.parse(range.start) || Date.parse(old.start) >= Date.parse(range.end)) return [old];
        return [
          ...(Date.parse(old.start) < Date.parse(range.start) ? [{ ...old, end: range.start }] : []),
          ...(Date.parse(old.end) > Date.parse(range.end) ? [{ ...old, start: range.end }] : []),
        ];
      }),
        { ...range, fetchedAt: new Date(now()).toISOString(), events: structuredClone(data.events) }].slice(-4);
      failed = false; cached = false;
      Promise.resolve(persist(value, structuredClone(snapshots))).catch(() => {});
      notify(); return true;
    },
    failed(value, claim) {
      if (!same(value) || claim.toolId !== contract.toolId || claim.operationId !== contract.operationId) return;
      failed = true; notify();
    },
    read(value) {
      if (!same(value)) return { ok: true, phase: "not_synced", snapshots: [] };
      if (failed) return { ok: true, phase: "unavailable", cached, snapshots: structuredClone(snapshots) };
      if (!snapshots.length) return { ok: true, phase: "not_synced", snapshots: [] };
      return { ok: true, cached, phase: cached || snapshots.some(snapshot => now() - Date.parse(snapshot.fetchedAt) > 15 * 60_000) ? "stale" : "ready", snapshots: structuredClone(snapshots) };
    },
  });
}

function snapshotRange(snapshot) { return {start:snapshot.start,end:snapshot.end}; }

// Presentation projection only; execution and pagination belong to the official
// CLI. No vendor body enters the renderer or unencrypted local persistence.
export function projectOfficialCalendarResult(result) {
  const data=officialData(result);
  if(data?.has_more===true)throw Error("calendar_cache_query_failed");
  return projectEvents(Array.isArray(data)?data:data?.items);
}
function officialData(result) {
  const response=result?.data?.data?.officialResult || result?.data;
  if(result?.ok!==true || result.status!=="completed" || result.data?.truncated===true || response?.ok!==true || response.truncated===true || response.has_more===true || response.data?.truncated===true)throw Error("calendar_cache_query_failed");
  return response.data;
}
function projectEvents(rows) {
  if(!Array.isArray(rows))throw Error();
  const time = value => value?.date || new Date(value?.datetime || value?.date_time || Number(value?.timestamp)*1000).toISOString();
  return contract.normalizeResult({events:rows.flatMap(raw => {
    const event=raw.meta_data || raw;
    if(event.status==="cancelled")return [];
    const value = {eventRef:event.event_id,title:event.summary || "(untitled)",start:time(event.start_time || event.start),end:time(event.end_time || event.end)};
    if (event.app_link) value.calendarUrl = event.app_link;
    if (event.vchat?.meeting_url) value.meetingUrl = event.vchat.meeting_url;
    return [value];
  })});
}

// Recognize a supported read result for display; this never selects or executes
// a command and unsupported formats leave the existing cache untouched.
export function officialCalendarRange(claim) {
  return officialCalendarQuery(claim)?.input || null;
}
function officialCalendarQuery(claim,primaryIds=new Set()) {
  if(claim?.toolId!==contract.toolId || claim.operationId!==contract.operationId ||
    claim.input?.mode!=="execute" || claim.input.operation?.risk!=="read")return null;
  const argv=claim.input.argv;
  if(!Array.isArray(argv))return null;
  const mode=claim.input.operation.path;
  const paths={"calendar/+agenda":["calendar","+agenda"],"calendar/+search-event":["calendar","+search-event"],"calendar/events/instance_view":["calendar","events","instance_view"],"calendar/events/search_event":["calendar","events","search_event"]};
  const command=paths[mode];
  if(!command || command.some((part,index)=>argv[index]!==part))return null;
  const flags=new Map();
  const allowed=mode==="calendar/events/search_event"?["--params","--json","--as","--format"]:mode==="calendar/events/instance_view"?["--params","--as","--format"]:
    ["--start","--end","--calendar-id","--as","--format",...(mode==="calendar/+search-event"?["--query","--page-token","--page-size"]:[])];
  for(let i=command.length;i<argv.length;i++){
    const [name,...equal]=argv[i].split("=");
    if(!allowed.includes(name) || flags.has(name))return null;
    const value=equal.length?equal.join("="):argv[++i];
    if(typeof value!=="string" || (!value && name!=="--query") || (name==="--as" && value!=="user") || (name==="--format" && value!=="json"))return null;
    flags.set(name,value);
  }
  const iso=value=>{if(typeof value!=="string")throw Error();if(/^\d{10}$/.test(value))return new Date(Number(value)*1000).toISOString();if(!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value))throw Error();return new Date(value.length===10?value+"T00:00:00":value).toISOString();};
  try {
    let calendarId=flags.get("--calendar-id") || "primary",start=flags.get("--start"),end=flags.get("--end");
    let pageToken=flags.get("--page-token") || "";
    if(mode==="calendar/events/search_event") {
      const params=JSON.parse(flags.get("--params")),body=JSON.parse(flags.get("--json"));
      if(!params || Object.keys(params).some(key=>!["calendar_id","page_token","page_size","user_id_type"].includes(key)) ||
        !body || body.query!=="" || Object.keys(body).some(key=>!["query","filter"].includes(key)) ||
        !body.filter || Object.keys(body.filter).some(key=>key!=="time_range") ||
        !body.filter.time_range || Object.keys(body.filter.time_range).some(key=>!["start_time","end_time"].includes(key)))return null;
      calendarId=params.calendar_id;pageToken=params.page_token || "";
      if(typeof pageToken!=="string")return null;
      start=body.filter.time_range.start_time;end=body.filter.time_range.end_time;
    } else if(mode==="calendar/events/instance_view") {
      const params=JSON.parse(flags.get("--params"));
      if(!params || Object.keys(params).some(key=>!["calendar_id","start_time","end_time","user_id_type"].includes(key)))return null;
      calendarId=params.calendar_id;start=params.start_time;end=params.end_time;
    }
    if(calendarId!=="primary" && !primaryIds.has(calendarId))return null;
    if(flags.get("--query"))return null;
    return {input:contract.normalizeInput({start:iso(start),end:iso(end)}),calendarId,
      paged:["calendar/+search-event","calendar/events/search_event"].includes(mode),pageToken};
  } catch{return null;}
}
