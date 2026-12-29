'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { PendingLabel, Shimmer } from '../components/house/motion';
import { decimalAmount } from '../lib/expense-money';
import { formatDay, Notice, stateLabel, stateTone, TextField } from './parts';

export type Report={id:string;owner_id:string;title:string;currency:string;version:number;revision:number;state:string;due_date:string|null;total_minor?:string;updated_at?:string};
export const money=(minor:string,currency:string)=>`${decimalAmount(minor,currency)} ${currency}`;

/** Reports as rows. The whole row opens the report; its title is the link for the keyboard and a new tab. */
export function ReportTable({label,reports,empty,updating=false}:{label:string;reports?:Report[];empty?:ReactNode;updating?:boolean}) {
  const router=useRouter();
  const optional='max-md:hidden';
  if(reports?.length===0&&empty)return empty;
  return <div data-table-scroll="" role="region" aria-label={label} aria-busy={!reports||updating} tabIndex={0} className="overflow-x-auto">
    {!reports&&<span role="status" className="sr-only">Loading reports…</span>}
    <table className={`w-full border-collapse transition-opacity duration-150 ${updating?'opacity-60':''}`}>
      <thead><tr><th>Report</th><th className={optional}>Status</th><th className={optional}>Due</th><th className={optional}>Updated</th><th className="text-right">Total</th></tr></thead>
      <tbody>
        {!reports&&[0,1,2].map(row=><tr key={row}><td><Shimmer className="h-5 w-44 rounded"/></td><td className={optional}><Shimmer className="h-5 w-20 rounded"/></td><td className={optional}><Shimmer className="h-5 w-20 rounded"/></td><td className={optional}><Shimmer className="h-5 w-20 rounded"/></td><td><Shimmer className="ml-auto h-5 w-20 rounded"/></td></tr>)}
        {reports?.map(report=>{const href=`/claims?id=${encodeURIComponent(report.id)}`;return <tr key={report.id} data-record-row="" className="cursor-pointer transition-colors duration-150 hover:bg-secondary"
          onClick={event=>{if(!(event.target as HTMLElement).closest('a'))router.push(href);}}>
          <td className="max-w-md"><Link href={href} className="font-medium [overflow-wrap:anywhere] hover:underline">{report.title}</Link>
            <span className="mt-1.5 block md:hidden"><Badge tone={stateTone(report.state)}>{stateLabel(report.state)}</Badge></span></td>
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
export function NewReportDialog({open,onOpenChange,create}:{open:boolean;onOpenChange:(open:boolean)=>void;create:(title:string)=>Promise<string>}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title=String(new FormData(event.currentTarget).get('title')??'');
    setBusy(true);setError('');
    const problem=await create(title);
    setBusy(false);
    if(problem)setError(problem);else onOpenChange(false);
  }
  return <Dialog open={open} onOpenChange={next=>{if(busy)return;setError('');onOpenChange(next);}}><DialogContent>
    <form method="post" onSubmit={submit} className="grid gap-5">
      <DialogHeader><DialogTitle>New report</DialogTitle><DialogDescription>Give the trip or period a name. You add expenses and receipts next.</DialogDescription></DialogHeader>
      <TextField name="title" label="New report title" maxLength={160} readOnly={busy}/>
      <Notice message={error}/>
      <DialogFooter><DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancel</Button></DialogClose><Button type="submit" disabled={busy} aria-busy={busy}><PendingLabel busy={busy} label="Create draft" pending="Creating…"/></Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
