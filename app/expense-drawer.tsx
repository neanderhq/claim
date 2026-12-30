'use client';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { CircleCheck, Download, FileText, Image as ImageIcon, RotateCw, Trash2, TriangleAlert } from 'lucide-react';
import { Badge, type Tone } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { decimalAmount } from '../lib/expense-money';
import { clearLineDraft, readLineDraft, saveThenClear, writeLineDraft } from '../lib/line-draft-storage';
import type { Detail, Line, Listing, Named, Receipt, Save } from './claims-api';
import { DateField } from './date-field';
import { FileField, fileSize, type Sending } from './file-field';
import { CheckField, chosen, Confirm, currencies, formatDay, grouped, money, none, SelectField, stateLabel, TextField } from './parts';
import { AppLink } from './link';
import { ReceiptView } from './receipt-view';
import type { Report } from './report-parts';
import { cn } from '../lib/utils';

const formId='expense-form';
const named=(items:Named[])=>items.map(item=>({value:item.id,label:item.name}));
type Upload=(file:File,locale:string,progress:(percent:number)=>void,signal:AbortSignal)=>Promise<string>;
const savedValues=(line:Line|undefined,report:Report):Record<string,unknown>=>({merchant:line?.merchant,expenseDate:line?.expense_date?.slice(0,10),amount:line?.original_amount??(line?.original_minor?decimalAmount(line.original_minor,line.original_currency):''),currency:line?.original_currency||report.currency,rate:line?.rate,rateDate:line?.rate_date?.slice(0,10),purpose:line?.purpose,categoryId:line?.category_id,costCenterId:line?.cost_center_id,notes:line?.notes,billable:line?.billable,rateConfirmed:'false'});
function read(element:HTMLFormElement) {
  const values:Record<string,unknown>={...Object.fromEntries(new FormData(element))};
  values.categoryId=chosen(values.categoryId);values.costCenterId=chosen(values.costCenterId);
  values.billable=(element.elements.namedItem('billable') as HTMLInputElement).checked;
  return values;
}
/** Whether the form holds something that is not saved. The same amount written another way is no change. */
function differs(element:HTMLFormElement,saved:Record<string,unknown>) {
  const plain=(value:unknown)=>{const text=String(value||'').trim();return /^\d+(\.\d*)?$/.test(text)?String(Number(text)):text;};
  return Object.entries(read(element)).some(([name,value])=>name!=='rateConfirmed'&&plain(value)!==plain(saved[name]));
}
function LineForm({line,report,admin,categories,centers,save,storageKey}:{line?:Line;report:Report;admin:boolean;categories:Named[];centers:Named[];save:(body:Record<string,unknown>)=>Promise<boolean>;storageKey:string}) {
  const savedCurrency=line?.original_currency,savedRate=line?.rate;
  // What was typed before, in this tab, comes back into the form.
  const [start]=useState(()=>{
    const saved=savedValues(line,report);
    try {
      const values=readLineDraft(sessionStorage,storageKey);
      if(values){
        if(savedCurrency&&values.currency!==savedCurrency&&savedCurrency===report.currency&&savedRate==='1'&&values.rate==='1'){values.rate='';values.rateDate='';values.rateConfirmed='false';}
        Object.assign(saved,values);
      }
    } catch {/* Storage may be unavailable; manual entry remains usable. */}
    return saved;
  });
  const first=(name:string)=>String(start[name]??'');
  // Only a foreign currency has a rate. The rate of another currency would give a wrong company amount, so each currency starts with its own.
  const [currency,setCurrency]=useState(first('currency')),foreign=currency!==report.currency,rateOf=(name:string)=>currency===start.currency?first(name):'';
  function change(event:FormEvent<HTMLFormElement>) {
    const target=event.target,confirmed=event.currentTarget.elements.namedItem('rateConfirmed') as HTMLInputElement|null,values=read(event.currentTarget);
    if(target instanceof HTMLSelectElement&&target.name==='currency'){
      if(confirmed)confirmed.value='false';
      const back=target.value===start.currency;
      Object.assign(values,{rate:back?first('rate'):'',rateDate:back?first('rateDate'):'',rateConfirmed:'false'});
      setCurrency(target.value);
    } else if(target instanceof HTMLInputElement&&target.name==='rate'){if(confirmed)confirmed.value='true';values.rateConfirmed='true';}
    try{writeLineDraft(sessionStorage,storageKey,values);}catch{/* The form remains usable without browser storage. */}
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values=read(event.currentTarget);
    const saveValues=(draft:Record<string,unknown>)=>save({...draft,action:'line',lineId:line?.id});
    try{writeLineDraft(sessionStorage,storageKey,values);await saveThenClear(saveValues,sessionStorage,storageKey);}
    catch{/* Storage may be unavailable; submit the current form values anyway. */await saveValues(values);}
  }
  return <form id={formId} method="post" onSubmit={submit} onChange={change} className="grid gap-4"><input type="hidden" name="rateConfirmed" defaultValue={first('rateConfirmed')}/>
    <div className="claim-form"><TextField name="merchant" label="Merchant" defaultValue={first('merchant')} maxLength={160}/><DateField name="expenseDate" label="Expense date" defaultValue={first('expenseDate')}/></div>
    <div className="claim-form"><TextField name="amount" label="Original amount" hint="For example 1250.50" inputMode="decimal" defaultValue={first('amount')} maxLength={40}/>
      <SelectField name="currency" label="Original currency" defaultValue={first('currency')} options={currencies}/></div>
    {foreign&&<div key={currency} className="claim-form"><TextField name="rate" label="Exchange rate" hint={`${report.currency} for one ${currency}, for example 0.92.`} inputMode="decimal" defaultValue={rateOf('rate')} maxLength={40}/><DateField name="rateDate" label="Rate date" defaultValue={rateOf('rateDate')}/></div>}
    <TextField name="purpose" label="Business purpose" defaultValue={first('purpose')} maxLength={2000}/>
    <div className="claim-form"><div className="grid gap-1.5"><SelectField name="categoryId" label="Category" defaultValue={first('categoryId')||none} options={[{value:none,label:'Choose category'},...named(categories)]}/>
        {!categories.length&&<p className="text-xs text-muted-foreground">{admin?<>Your company has no categories yet. <AppLink href="/settings?section=categories" className="underline">Add the first one</AppLink>.</>:'Your company has no categories yet. An administrator can add them. You can save this expense now and choose one later.'}</p>}</div>
      <SelectField name="costCenterId" label="Cost center" defaultValue={first('costCenterId')||none} options={[{value:none,label:'None'},...named(centers)]}/></div>
    <TextField name="notes" label="Notes" defaultValue={first('notes')} maxLength={4000}/>
    <CheckField name="billable" label="Billable" defaultChecked={start.billable===true}/>
  </form>;
}

// The server names the missing fields as it stores them.
const plainWords=(text:string)=>text.replace(/\b[a-z]+(?:_[a-z]+)+\b/g,name=>name.replace(/_id$/,'').replaceAll('_',' '));

function Section({title,children}:{title:string;children:ReactNode}) { return <section className="grid gap-3 border-t border-(--edge) px-6 py-5"><h3 className="text-sm font-semibold">{title}</h3>{children}</section>; }
// What happened when the text was read from the file.
const reading:Record<string,[string,Tone]>={ok:['Text read','success'],uncertain:['Check the values','warning'],failed:['Not readable','critical'],queued:['Not read yet','info'],running:['Reading','info']};

/** One receipt in one row. A button under the row shows it, so the buttons on the row stay buttons of their own. */
function ReceiptItem({receipt,company,wide,only,shown,view,canEdit,busy,open,use,remove}:{receipt:Receipt;company:string;wide:boolean;only:boolean;shown:boolean;view:()=>void;canEdit:boolean;busy:boolean;open:(retry?:boolean)=>void;use:(field:string)=>void;remove:()=>void}) {
  const {filename}=receipt,[label,tone]=reading[receipt.status]??[stateLabel(receipt.status),'info' as Tone],Icon=receipt.mime.startsWith('image/')?ImageIcon:FileText;
  // The only receipt is already beside the expense, so there is nothing to choose.
  const choice=!(wide&&only),again=canEdit&&['failed','uncertain'].includes(receipt.status)&&receipt.attempts<3,details=(shown||only)&&(receipt.last_error||receipt.result||again);
  return <li data-receipt="" className={cn('min-w-0 rounded-lg border text-sm transition-colors duration-150',choice&&(shown?cn('border-primary',wide&&'bg-(--nav-active) dark:bg-(--nav-active)/45'):'hover:bg-secondary/50'))}>
    <div className="relative flex items-center gap-3 py-3 pr-2 pl-3">
      {choice&&<button type="button" data-receipt-choice="" className="absolute inset-0 cursor-pointer rounded-lg" title={filename} aria-label={`${shown&&!wide?'Hide':'Show'} ${filename}`} {...(wide?{'aria-pressed':shown}:{'aria-expanded':shown})} onClick={view}/>}
      <span data-row-icon=""><Icon aria-hidden="true"/></span>
      <span className="min-w-0 flex-1" title={choice?undefined:filename}><span className="block truncate font-medium">{filename}</span>
        <span className="block truncate text-xs text-muted-foreground">{fileSize(receipt.size)}<span className="sm:hidden"> · <span>{label}</span></span></span></span>
      <span className="flex max-sm:hidden"><Badge tone={tone}>{label}</Badge></span>
      <span className="relative flex flex-none"><Button type="button" size="icon-sm" variant="ghost" title="Download" aria-label={`Download ${filename}`} disabled={busy} onClick={()=>open()}><Download aria-hidden="true"/></Button>
        {canEdit&&<Confirm trigger={<Button type="button" size="icon-sm" variant="ghost" title="Delete" aria-label={`Delete ${filename}`} disabled={busy}><Trash2 aria-hidden="true"/></Button>} title={`Delete “${filename}”?`} action="Delete receipt" onConfirm={remove}
          description={receipt.evidence?'It leaves this expense. The file itself is kept for the records, because it was in a report you sent or a value was taken from it. What you typed stays.':'The file is deleted for good. What you typed stays.'}/>}</span>
    </div>
    {details&&<div className="grid gap-3 px-3 pt-1 pb-3">
      {receipt.last_error&&<p className="text-muted-foreground">{receipt.last_error.replace('Retry local extraction','Read the text again')} You can always type the values yourself.</p>}
      {receipt.result&&<><dl className="grid gap-2">{['merchant','date','amount','currency'].map(field=>{const candidate=receipt.result?.[field];return <div key={field} className="flex min-h-8 items-center gap-3"><dt className="w-20 flex-none text-muted-foreground">{stateLabel(field)}</dt>
        <dd className="min-w-0 flex-1 [overflow-wrap:anywhere]" title={candidate?.source||undefined}>{candidate?.value||'Not recognized'}<span className="block text-xs text-muted-foreground">{candidate?.value?`${candidate.confidence}% sure`:'Not found'}</span></dd>
        {canEdit&&candidate?.value&&candidate.state!=='failed'&&<Button type="button" size="sm" variant="outline" disabled={busy} aria-label={`Use ${field}`} onClick={()=>use(field)}>Use<span className="max-sm:hidden"> {field}</span></Button>}</div>;})}</dl>
        {canEdit&&<p className="text-xs text-muted-foreground">A suggestion fills an empty field. Your existing entries stay unchanged.</p>}</>}
      {again&&<div><Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>open(true)}><RotateCw aria-hidden="true"/>Read the text again</Button></div>}</div>}
    {shown&&!wide&&<ReceiptView receipt={receipt} company={company} className="px-3 pb-3"/>}
  </li>;
}
/** The arrow keys go from one receipt to the next. */
function stepReceipt(event:KeyboardEvent<HTMLElement>,wide:boolean) {
  const step=event.key==='ArrowDown'?1:event.key==='ArrowUp'?-1:0,choices=[...event.currentTarget.querySelectorAll<HTMLElement>('[data-receipt-choice]')],at=choices.indexOf(event.target as HTMLElement);
  if(!step||at<0)return;
  event.preventDefault();
  const next=choices[at+step];
  if(next){next.focus();if(wide)next.click();}
}

/** A chosen receipt is saved at once. The way its dates are written helps to read it. */
function UploadForm({busy,upload}:{busy:boolean;upload:Upload}) {
  const [sending,setSending]=useState<Sending|null>(null),[locale,setLocale]=useState('en-GB'),stop=useRef<AbortController|null>(null);
  async function send(file:File) {
    const own=stop.current=new AbortController();
    setSending({file,percent:0});
    const error=await upload(file,locale,percent=>{if(!own.signal.aborted)setSending({file,percent});},own.signal);
    if(!own.signal.aborted)setSending(error?{file,percent:0,error}:null);
  }
  useEffect(()=>()=>stop.current?.abort(),[]);
  return <div className="grid gap-4">
    <SelectField className="max-w-xs" label="Date format on receipts" value={locale} onValueChange={setLocale} options={[{value:'en-GB',label:'Day / month / year'},{value:'en-US',label:'Month / day / year'},{value:'it-IT',label:'Italian'},{value:'de-DE',label:'German'}]}/>
    <FileField label="Add a receipt" hint="JPEG, PNG or PDF, up to 10 MB. It is saved as soon as you choose it." kinds="a JPEG, PNG or PDF" accept="image/jpeg,image/png,application/pdf" maxBytes={10000000} camera anywhere
      disabled={busy&&!sending} sending={sending} choose={file=>{if(file)void send(file);}} cancel={()=>{stop.current?.abort();setSending(null);}} retry={()=>{if(sending)void send(sending.file);}}/>
  </div>;
}

/** One expense over its report: its fields, what needs a review and its receipts. */
const roomy='(min-width: 980px)';
const onRoom=(change:()=>void)=>{const media=matchMedia(roomy);media.addEventListener('change',change);return()=>media.removeEventListener('change',change);};

export function ExpenseDrawer({company,admin,open,close,expense,detail,listing,save:store,busy,upload:send,receiptAction,storageKey,feedback}:{
  company:string;admin:boolean;open:boolean;close:()=>void;expense:string|null;detail:Detail;listing:Listing;save:Save;busy:boolean;
  upload:(file:File,locale:string,lineId:string,progress:(percent:number)=>void,signal:AbortSignal)=>Promise<string>;receiptAction:(receipt:Receipt,retry?:boolean)=>void;storageKey:string;feedback:ReactNode;
}) {
  const index=detail.lines.findIndex(item=>item.id===expense),line=index<0?undefined:detail.lines[index];
  const {report,canEdit}=detail,adding=expense==='new';
  const receipts=detail.receipts.filter(item=>item.line_id===line?.id),exceptions=detail.exceptions.filter(item=>item.lineId===line?.id);
  // A new expense stays open for its receipt, and says that it was added until its fields are changed.
  const [before,setBefore]=useState(expense),[added,setAdded]=useState<string|null>(null);
  if(before!==expense){setBefore(expense);setAdded(before==='new'?expense:null);}
  const [shown,setShown]=useState(open);
  if(shown!==open){setShown(open);if(open)setAdded(null);}
  // While something is on its way to the server the window stays. Unsaved text is given up only after asking.
  const body=useRef<HTMLDivElement>(null),[working,setWorking]=useState(0),[asking,setAsking]=useState(false),draftKey=storageKey+(line?.id??'new');
  async function during<T>(work:Promise<T>) {setWorking(count=>count+1);try{return await work;}finally{setWorking(count=>count-1);}}
  const save:Save=(values,onSaved)=>during(store(values,onSaved)),upload:typeof send=(...file)=>during(send(...file));
  function leave() {
    if(working)return;
    const form=document.getElementById(formId) as HTMLFormElement|null,reasons=[...body.current?.querySelectorAll<HTMLInputElement>('input[name=reason]')??[]];
    if((form&&differs(form,savedValues(line,report)))||reasons.some(input=>input.value.trim()))setAsking(true);
    else close();
  }
  function discard() {try{clearLineDraft(sessionStorage,draftKey);}catch{/* Without browser storage nothing was kept. */}close();}
  const fresh=Boolean(canEdit&&line&&added===line.id);
  const title=line?`Expense ${index+1} · ${line.merchant||'Incomplete merchant'}`:adding?'Add an expense':'Expense';
  // With room for it, the receipt is beside the expense. Otherwise it opens in its own place in the list.
  const wide=useSyncExternalStore(onRoom,()=>matchMedia(roomy).matches,()=>false),[viewed,setViewed]=useState<string|null>(null);
  // A new receipt is shown. When the shown one is gone, the next takes its place.
  const ids=receipts.map(item=>item.id),[known,setKnown]=useState({line:line?.id,ids});
  if(known.line!==line?.id||known.ids.join()!==ids.join()){
    setKnown({line:line?.id,ids});
    if(known.line!==line?.id)setViewed(null);
    else {
      const arrived=ids.findLast(id=>!known.ids.includes(id)),gone=known.ids.indexOf(viewed??known.ids[0]);
      if(arrived)setViewed(wide?arrived:viewed);
      else if(gone>=0&&!ids.includes(known.ids[gone]))setViewed(wide?ids[Math.min(gone,ids.length-1)]??null:null);
    }
  }
  const list=useRef<HTMLDivElement>(null);
  async function removeReceipt(receipt:Receipt) {
    // The button that was pressed is gone, so the keyboard goes on in the list.
    if(await save({action:'remove_receipt',receiptId:receipt.id}))requestAnimationFrame(()=>list.current?.querySelector<HTMLElement>('[data-receipt-choice],[data-receipt] button,[data-file-field] button')?.focus());
  }
  const beside=wide?receipts.find(item=>item.id===viewed)??receipts[0]:undefined;
  const name=(items:Named[],id?:string|null)=>items.find(item=>item.id===id)?.name??'—';
  return <Dialog open={open} onOpenChange={next=>{if(!next)leave();}}><DialogContent drawer>
    <header className="flex-none px-6 pt-4 pb-2 pr-14"><DialogTitle>{title}</DialogTitle>
      <DialogDescription>{!line?`Saved to ${report.title}. You can add a receipt next.`:line.company_minor===null?'Incomplete: add the amount or the exchange rate.':`${money(line.company_minor,line.company_currency)}${line.rate&&line.original_currency!==line.company_currency?` · rate ${line.rate} from ${formatDay(line.rate_date)}`:''}`}</DialogDescription></header>
    <div className={beside?'grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,520px)] border-t border-(--edge)':'flex min-h-0 flex-1 flex-col'}>
    {beside&&<ReceiptView key={beside.id} receipt={beside} company={company} className="border-r border-(--edge) p-4"/>}
    <div ref={body} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
      {fresh&&<p role="status" data-content-enter="" className="mx-6 mt-3 mb-1 flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm"><CircleCheck aria-hidden="true" data-widget-icon="complete" className="size-4 shrink-0"/>{receipts.length?'Expense and receipt added.':'Expense added. Add a receipt or close.'}</p>}
      {canEdit?<div className="px-6 pt-3 pb-5" onChange={()=>setAdded(null)}><LineForm key={(line?.id??'new')+report.version} line={line} report={report} admin={admin} categories={listing.categories} centers={listing.costCenters} save={save} storageKey={draftKey}/></div>
        :line&&<dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-4 gap-y-3 px-6 pt-3 pb-5 text-sm">{[
          ['Expense date',formatDay(line.expense_date)],['Original amount',line.original_amount?`${line.original_currency} ${grouped(line.original_amount)}`:'—'],['Business purpose',line.purpose||'—'],
          ['Category',name(listing.categories,line.category_id)],['Cost center',name(listing.costCenters,line.cost_center_id)],['Billable',line.billable?'Yes':'No'],['Notes',line.notes||'—'],
        ].map(([label,value])=><div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="[overflow-wrap:anywhere]">{value}</dd></div>)}</dl>}
      {exceptions.length>0&&<Section title="Review needed">{exceptions.map(item=><div key={item.type} className="grid gap-3 rounded-lg border p-4 text-sm">
        <p className="flex items-center gap-2 font-medium"><TriangleAlert aria-hidden="true" data-widget-icon="attention" className="size-4 shrink-0"/>{item.severity==='block'?'Needs review':'Possible duplicate'}</p>
        <p className="text-muted-foreground">{plainWords(item.message)}{item.here&&canEdit&&' Delete one of them.'}</p>
        {item.decision?<p>{item.decision.actor_name??'A reviewer'} gave this reason: {item.decision.reason}</p>:detail.canOverride&&item.overridable?<form method="post" className="flex flex-wrap items-end gap-3" onSubmit={event=>{event.preventDefault();void save({action:'override',lineId:item.lineId,type:item.type,evidence:item.evidence,reason:new FormData(event.currentTarget).get('reason')});}}>
          <TextField name="reason" label="Review reason" maxLength={2000} className="flex-[1_1_14rem]"/><Button type="submit" variant="outline" disabled={busy}>Record review reason</Button></form>
          :<p className="text-muted-foreground">{!item.overridable?'Fill in the missing fields and save.':item.here&&canEdit?'Or a reviewer can give a reason why both are needed.':!detail.isOwner?'A manager, finance or an administrator can record a reason.':`${item.type==='missing_receipt'?'Add the receipt below. If you have none, a':'A'} reviewer can give a reason${detail.reasonAsked?', and has been asked for it.':': use “Ask for a reason” on the report.'}`}</p>}</div>)}</Section>}
      {line&&(canEdit||receipts.length>0)&&<Section title="Receipts">
        <div ref={list} className="grid gap-4">{receipts.length>0&&<ul aria-label="Receipts" className="grid gap-2" onKeyDown={event=>stepReceipt(event,wide)}>{receipts.map(receipt=><ReceiptItem key={receipt.id} receipt={receipt} company={company} wide={wide} only={receipts.length===1} shown={wide?beside?.id===receipt.id:viewed===receipt.id} view={()=>setViewed(viewed===receipt.id&&!wide?null:receipt.id)} canEdit={canEdit} busy={busy} open={retry=>receiptAction(receipt,retry)} use={field=>void save({action:'apply_ocr',lineId:line.id,receiptId:receipt.id,fields:[field]})} remove={()=>void removeReceipt(receipt)}/>)}</ul>}
        {canEdit&&<UploadForm key={receipts.length} busy={busy} upload={(file,locale,progress,signal)=>upload(file,locale,line.id,progress,signal)}/>}</div></Section>}
    </div>
    </div>
    <Confirm open={asking} onOpenChange={setAsking} cancel="Keep editing" title="Discard what you typed?" description="It has not been saved." action="Discard" onConfirm={discard}/>
    {feedback}
    <footer className="flex flex-none flex-wrap items-center gap-2 border-t border-(--edge) px-6 py-4">
      {canEdit&&line&&<Confirm trigger={<Button type="button" variant="ghost" className="-ml-3 text-destructive" disabled={busy}>Remove expense</Button>} title="Remove this expense?" description="It leaves the report together with its receipts." action="Remove expense" onConfirm={()=>void save({action:'remove_line',lineId:line.id},close)}/>}
      <span className="flex-1"/>
      {fresh?<DialogClose asChild><Button type="button">Done</Button></DialogClose>:<><DialogClose asChild><Button type="button" variant="outline" className={canEdit&&line?'max-sm:hidden':undefined}>{canEdit?'Cancel':'Close'}</Button></DialogClose>
      {canEdit&&<Button type="submit" form={formId} disabled={busy}>{line?'Save expense':'Add expense'}</Button>}</>}
    </footer>
  </DialogContent></Dialog>;
}
