'use client';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { Download, FileDown, Lock } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { PageHeading } from '../components/house/app-shell';
import { Shimmer } from '../components/house/motion';
import { ApiError } from './api-client';
import { downloadExport, ExportReports, readExports, reportCount, type ExportData, type ExportRecord } from './export-files';
import { NoCompany } from './home';
import { keep, recall } from './kept';
import { AppLink } from './link';
import { EmptyState, formatTime, Notice, Toast, useLast } from './parts';
import { keys } from './preload';
import { money } from './report-parts';
import { useWorkspace } from './workspace';

const total=(batch:ExportRecord)=>batch.currency&&batch.total_minor?money(batch.total_minor,batch.currency):'—';

export function ExportsScreen() {
  const {selected,membership}=useWorkspace();
  if(!selected||!membership)return <NoCompany/>;
  if(!['admin','finance'].includes(membership.role))return <Card><EmptyState icon={Lock} title="Exports are for finance">Ask an administrator if you need them.</EmptyState></Card>;
  return <Suspense><Exports key={membership.id} company={selected} memberId={membership.id}/></Suspense>;
}

function Exports({company,memberId}:{company:string;memberId:string}) {
  const {load:loadWorkspace}=useWorkspace(),asked=useSearchParams().get('export');
  const [data,setData]=useState<ExportData|null>(()=>recall<ExportData>(keys.exports(memberId))??null),[problem,setProblem]=useState(''),[message,setMessage]=useState('');
  const load=useCallback(async()=>{
    try {const next=await readExports(company);keep(keys.exports(memberId),next);setData(next);setProblem('');}
    catch(error) {
      setProblem((error as Error).message);
      if(error instanceof ApiError&&[401,403].includes(error.status)){setData(null);void loadWorkspace(undefined,true);}
    }
  },[company,memberId,loadWorkspace]);
  useEffect(()=>{void Promise.resolve().then(load);},[load]);
  const good=/created\.$/.test(message);
  useEffect(()=>{if(!good)return;const timer=setTimeout(()=>setMessage(''),6000);return()=>clearTimeout(timer);},[good,message]);
  const chosen=data?.batches.find(batch=>batch.id===asked)??null,shown=useLast(chosen);
  const waiting=data?.ready.reduce((sum,item)=>sum+item.count,0)??0;
  const open=(id:string)=>{setMessage('');window.history.pushState(null,'',`/exports?export=${id}`);};
  const files=(batch:ExportRecord,small=true)=>(['csv','pdf'] as const).map(format=><Button key={format} type="button" size={small?'sm':'default'} variant="outline" aria-label={`Download ${format.toUpperCase()} of export ${batch.version}`}
    onClick={()=>void downloadExport(company,batch,format).then(setMessage)}><Download aria-hidden="true"/>{format.toUpperCase()}</Button>);
  const exportButton=waiting>0&&<ExportReports company={company} done={text=>{setMessage(text);void load();}}/>;
  const toast=message&&<Toast id="export-notice" message={message} good={good} close={()=>setMessage('')}/>;
  return <><PageHeading title="Exports" description="The files made for your accounts. Exported does not mean paid.">{Boolean(data?.batches.length)&&exportButton}</PageHeading>
    {problem&&<div className="mb-4 flex flex-wrap items-center gap-3"><Notice message={problem} className="flex-1"/><Button type="button" variant="outline" onClick={()=>void load()}>Try again</Button></div>}
    {(data||!problem)&&<div data-table-frame="" className="overflow-clip">{data&&!data.batches.length?<EmptyState icon={FileDown} title="No exports yet" action={exportButton}>{waiting?`${reportCount(waiting)} approved and ready.`:'Reports show up here after they are approved and exported.'}</EmptyState>
      :<div data-table-scroll="" role="region" aria-label="Exports" aria-busy={!data} tabIndex={0} className="overflow-x-auto"><table className="w-full border-collapse">
        <thead><tr><th>Export</th><th className="max-md:hidden">Created by</th><th className="max-md:hidden">Reports</th><th className="text-right">Total</th><th className="max-md:hidden"><span className="sr-only">Files</span></th></tr></thead>
        <tbody>{!data?[0,1,2].map(row=><tr key={row}><td><Shimmer className="h-5 w-44 rounded"/></td><td className="max-md:hidden"><Shimmer className="h-5 w-24 rounded"/></td><td className="max-md:hidden"><Shimmer className="h-5 w-20 rounded"/></td><td><Shimmer className="ml-auto h-5 w-20 rounded"/></td><td className="max-md:hidden"/></tr>)
          :data.batches.map(batch=><tr key={batch.id} data-record-row="" className="cursor-pointer transition-colors duration-150 hover:bg-secondary" onClick={event=>{if(!(event.target as HTMLElement).closest('button'))open(batch.id);}}>
            <td><button type="button" className="cursor-pointer text-left font-medium hover:underline" onClick={()=>open(batch.id)}>Export {batch.version}</button><span className="block text-xs text-muted-foreground">{formatTime(batch.created_at)}</span></td>
            <td className="max-md:hidden">{batch.created_by_name}</td><td className="max-md:hidden">{reportCount(batch.reports?.length??0)}</td>
            <td className="text-right whitespace-nowrap tabular-nums">{total(batch)}</td><td className="max-md:hidden"><span className="flex justify-end gap-2">{files(batch)}</span></td></tr>)}</tbody></table></div>}</div>}
    <Dialog open={Boolean(chosen)} onOpenChange={next=>{if(!next)window.history.replaceState(null,'','/exports');}}><DialogContent drawer className="w-[min(calc(100vw-24px),520px)]">{shown&&<>
      <header className="flex-none px-6 pt-4 pb-4 pr-14"><DialogTitle>Export {shown.version}</DialogTitle><DialogDescription>{formatTime(shown.created_at)} by {shown.created_by_name}</DialogDescription></header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <p className="flex justify-between gap-4 px-6 pb-3 text-sm font-medium"><span>{reportCount(shown.reports?.length??0)}</span><span className="tabular-nums">{total(shown)}</span></p>
        <ul data-panel-list="">{shown.reports?.map(report=><li key={report.id}><span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><AppLink href={`/claims?id=${report.id}`} className="block font-medium hover:underline">{report.title}</AppLink><span className="block text-xs text-muted-foreground">{report.owner}</span></span></li>)}</ul></div>
      {toast}
      <footer className="flex flex-none justify-end gap-2 border-t border-(--edge) px-6 py-4">{files(shown,false)}</footer></>}</DialogContent></Dialog>
    {!chosen&&toast}</>;
}
