const calendarDay = (value) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date(value));

export function opsCalendarDays(days, since, until) {
  if (!days.length) return [];
  const start = since ? calendarDay(since) : days[0];
  const end = since ? calendarDay(until) : days.at(-1);
  const rows = [];
  const cursor = new Date(start + "T00:00:00Z");
  while (cursor.toISOString().slice(0, 10) <= end) {
    const day = cursor.toISOString().slice(0, 10);
    rows.push(day);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return rows;
}
