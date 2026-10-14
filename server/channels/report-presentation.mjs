// Channel-neutral bounded table presentation; no vendor layout or domain policy.
export function normalizeReportTables(value) {
  if (value === undefined) return null;
  if (!Array.isArray(value) || !value.length || value.length > 5) throw invalid();
  return value.map(table => {
    if (!table || Object.keys(table).sort().join() !== 'columns,rows,title' || !text(table.title, 80) ||
        !Array.isArray(table.columns) || !table.columns.length || table.columns.length > 6 ||
        table.columns.some(column => !text(column, 40)) || !Array.isArray(table.rows) || !table.rows.length || table.rows.length > 100 ||
        table.rows.some(row => !Array.isArray(row) || row.length !== table.columns.length || row.some(cell => !text(cell, 300, true)))) throw invalid();
    return { title: table.title, columns: [...table.columns], rows: table.rows.map(row => [...row]) };
  });
}
export function normalizeReportPresentation(reportText, value) {
  const tables = normalizeReportTables(value);
  if (tables && Buffer.byteLength(JSON.stringify({ reportText, tables })) > 16000) throw invalid();
  return tables;
}
function text(value, max, empty = false) { return typeof value === 'string' && value.length <= max && (empty || value.trim()) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value); }
function invalid() { return Object.assign(new Error('channel_notification_report_invalid'), { code: 'channel_notification_report_invalid' }); }
