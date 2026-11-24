export function escapeCsv(value: unknown): string {
  const text = String(value ?? '');
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
export function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return '';
  const columns = Object.keys(rows[0]);
  return [columns, ...rows.map(row => columns.map(column => row[column]))].map(row => row.map(escapeCsv).join(',')).join('\n') + '\n';
}

// RFC 4180 export cells; guard every spreadsheet formula prefix and quote all
// cells so commas, quotes, tabs and embedded line breaks remain unambiguous.
export function csvCell(value: unknown): string {
  const text=String(value??'').replace(/^[=+\-@\t\r]/,match=>`'${match}`);
  return `"${text.replaceAll('"','""')}"`;
}
export function csvRow(values: unknown[]): string { return values.map(csvCell).join(','); }
