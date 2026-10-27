// Schedule periods belong to the encrypted rule, independently of run receipts.
const fields = ['startAt','expiresAt','intervalSeconds','timezone','state'];
const snapshot = rule => Object.fromEntries(fields.filter(key=>rule[key]!==undefined).map(key => [key,rule[key]]));
export function schedulePeriods(rule) {
  const periods=Array.isArray(rule.schedulePeriods) && rule.schedulePeriods.length ? rule.schedulePeriods : [{...snapshot(rule),effectiveFrom:rule.startAt,legacy:true}];
  return periods.map(period=>({...snapshot(period),effectiveFrom:period.effectiveFrom,...(period.effectiveUntil ? {effectiveUntil:period.effectiveUntil} : {}),...(period.legacy ? {legacy:true} : {})}));
}
export function retainSchedulePeriods(previous, next, timestamp) {
  if (!previous) return next.migration || next.historyOnly ? schedulePeriods(next) : [{...snapshot(next),effectiveFrom:new Date(timestamp).toISOString()}];
  const periods = schedulePeriods(previous);
  if (fields.every(key => previous[key] === next[key])) return periods;
  const at = new Date(timestamp).toISOString();
  return [...periods.slice(0,-1),{...periods.at(-1),effectiveUntil:at},{...snapshot(next),effectiveFrom:at}];
}
