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

// RFC 4180 reader with bounded input and row count; embedded commas/newlines and
// doubled quotes remain data rather than shifting subsequent columns.
export function parseCsv(input:string):string[][] {
  if(Buffer.byteLength(input)>1024*1024)throw new Error('CSV must be at most 1 MB.');
  const rows:string[][]=[];let row:string[]=[],field='',quoted=false,closed=false;
  for(let i=0;i<input.length;i++){
    const ch=input[i];
    if(quoted){if(ch==='"'){if(input[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=ch;continue;}
    if(ch==='"'){if(field||closed)throw new Error('Unexpected quote in CSV.');quoted=true;continue;}
    if(ch===','||ch==='\n'||ch==='\r'){row.push(field);field='';closed=false;if(ch!==','){if(ch==='\r'&&input[i+1]==='\n')i++;rows.push(row);row=[];if(rows.length>1001)throw new Error('Import at most 1000 rows.');}continue;}
    if(closed)throw new Error('Unexpected text after a quoted CSV field.');field+=ch;
  }
  if(quoted)throw new Error('Unclosed quoted CSV field.');if(field||row.length||closed){row.push(field);rows.push(row);}
  return rows;
}
