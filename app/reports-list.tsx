'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Inbox, ListFilter, Plus, ReceiptText, Search, SearchX, Upload } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { Input } from '../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Textarea } from '../components/ui/textarea';
import type { Listing } from './claims-api';
import { DateField } from './date-field';
import { openForm } from './form-dialog';
import type { Filters } from './preload';
import { EmptyState, Field, Notice, reportStates, Segments, stateLabel } from './parts';
import { FileField } from './file-field';
import { NewReportForm, ReportTable } from './report-parts';

export function ReportsList({company,people,listing,facts,updating,filters,change,page,setPage,busy,create,onImported}:{
  company:string;people:boolean;listing:Listing|null;facts:Listing|null;updating:boolean;filters:Filters;change:(next:Partial<Filters>)=>void;page:number;setPage:(page:number)=>void;
  busy:boolean;create:(title:string)=>Promise<string>;onImported:()=>Promise<void>;
}) {
  const [importing,setImporting]=useState(false),[text,setText]=useState(filters.q);
  const timer=useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  function search(value:string,wait=300) {
    setText(value);clearTimeout(timer.current);
    timer.current=setTimeout(()=>{if(value.trim()!==filters.q)change({q:value.trim()});},wait);
  }
  const extra=[filters.category,filters.from,filters.to].filter(Boolean).length;
  const filtered=Boolean(extra||filters.status||filters.q);
  function clear() {clearTimeout(timer.current);setText('');change({q:'',status:'',category:'',from:'',to:''});}
  const newReport=<Button type="button" onClick={()=>openForm('report')}><Plus aria-hidden="true"/>New report</Button>;
  let empty:ReactNode;
  if(filtered)empty=<EmptyState icon={SearchX} title="No matching reports" action={<Button type="button" variant="outline" onClick={clear}>Clear filters</Button>}>Try another word or fewer filters.</EmptyState>;
  else if(filters.mine)empty=<EmptyState icon={Inbox} title="Nothing is waiting for you" action={<Button type="button" variant="outline" onClick={()=>change({mine:false})}>Show all reports</Button>}>Reports that need your decision or your reason show up here.</EmptyState>;
  else empty=<EmptyState icon={ReceiptText} title="No reports yet" action={newReport}>Create a report, then add your expenses and receipts.</EmptyState>;
  return <>
    <h1 className="sr-only">Expense reports</h1>
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <Segments label="Reports to show" value={filters.mine?'mine':'all'} onChange={value=>change({mine:value==='mine'})}
        items={[{value:'mine',label:'Waiting for me',count:facts?.waitingForMeCount??0},{value:'all',label:'All reports'}]}/>
      <form method="post" role="search" className="relative min-w-0 flex-[1_1_14rem] max-sm:basis-full sm:max-w-xs" onSubmit={event=>{event.preventDefault();search(text,0);}}>
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"/>
        <Input type="search" aria-label="Search reports" className="pl-9" value={text} onChange={event=>search(event.target.value)} placeholder="Title, merchant or employee"/>
      </form>
      <Select value={filters.status||'all'} onValueChange={value=>change({status:value==='all'?'':value})}><SelectTrigger aria-label="Status" className="w-44 max-sm:w-auto max-sm:min-w-36 max-sm:flex-1"><SelectValue/></SelectTrigger>
        <SelectContent><SelectItem value="all">All statuses</SelectItem>{reportStates.map(state=><SelectItem key={state} value={state}>{stateLabel(state)}</SelectItem>)}</SelectContent></Select>
      <Popover><PopoverTrigger asChild><Button type="button" variant="outline" className="max-md:h-11"><ListFilter aria-hidden="true"/>Filters{extra>0&&<span data-count-badge="" className="ml-0!">{extra}</span>}</Button></PopoverTrigger>
        <PopoverContent align="end" aria-label="Filters"><div className="grid gap-4">
          <div className="claim-field"><label htmlFor="filter-category">Category</label><Select value={filters.category||'all'} onValueChange={value=>change({category:value==='all'?'':value})}><SelectTrigger id="filter-category"><SelectValue/></SelectTrigger>
            <SelectContent><SelectItem value="all">All categories</SelectItem>{facts?.categories.map(item=><SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent></Select></div>
          <DateField label="From date" value={filters.from} max={filters.to} onChange={from=>change({from})}/>
          <DateField label="To date" value={filters.to} min={filters.from} onChange={to=>change({to})}/>
          <Button type="button" variant="outline" disabled={!extra} onClick={()=>change({category:'',from:'',to:''})}>Clear filters</Button>
        </div></PopoverContent></Popover>
      <div className="ml-auto flex gap-2 max-sm:w-full max-sm:[&>button]:flex-1"><Button type="button" variant="outline" onClick={()=>setImporting(true)}><Upload aria-hidden="true"/>Import</Button>{newReport}</div>
    </div>
    <div data-table-frame="" className="overflow-clip"><ReportTable label="Expense reports" people={people} reports={listing?.reports} updating={updating} empty={empty}/></div>
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
      <p role="status">{listing?`${listing.count} matching report${listing.count===1?'':'s'}`:' '}</p>
      {listing&&listing.pages>1&&<div className="flex items-center gap-2"><Button type="button" variant="outline" disabled={page===0} onClick={()=>setPage(page-1)}>Previous</Button><span className="px-1 tabular-nums">Page {page+1} of {listing.pages}</span><Button type="button" variant="outline" disabled={page+1>=listing.pages} onClick={()=>setPage(page+1)}>Next</Button></div>}
    </div>
    <NewReportForm create={create}/>
    <ImportDialog company={company} open={importing} onOpenChange={setImporting} blocked={busy} onImported={onImported}/>
  </>;
}

type ImportPreviewRow={row:number;values:Record<string,string>;errors:string[];duplicates:string[]};
type ImportPreview={batchId:string;rows?:ImportPreviewRow[];valid?:number;errorCount?:number;applied?:boolean;replayed?:boolean};
function ImportDialog({company,open,onOpenChange,blocked,onImported}:{company:string;open:boolean;onOpenChange:(open:boolean)=>void;blocked:boolean;onImported:()=>Promise<void>}) {
  const [type,setType]=useState('expenses'),[csv,setCsv]=useState(''),[key,setKey]=useState(''),[preview,setPreview]=useState<ImportPreview|null>(null),[message,setMessage]=useState(''),[working,setWorking]=useState(false);
  const busy=blocked||working;
  function reset() {setPreview(null);setKey('');setMessage('');}
  async function send(action:'preview'|'apply') {
    const requestKey=key||crypto.randomUUID();
    setKey(requestKey);setWorking(true);setMessage('');
    try {
      const response=await fetch('/api/import',{method:'POST',headers:{'Content-Type':'application/json','x-claim-company':company,'Idempotency-Key':requestKey},body:JSON.stringify({action,type,csv})}),result=await response.json();
      if(!response.ok)throw new Error(result.error);
      setPreview(result);
      setMessage(action==='apply'?'Import applied safely.':'Preview ready. Review every row before applying.');
      if(action==='apply')await onImported();
    } catch(error){setMessage((error as Error).message);}finally{setWorking(false);}
  }
  const problems=preview?.rows?.filter(row=>row.errors.length||row.duplicates.length)??[];
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-w-[min(40rem,calc(100%-2rem))]">
    <DialogHeader><DialogTitle>CSV import</DialogTitle><DialogDescription>Check the preview for row errors and duplicates, then apply it. Applying the same file twice is safe.</DialogDescription></DialogHeader>
    <div className="grid min-w-0 gap-4">
      <div className="claim-form"><div className="claim-field"><label htmlFor="import-type">Import type</label><Select value={type} onValueChange={value=>{setType(value);reset();}}><SelectTrigger id="import-type"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="expenses">Expenses</SelectItem><SelectItem value="categories">Categories</SelectItem><SelectItem value="employees">Employees</SelectItem></SelectContent></Select></div>
        </div>
      <FileField label="CSV file" accept=".csv,text/csv" kinds="a CSV file" hint="Choose a file, or paste its contents below." disabled={busy} choose={async file=>{setCsv(file?await file.text():'');reset();}}/>
      <Field label="CSV contents"><Textarea value={csv} onChange={event=>{setCsv(event.target.value);reset();}} rows={5} placeholder="Paste CSV contents"/></Field>
      <Notice message={message}/>
      {preview&&<p className="text-sm">{preview.rows?.length??0} rows · {preview.errorCount??0} with errors</p>}
      {problems.length>0&&<ul className="max-h-48 divide-y overflow-y-auto rounded-lg border text-sm">{problems.map(row=><li key={row.row} className="px-3 py-2 [overflow-wrap:anywhere]"><strong className="font-medium">Row {row.row}</strong> {row.errors.join(' ')} {row.duplicates.join(' ')}</li>)}</ul>}
    </div>
    <DialogFooter><DialogClose asChild><Button type="button" variant="outline">Close</Button></DialogClose>
      <Button type="button" variant={preview?'outline':'default'} disabled={busy||!csv} onClick={()=>void send('preview')}>Preview import</Button>
      {preview&&<Button type="button" disabled={busy||(preview.errorCount??0)>0||preview.applied} onClick={()=>void send('apply')}>Apply preview</Button>}</DialogFooter>
  </DialogContent></Dialog>;
}
