'use client';
import { useState } from 'react';
import { FileDown } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { PendingLabel, Shimmer } from '../components/house/motion';
import { api } from './api-client';
import { money, Notice } from './parts';

export type Ready={currency:string;count:number;total_minor:string};
export type ExportRecord={id:string;version:number;created_at:string;created_by_name:string;created_by_id:string|null;currency:string|null;total_minor:string|null;reports:{id:string;title:string;owner:string;ownerId:string}[]|null};
export type ExportData={batches:ExportRecord[];ready:Ready[]};
export const readExports=(company:string):Promise<ExportData>=>api('/api/export',undefined,company);
export const reportCount=(count:number)=>`${count} report${count===1?'':'s'}`;

export function saveFile(blob:Blob,name:string) {
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
/** Returns what went wrong, or nothing when the file is saved. */
export async function downloadExport(company:string,batch:{id:string;version:number},format:'csv'|'pdf') {
  try {
    const file=await fetch(`/api/export?id=${batch.id}&format=${format}`,{headers:{'x-claim-company':company}});
    if(!file.ok)return (await file.json()).error as string;
    saveFile(await file.blob(),`claim-batch-${batch.version}.${format}`);
    return '';
  } catch {return 'The download failed. Check your connection and try again.';}
}

/** Exports every approved report. It says how many there are before anything happens. */
export function ExportReports({company,done}:{company:string;done:(message:string)=>void}) {
  const [open,setOpen]=useState(false),[ready,setReady]=useState<Ready[]|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const count=ready?.reduce((sum,item)=>sum+item.count,0)??0;
  async function ask() {
    setOpen(true);setReady(null);setError('');
    try {setReady((await readExports(company)).ready);}catch(problem){setError((problem as Error).message);}
  }
  async function create() {
    setBusy(true);setError('');
    let made=0;
    try {
      // One export holds one currency.
      for(;made<ready!.length;made++)await api('/api/export',{},company);
      setOpen(false);done(made===1?'Export created.':`${made} exports created.`);
    } catch(problem){
      setError(`${made?`${made} of ${ready!.length} exports created. `:''}${(problem as Error).message}`);
    } finally {setBusy(false);}
  }
  return <><Button type="button" onClick={()=>void ask()}><FileDown aria-hidden="true"/>Export approved reports</Button>
    <Dialog open={open} onOpenChange={next=>{if(!busy)setOpen(next);}}><DialogContent>
      <DialogHeader><DialogTitle>{ready?count?`Export ${reportCount(count)}?`:'Nothing to export':'Export approved reports'}</DialogTitle>
        <DialogDescription>{ready&&!count?'Every approved report is already in an export.':`Every approved report is included. You get a CSV and a PDF${(ready?.length??0)>1?' for each currency':''}. Exported does not mean paid.`}</DialogDescription></DialogHeader>
      {!ready&&!error&&<div role="status" aria-label="Counting approved reports…"><Shimmer className="h-11 rounded-lg"/></div>}
      {count>0&&<ul className="divide-y divide-(--edge) rounded-lg border text-sm">{ready!.map(item=><li key={item.currency} className="flex justify-between gap-4 px-4 py-3"><span>{reportCount(item.count)}</span><span className="font-medium tabular-nums">{money(item.total_minor,item.currency)}</span></li>)}</ul>}
      <Notice message={error}/>
      <DialogFooter><DialogClose asChild><Button type="button" variant="outline" disabled={busy}>{ready&&!count?'Close':'Cancel'}</Button></DialogClose>
        {(count>0||!ready)&&<Button type="button" disabled={busy||!count} aria-busy={busy} onClick={()=>void create()}><PendingLabel busy={busy} label="Export" pending="Exporting…"/></Button>}</DialogFooter>
    </DialogContent></Dialog></>;
}
