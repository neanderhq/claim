'use client';
import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Badge } from '../components/ui/badge';
import { Shimmer } from '../components/house/motion';
import { FormDialog } from './form-dialog';
import { AppLink, useGo } from './link';
import { formatDay, money, Person, RecordTable, stateLabel, stateTone, TextField, When } from './parts';
import { warmPage } from './preload';

export type Report={id:string;owner_id:string;owner_name?:string;title:string;currency:string;version:number;revision:number;state:string;due_date:string|null;total_minor?:string;updated_at?:string};

/** Reports as rows, with whose they are. The whole row opens the report; its title is the link for the keyboard and a new tab. */
export function ReportTable({label,reports,empty,updating=false,frame=false}:{label:string;reports?:Report[];empty?:ReactNode;updating?:boolean;frame?:boolean}) {
  const go=useGo();
  const wide='max-md:hidden',cell=(width:string)=><td className={wide}><Shimmer className={`h-5 ${width} rounded`}/></td>;
  if(reports?.length===0&&empty)return frame?<div data-table-frame="" className="overflow-clip">{empty}</div>:empty;
  return <>{!reports&&<span role="status" className="sr-only">Loading reports…</span>}
    <RecordTable label={label} busy={!reports||updating} frame={frame} head={<><th>Report</th><th className={wide}>Employee</th><th className={wide}>Status</th><th className={wide}>Due</th><th className="text-right!">Total</th><th className={`w-10 ${wide}`}><span className="sr-only">Open</span></th></>}>
      {!reports&&[0,1,2].map(row=><tr key={row}><td><Shimmer className="h-9 w-44 rounded"/></td>{cell('w-28')}{cell('w-20')}{cell('w-20')}<td><Shimmer className="ml-auto h-5 w-20 rounded"/></td><td className={wide}/></tr>)}
      {reports?.map(report=>{const href=`/claims?id=${encodeURIComponent(report.id)}`,state=<Badge tone={stateTone(report.state)}>{stateLabel(report.state)}</Badge>;return <tr key={report.id} data-record-row="" className={`cursor-pointer transition-[background-color,opacity] duration-150 hover:bg-secondary ${updating?'opacity-60':''}`}
        onPointerDown={()=>warmPage(href)} onClick={event=>{if(!(event.target as HTMLElement).closest('a'))go(href);}}>
        <td className="max-w-md"><AppLink href={href} className="font-medium [overflow-wrap:anywhere] hover:underline">{report.title}</AppLink>
          <span className="block text-xs text-muted-foreground max-md:hidden">Updated <When at={report.updated_at}/></span>
          <span className="mt-1 block text-muted-foreground md:hidden"><Person id={report.owner_id} name={report.owner_name}/></span><span className="mt-1.5 block md:hidden">{state}</span></td>
        <td className={wide}><Person id={report.owner_id} name={report.owner_name}/></td>
        <td className={wide}>{state}</td>
        <td className={`whitespace-nowrap ${wide}`}>{formatDay(report.due_date)}</td>
        <td className="text-right whitespace-nowrap tabular-nums">{money(report.total_minor||'0',report.currency)}</td>
        <td className={wide}><ChevronRight aria-hidden="true" className="size-4 text-muted-foreground"/></td>
      </tr>;})}
    </RecordTable></>;
}

/** Asks for the title only. `create` returns what went wrong, or nothing when the report is there. */
export function NewReportForm({create}:{create:(title:string)=>Promise<string>}) {
  return <FormDialog form="report" title="New report" description="Give the trip or period a name. You add expenses and receipts next." action="Create draft" pending="Creating…" submit={data=>create(String(data.title??''))}>
    <TextField name="title" label="New report title" maxLength={160}/>
  </FormDialog>;
}
