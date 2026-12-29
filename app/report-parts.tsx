'use client';
import type { ReactNode } from 'react';
import { Badge } from '../components/ui/badge';
import { Shimmer } from '../components/house/motion';
import { decimalAmount } from '../lib/expense-money';
import { FormDialog } from './form-dialog';
import { AppLink, useGo } from './link';
import { formatDay, stateLabel, stateTone, TextField } from './parts';
import { warmPage } from './preload';

export type Report={id:string;owner_id:string;owner_name?:string;title:string;currency:string;version:number;revision:number;state:string;due_date:string|null;total_minor?:string;updated_at?:string};
export const money=(minor:string,currency:string)=>`${decimalAmount(minor,currency)} ${currency}`;

/** Reports as rows, with `people` also whose they are. The whole row opens the report; its title is the link for the keyboard and a new tab. */
export function ReportTable({label,reports,empty,updating=false,people=false}:{label:string;reports?:Report[];empty?:ReactNode;updating?:boolean;people?:boolean}) {
  const go=useGo();
  const optional='max-md:hidden';
  if(reports?.length===0&&empty)return empty;
  return <div data-table-scroll="" role="region" aria-label={label} aria-busy={!reports||updating} tabIndex={0} className="overflow-x-auto">
    {!reports&&<span role="status" className="sr-only">Loading reports…</span>}
    <table className={`w-full border-collapse transition-opacity duration-150 ${updating?'opacity-60':''}`}>
      <thead><tr><th>Report</th>{people&&<th className={optional}>Employee</th>}<th className={optional}>Status</th><th className={optional}>Due</th><th className={optional}>Updated</th><th className="text-right">Total</th></tr></thead>
      <tbody>
        {!reports&&[0,1,2].map(row=><tr key={row}><td><Shimmer className="h-5 w-44 rounded"/></td>{people&&<td className={optional}><Shimmer className="h-5 w-24 rounded"/></td>}<td className={optional}><Shimmer className="h-5 w-20 rounded"/></td><td className={optional}><Shimmer className="h-5 w-20 rounded"/></td><td className={optional}><Shimmer className="h-5 w-20 rounded"/></td><td><Shimmer className="ml-auto h-5 w-20 rounded"/></td></tr>)}
        {reports?.map(report=>{const href=`/claims?id=${encodeURIComponent(report.id)}`;return <tr key={report.id} data-record-row="" className="cursor-pointer transition-colors duration-150 hover:bg-secondary"
          onPointerDown={()=>warmPage(href)} onClick={event=>{if(!(event.target as HTMLElement).closest('a'))go(href);}}>
          <td className="max-w-md"><AppLink href={href} className="font-medium [overflow-wrap:anywhere] hover:underline">{report.title}</AppLink>
            {people&&<span className="block text-xs text-muted-foreground md:hidden">{report.owner_name}</span>}
            <span className="mt-1.5 block md:hidden"><Badge tone={stateTone(report.state)}>{stateLabel(report.state)}</Badge></span></td>
          {people&&<td className={optional}>{report.owner_name}</td>}
          <td className={optional}><Badge tone={stateTone(report.state)}>{stateLabel(report.state)}</Badge></td>
          <td className={`whitespace-nowrap ${optional}`}>{formatDay(report.due_date)}</td>
          <td className={`whitespace-nowrap text-muted-foreground ${optional}`}>{formatDay(report.updated_at)}</td>
          <td className="text-right whitespace-nowrap tabular-nums">{money(report.total_minor||'0',report.currency)}</td>
        </tr>;})}
      </tbody>
    </table>
  </div>;
}

/** Asks for the title only. `create` returns what went wrong, or nothing when the report is there. */
export function NewReportForm({create}:{create:(title:string)=>Promise<string>}) {
  return <FormDialog form="report" title="New report" description="Give the trip or period a name. You add expenses and receipts next." action="Create draft" pending="Creating…" submit={data=>create(String(data.title??''))}>
    <TextField name="title" label="New report title" maxLength={160}/>
  </FormDialog>;
}
