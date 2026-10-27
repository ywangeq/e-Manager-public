import { allowedTime } from "../../shared/local-calendar-schedule.mjs";

// Forecast from the main-owned nextAt, not another schedule or execution store.
export function localCalendarWeek(rule, days, now) {
  const slots = new Map();
  if (!rule?.configured) return days.map(day => ({...day,localEvents:[]}));
  if (!rule.enabled) {
    const today = days.find(day => day.start <= now && now < day.end);
    if (today) slots.set(today.start,[now]);
  } else {
    let next = Date.parse(rule.nextAt);
    const interval = rule.intervalMinutes * 60_000;
    if (Number.isFinite(next) && interval >= 15*60_000 && interval <= 10080*60_000 &&
      [rule.windowStart,rule.windowEnd].every(value => Number.isInteger(value) && value >= 0 && value < 1440)) {
      // Bound work even when the saved timestamp is old; missed runs are omitted.
      for (let i=0; i<800 && next < days.at(-1).end; i++) {
        next = allowedTime(next,rule.windowStart,rule.windowEnd);
        const day = days.find(day => day.start <= next && next < day.end);
        if (day && next >= now) slots.set(day.start,[...(slots.get(day.start)||[]),next]);
        next += interval;
      }
    }
  }
  const past=new Map();
  for(const period of rule.calendarPeriods || []) {
    const interval=period.intervalMinutes*60_000;
    const from=Math.max(period.effectiveFrom,days[0].start),until=Math.min(period.effectiveUntil ?? now,now,days.at(-1).end);
    if(!period.enabled || !Number.isFinite(period.anchor) || interval<15*60_000 || until<=from)continue;
    let next=period.anchor;
    if(period.windowStart===period.windowEnd)next+=Math.max(0,Math.ceil((from-next)/interval))*interval;
    for(let i=0;i<1_000_000 && next<until;i++) {
      next=allowedTime(next,period.windowStart,period.windowEnd);
      if(next>=until)break;
      const day=days.find(day=>day.start<=next && next<day.end);
      if(day && next>=from)past.set(day.start,[...(past.get(day.start)||[]),next]);
      next+=interval;
    }
  }
  return days.map(day => {const times=slots.get(day.start)||[],history=past.get(day.start)||[];return {...day,localEvents:[
    ...(history.length ? [{kind:"local",past:true,localRule:rule,first:history[0],last:history.at(-1),count:history.length}] : []),
    ...(times.length ? [{kind:"local",localRule:rule,first:times[0],last:times.at(-1),count:times.length}] : []),
  ]};});
}
