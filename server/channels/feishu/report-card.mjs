import { normalizeReportPresentation } from "../report-presentation.mjs";
// Channel-owned presentation only. No HR workflow, recipient inference, links,
// mentions or executable card actions supplied by the caller.
export function createReportCard(reportText, tables) {
  tables = normalizeReportPresentation(reportText, tables);
  if (!tables || typeof reportText !== 'string' || !reportText.trim()) throw new Error('channel_notification_report_invalid');
  const lines = reportText.split('\n');
  const title = lines[0].length <= 64 && lines[0].trim() ? lines.shift() : '运行报告';
  const elements = [];
  if (lines.join('\n').trim()) elements.push(paragraph(lines.join('\n')));
  for (const table of tables) {
    elements.push(paragraph(table.title));
    elements.push({ tag: 'table', page_size: 10, row_height: 'auto', row_max_height: '160px', freeze_first_column: true,
      header_style: { background_style: 'grey', bold: true, text_size: 'normal' },
      columns: table.columns.map((name, index) => ({ name: 'col_' + index, display_name: name, data_type: 'text', width: 'auto', horizontal_align: 'left', vertical_align: 'top' })),
      rows: table.rows.map(row => Object.fromEntries(row.map((cell, index) => ['col_' + index, cell]))) });
  }
  return { schema: '2.0', header: { template: 'blue', title: { tag: 'plain_text', content: title } }, body: { elements } };
}
function paragraph(content) { return { tag: 'div', text: { tag: 'plain_text', content } }; }
