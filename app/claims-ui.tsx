'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Frame, useWorkspace, CompanyPicker, Notice } from './foundation-ui';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import { decimalAmount } from '../lib/expense-money';
import { readLineDraft, restoreDraft, saveThenClear, writeLineDraft, type DraftElements } from '../lib/line-draft-storage';
type Named={id:string;name:string};
type Report={id:string;owner_id:string;title:string;currency:string;version:number;revision:number;state:string;due_date:string|null;total_minor?:string};
type Line={id:string;merchant:string;expense_date:string|null;category_id:string|null;purpose:string;billable:boolean;cost_center_id:string|null;notes:string;original_amount:string|null;original_minor:string|null;original_currency:string;company_minor:string|null;company_currency:string;rate:string|null;rate_date:string|null;rounding:string;entered_by:string};
type Candidate={value:string|null;confidence:number;state:string;source:string};
type Receipt={id:string;line_id:string;filename:string;mime:string;sha256:string;size:number;status:string;attempts:number;last_error:string|null;result:Record<string,Candidate>|null};
type Exception={lineId:string;type:string;severity:string;message:string;evidence:string;overridable:boolean;decision?:{reason:string}};
type Comment={id:string;author:string;author_id:string;body:string|null;removed_at:string|null;created_at:string;canManage:boolean;edited:boolean};
type ImportPreviewRow={row:number;values:Record<string,string>;errors:string[];duplicates:string[]};
type ImportPreview={batchId:string;rows?:ImportPreviewRow[];valid?:number;errorCount?:number;applied?:boolean;replayed?:boolean};
type Approval={id:string;approver_id:string;stage:string;decision:string;active:boolean;reason?:string|null};
type FinanceExport={id:string;version:number;totalMinor?:string;currency?:string};
type Detail={financeExports?:FinanceExport[];report:Report;lines:Line[];receipts:Receipt[];comments:Comment[];olderCommentsBefore:string|null;approvals:Approval[];exceptions:Exception[];totalMinor:string;totalIncomplete:boolean;isOwner:boolean;canEdit:boolean;canOverride:boolean;canDecide:boolean;canStartReview:boolean;canExport:boolean;canCorrect:boolean;canArchive:boolean;canRestore:boolean};
type Listing={reports:Report[];categories:Named[];costCenters:Named[];company:{currency:string;name:string};count:number;pages:number;waitingForMeCount:number;statusTotals:{state:string;currency:string;count:number;total_minor:string;incomplete:boolean}[]};
const reportStateLabel:Record<string,string>={draft:'Draft',submitted:'Submitted',manager_review:'Manager review',finance_review:'Finance review',changes_requested:'Changes requested',approved:'Approved',exported:'Exported',archived:'Archived'};
function reportState(state:string){return reportStateLabel[state]??state.replaceAll('_',' ').replace(/\b\w/g,(letter)=>letter.toUpperCase());}
class ClaimApiError extends Error {
 constructor(public status:number,message:string,public access?:string){super(message);}
}
async function api(company:string,member:string,query='',body?:unknown){
 const signal=AbortSignal.timeout(body?15000:8000);
 const response=await fetch('/api/claims'+query,{
  method:body?'POST':'GET',
  headers:{'Content-Type':'application/json','x-claim-company':company,'x-claim-member':member},
  signal,
  ...(body?{body:JSON.stringify(body)}:{}),
 });
 if(!response.ok){
  const result=await response.json().catch(()=>null);
  throw new ClaimApiError(response.status,result?.error||'Neander Expense Management could not complete this request.',result?.access);
 }
 return response.json().catch(error=>{signal.throwIfAborted();throw error;});
}
function isConnectionError(error:unknown){
 return error instanceof Error && (error.name==='TypeError'||error.name==='TimeoutError'||error.name==='AbortError');
}
function requestFeedback(error:unknown){
 if(error instanceof ClaimApiError)return error.message;
 if(isConnectionError(error)){
  return 'Could not connect to Neander Expense Management. Check your connection and try again.';
 }
 return 'Neander Expense Management could not complete this request. Try again.';
}
function Field({name,label,value='',type='text',maxLength=2000}:{name:string;label:string;value?:string;type?:string;maxLength?:number}){return <label className="claim-field">{label}<Input name={name} type={type} defaultValue={value} maxLength={maxLength}/></label>;}
function LineForm({line,report,categories,centers,save,busy,storageKey}:{line?:Line;report:Report;categories:Named[];centers:Named[];save:(body:Record<string,unknown>)=>Promise<boolean>;busy:boolean;storageKey:string}){
 const form=useRef<HTMLFormElement>(null);
 useEffect(()=>{try{const values=readLineDraft(sessionStorage,storageKey);if(values&&form.current){if(line&&values.currency!==line.original_currency&&line.original_currency===report.currency&&line.rate==='1'&&values.rate==='1'){values.rate='';values.rateDate='';values.rateConfirmed='false';}restoreDraft(form.current.elements as unknown as DraftElements,values);}}catch{/* Storage may be unavailable; manual entry remains usable. */}},[storageKey,line?.original_currency,line?.rate,report.currency]);
 function persist(e:FormEvent<HTMLFormElement>){const values:Record<string,unknown>={...Object.fromEntries(new FormData(e.currentTarget))};values.billable=(e.currentTarget.elements.namedItem('billable') as HTMLInputElement).checked;try{writeLineDraft(sessionStorage,storageKey,values);}catch{/* The form remains usable without browser storage. */}}
 function change(e:FormEvent<HTMLFormElement>){const target=e.target,confirmed=e.currentTarget.elements.namedItem('rateConfirmed') as HTMLInputElement|null;if(target instanceof HTMLSelectElement&&target.name==='currency'&&line&&target.value!==line.original_currency){const rate=e.currentTarget.elements.namedItem('rate') as HTMLInputElement|null,rateDate=e.currentTarget.elements.namedItem('rateDate') as HTMLInputElement|null;if(rate)rate.value='';if(rateDate)rateDate.value='';if(confirmed)confirmed.value='false';}else if(target instanceof HTMLInputElement&&target.name==='rate'&&confirmed)confirmed.value='true';persist(e);}
 async function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();const values:Record<string,unknown>={...Object.fromEntries(new FormData(e.currentTarget))};values.billable=(e.currentTarget.elements.namedItem('billable') as HTMLInputElement).checked;const saveValues=(draft:Record<string,unknown>)=>save({...draft,action:'line',lineId:line?.id});try{writeLineDraft(sessionStorage,storageKey,values);await saveThenClear(saveValues,sessionStorage,storageKey);}catch{/* Storage may be unavailable; submit the current form values anyway. */await saveValues(values);}}
 return <form ref={form} onSubmit={submit} onChange={change} className="claim-form-grid"><input type="hidden" name="rateConfirmed" defaultValue="false"/><Field name="merchant" label="Merchant" value={line?.merchant} maxLength={160}/><Field name="expenseDate" label="Expense date" type="date" value={line?.expense_date?.slice(0,10)}/><label className="claim-field">Category<select name="categoryId" defaultValue={line?.category_id||''}><option value="">Choose category</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><Field name="purpose" label="Business purpose" value={line?.purpose}/><Field name="amount" label="Original amount (decimal, no separators)" value={line?.original_amount??(line?.original_minor?decimalAmount(line.original_minor,line.original_currency):'')} maxLength={40}/><label className="claim-field">Original currency<select name="currency" defaultValue={line?.original_currency||report.currency}>{Intl.supportedValuesOf('currency').map(c=><option key={c}>{c}</option>)}</select></label><Field name="rate" label={`Manual rate: 1 original unit = company units (${report.currency}); max 12 decimals`} value={line?.rate||''} maxLength={40}/><Field name="rateDate" label="Rate date (required for foreign currency)" type="date" value={line?.rate_date?.slice(0,10)}/><label className="claim-field">Cost center<select name="costCenterId" defaultValue={line?.cost_center_id||''}><option value="">None</option>{centers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label className="claim-field claim-check"><input name="billable" type="checkbox" defaultChecked={line?.billable}/>Billable</label><Field name="notes" label="Notes" value={line?.notes} maxLength={4000}/><button type="submit" className="claim-primary" disabled={busy}>{line?'Save expense':'Add expense'}</button></form>;
}
function ReportTextForm({storageKey,action,initialValue='',busy,save}:{
 storageKey:string;action:'title'|'comment';initialValue?:string;busy:boolean;
 save:(body:Record<string,unknown>,onSaved:()=>void)=>Promise<boolean>;
}){
 const form=useRef<HTMLFormElement>(null);
 const isTitle=action==='title',name=isTitle?'title':'body';
 useLayoutEffect(()=>{
  const input=form.current?.elements.namedItem(name) as HTMLInputElement|HTMLTextAreaElement|null;
  try {
   const draft=sessionStorage.getItem(storageKey);
   if(input && draft!==null)input.value=draft;
  } catch {/* Browser storage may be unavailable. */}
 },[name,storageKey]);
 function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const input=event.currentTarget.elements.namedItem(name) as HTMLInputElement|HTMLTextAreaElement;
  const value=input.value;
  void save({action,[name]:value},()=>{
   try { sessionStorage.removeItem(storageKey); } catch {/* The server has saved the text. */}
   input.value=isTitle?value.trim():'';
  });
 }
 return <form ref={form} className={isTitle?'claim-form-grid':'claim-stack'} onSubmit={submit}
  onChange={event=>{
   const value=new FormData(event.currentTarget).get(name);
   try { if(typeof value==='string')sessionStorage.setItem(storageKey,value); } catch {/* Manual entry remains available. */}
  }}>
  {isTitle?<label className="claim-field">Report title<Input name={name} defaultValue={initialValue} maxLength={160} readOnly={busy}/></label>
   :<label className="claim-field">Add a comment<textarea name={name} maxLength={4000} required rows={3} readOnly={busy}/></label>}
  <button disabled={busy}>{isTitle?'Rename report':'Post comment'}</button>
 </form>;
}
function RequestChanges({ disabled, submit }: { disabled: boolean; submit: (reason: string) => Promise<boolean> }) {
  const [open,setOpen]=useState(false);
  const [reason,setReason]=useState('');
  const [failed,setFailed]=useState(false);
  async function send(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!reason.trim()){setFailed(true);return;}
    if(await submit(reason.trim())){setReason('');setOpen(false);}
    else setFailed(true);
  }
  return <Dialog open={open} onOpenChange={value=>{setOpen(value);setFailed(false);if(!value)setReason('');}}>
    <DialogTrigger asChild><Button type="button" variant="outline" disabled={disabled}>Request changes</Button></DialogTrigger>
    <DialogContent className="claim-review-dialog">
      <form onSubmit={send} className="claim-stack">
        <DialogHeader><DialogTitle>Request changes</DialogTitle><DialogDescription>The submitter will see this reason with the review decision.</DialogDescription></DialogHeader>
        <label className="claim-field">Reason<Textarea name="reason" required maxLength={1200} value={reason} onChange={e=>{setReason(e.target.value);setFailed(false);}}/></label>
        {failed&&<p role="alert">Check the reason and current report status before retrying. Your message is still here.</p>}
        <DialogFooter><DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose><Button type="submit" disabled={disabled||!reason.trim()}>Send request</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
export function ClaimsScreen(){
 const state=useWorkspace(),router=useRouter(),searchParams=useSearchParams(),reportId=searchParams.get('id'),[listResult,setListing]=useState<{memberId:string;data:Listing}|null>(null),[localSelected,setLocalSelected]=useState(''),selected=reportId||localSelected,[detail,setDetail]=useState<{context:object;commentsBefore:string|null;data:Detail}|null>(null),[actionFeedback,setActionFeedback]=useState<{key:string;text:string}>(),[busy,setBusy]=useState(false),[page,setPage]=useState(0),[statusFilter,setStatusFilter]=useState(''),[categoryFilter,setCategoryFilter]=useState(''),[search,setSearch]=useState(''),[searchInput,setSearchInput]=useState(''),[importType,setImportType]=useState('expenses'),[importCsv,setImportCsv]=useState(''),[importKey,setImportKey]=useState(''),[importPreview,setImportPreview]=useState<ImportPreview|null>(null),[queueMine,setQueueMine]=useState<boolean|null>(null),[dateFrom,setDateFrom]=useState(''),[dateTo,setDateTo]=useState('');
 const sequence=useRef(0),[createdExports,setCreatedExports]=useState<{companyId:string;batches:FinanceExport[]}>();
 const { selected:company, companies, load:loadWorkspace }=state;
 const workspaceEmail=state.user?.email;
 const membership=companies.find(c=>c.company_id===company);
 const memberId=membership?.id,role=membership?.role;
 const reportKey=`${company}:${memberId??''}:${selected}`;
 const reportContext=useMemo(()=>({key:reportKey}),[reportKey]);
 const [commentPage,setCommentPage]=useState<{context:typeof reportContext;before:string|null}>();
 const commentsBefore=commentPage?.context===reportContext?commentPage.before:null;
 const activeContext=useRef<typeof reportContext|null>(null),saving=useRef(false),reading=useRef(0);
 const listing=listResult?.memberId===memberId?listResult?.data:null;
 const [readFeedback,setReadFeedback]=useState<{context:typeof reportContext;text:string}>();
 const deniedContext=useRef<typeof reportContext|null>(null);
 const setMessage=(text:string)=>setActionFeedback({key:reportContext.key,text});
 const signIn=useCallback((id:string)=>{
  const next=`/claims?${new URLSearchParams({id})}`;
  router.replace(`/sign-in?${new URLSearchParams({next})}`);
 },[router]);
 useEffect(()=>{if(state.loaded&&!state.user&&reportId)signIn(reportId);},[state.loaded,state.user,reportId,signIn]);

 useLayoutEffect(()=>{
  activeContext.current=reportContext;
  return()=>{activeContext.current=null;sequence.current++;};
 },[reportContext]);

 const denyAccess=useCallback((error:unknown)=>{
  if(!(error instanceof ClaimApiError))return false;
  const {status,access}=error;
  if(status!==401 && !(status===403&&(access==='account'||access==='company')) &&
    !(status===404&&access==='report'))return false;
  sequence.current++;
  setDetail(null);
  if(deniedContext.current!==reportContext || status!==404)setListing(null);
  deniedContext.current=reportContext;
  setActionFeedback(feedback=>feedback?.key===reportContext.key?undefined:feedback);
  setReadFeedback({context:reportContext,text:status===404
   ? 'Report not found or you do not have access to it.'
   : error.message});
  if(status===401||status===403)setCreatedExports(undefined);
  if(status===401 && selected)signIn(selected);
  else if(status===401||status===403){
   void loadWorkspace(workspace=>{
    if(activeContext.current!==reportContext)return false;
    // Keep polling the selected company if the same account lost its membership.
    return access!=='company'||!workspace||workspace.user.email!==workspaceEmail||
     workspace.companies.some(membership=>membership.company_id===company);
   });
  }
  return true;
 },[reportContext,company,workspaceEmail,loadWorkspace,selected,signIn]);

 const refresh=useCallback(async()=>{
  if(!company||!memberId||activeContext.current!==reportContext)return;
  const seq=++sequence.current;
  reading.current=seq;
  const query=new URLSearchParams({page:String(page),size:'25'});
  if(statusFilter)query.set('status',statusFilter);
  if(categoryFilter)query.set('category',categoryFilter);
  if(search)query.set('q',search);
  if(dateFrom)query.set('from',dateFrom);
  if(dateTo)query.set('to',dateTo);
  if(queueMine??(['manager','finance'].includes(String(role))))query.set('queue','mine');
  let activeRead=seq, detailFailed=false;
  try{
   if(selected){
    try {
     const detailQuery=new URLSearchParams({id:selected});
     if(commentsBefore!==null)detailQuery.set('commentsBefore',commentsBefore);
     const view:Detail=await api(company,memberId,'?'+detailQuery);
     if(seq!==sequence.current)return;
     setDetail({context:reportContext,commentsBefore,data:view});
     if(deniedContext.current===reportContext){
      deniedContext.current=null;
      setReadFeedback(undefined);
     }
    } catch(error) {
     if(seq!==sequence.current)return;
     detailFailed=true;
     if(denyAccess(error)){
      if(!(error instanceof ClaimApiError)||error.access!=='report')return;
      // Read the list after the denial so an older snapshot cannot restore cached rows or totals.
      activeRead=sequence.current;
      reading.current=activeRead;
     }else if(deniedContext.current!==reportContext){
      setReadFeedback({context:reportContext,text:requestFeedback(error)});
     }else if(isConnectionError(error)){
      setReadFeedback({context:reportContext,text:'Could not verify report access. Check your connection and try again.'});
      return;
     }
    }
   }
   const list=await api(company,memberId,`?${query}`);
   if(activeRead!==sequence.current)return;
   setListing({memberId,data:list});
   if(!detailFailed){
    deniedContext.current=null;
    setReadFeedback(undefined);
   }
  }catch(error){
   if(activeRead!==sequence.current)return;
   if(!denyAccess(error)&&deniedContext.current!==reportContext){
    setReadFeedback({context:reportContext,text:requestFeedback(error)});
   }
  }finally{
   if(reading.current===activeRead)reading.current=0;
  }
 },[company,memberId,role,selected,page,statusFilter,categoryFilter,search,dateFrom,dateTo,queueMine,reportContext,denyAccess,commentsBefore]);
 useEffect(()=>{
  void Promise.resolve().then(refresh);
  const timer=setInterval(()=>{if(!saving.current&&reading.current!==sequence.current)void refresh();},5000);
  return()=>{clearInterval(timer);sequence.current++;};
 },[refresh]);

 const current=detail?.context===reportContext && listing ? detail.data : null;
 const reportDraftScope=current ? `claim-report-text:${company}:${memberId}:${current.report.id}` : '';

 async function save(body:Record<string,unknown>,onSaved?:()=>void):Promise<boolean>{
  if(!company||!memberId||saving.current)return false;
  saving.current=true;
  sequence.current++;
  setBusy(true);
  setMessage('');
  try{
   const result=await api(company,memberId,'',{reportId:current?.report.id,version:current?.report.version,...body});
   onSaved?.();
   if(activeContext.current!==reportContext)return true;
   if(body.action==='create'){
    setActionFeedback({key:`${company}:${memberId}:${result.id}`,text:'Saved.'});
    setLocalSelected(result.id);
    router.replace(`/claims?id=${encodeURIComponent(result.id)}`);
   }else{
    setMessage('Saved.');
    if(body.action==='comment'&&commentsBefore!==null)setCommentPage({context:reportContext,before:null});
    else await refresh();
   }
   return true;
  }catch(error){
   if(activeContext.current!==reportContext)return false;
   if(!denyAccess(error)){
    if(body.action==='comment'&&commentsBefore!==null&&isConnectionError(error)){
     setCommentPage({context:reportContext,before:null});
    }
    setMessage(isConnectionError(error)
     ? 'Neander Expense Management could not confirm this save. It may already have been saved. Check the report before retrying.'
     : requestFeedback(error));
   }
   return false;
  }finally{saving.current=false;setBusy(false);}
 }
 async function upload(event:FormEvent<HTMLFormElement>,lineId:string){event.preventDefault();if(!current)return;const form=new FormData(event.currentTarget),file=form.get('file') as File;if(!file?.size){setMessage('Choose a receipt first.');return;}if(file.size>10000000){setMessage('Receipt exceeds 10 MB.');return;}setBusy(true);try{const response=await fetch(`/api/claims/${current.report.id}/receipts?lineId=${lineId}`,{method:'POST',headers:{'x-claim-company':state.selected,'x-claim-version':String(current.report.version),'x-claim-filename':encodeURIComponent(file.name),'x-claim-locale':String(form.get('locale')),'Content-Type':file.type},body:file});const result=await response.json();if(!response.ok)throw new Error(result.error);setMessage('Original receipt saved. Local extraction is queued; you can enter or correct fields now.');await refresh();}catch(e){setMessage((e as Error).message);}finally{setBusy(false);}}
 async function downloadBatch(batch:{id:string;version:number},format:'csv'|'pdf'){const file=await fetch(`/api/export?id=${batch.id}&format=${format}`,{headers:{'x-claim-company':state.selected}});if(!file.ok){setMessage('Finance batch saved, but a download failed.');return;}const url=URL.createObjectURL(await file.blob()),a=document.createElement('a');a.href=url;a.download=`claim-batch-${batch.version}.${format}`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 async function createFinanceBatch(){if(!state.selected)return;setBusy(true);try{const batches:{id:string;version:number;totalMinor:string;currency:string}[]=[];while(true){const response=await fetch('/api/export',{method:'POST',headers:{'Content-Type':'application/json','x-claim-company':state.selected},body:'{}'}),result=await response.json();if(!response.ok){if(batches.length&&response.status===409)break;throw new Error(result.error);}batches.push(result);}setCreatedExports({companyId:state.selected,batches});setMessage(`${batches.length} finance batch${batches.length===1?'':'es'} saved; export does not mean paid.`);}catch(e){setMessage((e as Error).message);}finally{setBusy(false);}}
 async function applyOcr(lineId:string,receiptId:string,field:string){await save({action:'apply_ocr',lineId,receiptId,fields:[field]});}
 async function reassignApproval(approvalId:string){const approverId=window.prompt('Enter the active reviewer membership ID:');if(approverId?.trim())await save({action:'reassign',approvalId,approverId:approverId.trim()});}
 async function receiptAction(receipt:Receipt,retry=false){setBusy(true);try{const response=await fetch(`/api/receipts/${receipt.id}${retry?'/ocr?run=now':''}`,{method:retry?'POST':'GET',headers:{'x-claim-company':state.selected,...(retry?{'Content-Type':'application/json'}:{})},...(retry?{body:'{}'}:{})});if(!response.ok)throw new Error((await response.json()).error);if(retry){setMessage('Extraction status updated.');await refresh();}else{const url=URL.createObjectURL(await response.blob());const a=document.createElement('a');a.href=url;a.download=receipt.filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}}catch(e){setMessage((e as Error).message);}finally{setBusy(false);}}
 async function importRequest(action:'preview'|'apply'){if(!state.selected)return;const key=importKey||crypto.randomUUID();setImportKey(key);setBusy(true);try{const response=await fetch('/api/import',{method:'POST',headers:{'Content-Type':'application/json','x-claim-company':state.selected,'Idempotency-Key':key},body:JSON.stringify({action,type:importType,csv:importCsv})}),result=await response.json();if(!response.ok)throw new Error(result.error);setImportPreview(result);setMessage(action==='apply'?'Import applied safely.':'Preview ready. Review every row before applying.');if(action==='apply')await refresh();}catch(e){setMessage((e as Error).message);}finally{setBusy(false);}}
 const submitDisabled=busy||Boolean(current?.totalIncomplete)||Boolean(current?.exceptions.some(x=>x.severity==='block'&&!x.decision));
 const submitReason=busy?'Please wait for the current save to finish.':current?.totalIncomplete?'Complete the missing amount or exchange rate before submitting.':current?.exceptions.some(x=>x.severity==='block'&&!x.decision)?'An authorized reviewer must record a reason for each blocking exception before submitting.':'';
 const recentExports=current?.canExport&&createdExports?.companyId===state.selected?createdExports?.batches??[]:[];
 const batchById=new Map((current?.financeExports??[]).map(batch=>[batch.id,batch]));
 for(const batch of recentExports)batchById.set(batch.id,batch);
 const exportBatches=[...batchById.values()].sort((left,right)=>right.version-left.version);
 return <Frame><p className="claim-eyebrow">Expense reports</p><h1>Your expenses, with the evidence</h1><p className="claim-muted">Save drafts, attach original receipts and check local extraction. Amounts use exact half-even rounding; rates and converted values are stored with each line.</p><Notice id="claim-report-read-feedback" message={(readFeedback?.context===reportContext?readFeedback.text:'')||state.message}/><Notice id="claim-report-action-feedback" message={actionFeedback?.key===reportKey?actionFeedback.text:''}/>{!state.loaded?<p>Loading your workspace…</p>:!state.user?<p><Link href="/sign-in">Sign in</Link> to open reports.</p>:!state.selected?<p><Link href="/setup">Set up a company</Link> first.</p>:<><CompanyPicker {...state} choose={value=>{sequence.current++;state.choose(value);setLocalSelected('');if(reportId)router.replace('/claims');setDetail(null);setListing(null);setPage(0);setStatusFilter('');setCategoryFilter('');setQueueMine(null);setDateFrom('');setDateTo('');setSearch('');setSearchInput('');}}/>{state.companies.find(c=>c.company_id===state.selected)?.role==='admin'&&<Link href="/recovery">Company backup and restore →</Link>}<details className="claim-card claim-collapsible"><summary>CSV import</summary><p>Preview row errors and duplicate warnings first. Applying the same file with the same key is safe to retry.</p><label className="claim-field">Import type<select value={importType} onChange={e=>{setImportType(e.target.value);setImportPreview(null);setImportKey('');}}><option value="expenses">Expenses</option><option value="categories">Categories</option><option value="employees">Employees</option></select></label><label className="claim-field">CSV file<input type="file" accept=".csv,text/csv" onChange={async e=>{const file=e.target.files?.[0];if(file){setImportCsv(await file.text());setImportPreview(null);setImportKey('');}}}/></label><textarea aria-label="CSV contents" value={importCsv} onChange={e=>{setImportCsv(e.target.value);setImportPreview(null);setImportKey('');}} rows={5} placeholder="Paste CSV contents"/><div className="claim-links"><button type="button" disabled={busy||!importCsv} onClick={()=>void importRequest('preview')}>Preview import</button><button type="button" disabled={busy||!importPreview||(importPreview.errorCount??0)>0||importPreview.applied} onClick={()=>void importRequest('apply')}>Apply preview</button></div>{importPreview?.rows?.map(row=><p key={row.row}>Row {row.row}: {row.errors.join(' ')} {row.duplicates.join(' ')}</p>)}</details><details className="claim-card claim-collapsible" open={!selected}><summary>Reports and filters</summary><div className="claim-form-grid"><label className="claim-field">Search reports<input value={searchInput} onChange={e=>setSearchInput(e.target.value)} placeholder="Title, merchant or employee"/></label><button type="button" onClick={()=>{setSearch(searchInput.trim());setPage(0);}}>Search</button><label className="claim-field">Status<select value={statusFilter} onChange={e=>{setStatusFilter(e.target.value);setPage(0);}}><option value="">All statuses</option>{['draft','submitted','manager_review','finance_review','changes_requested','approved','exported','archived'].map(x=><option key={x} value={x}>{reportState(x)}</option>)}</select></label><label className="claim-field">Category<select value={categoryFilter} onChange={e=>{setCategoryFilter(e.target.value);setPage(0);}}><option value="">All categories</option>{listing?.categories.map(category=><option key={category.id} value={category.id}>{category.name}</option>)}</select></label><label className="claim-field">From date<input type="date" value={dateFrom} onChange={e=>{setDateFrom(e.target.value);setPage(0);}}/></label><label className="claim-field">To date<input type="date" value={dateTo} onChange={e=>{setDateTo(e.target.value);setPage(0);}}/></label><label className="claim-field claim-check"><input type="checkbox" checked={queueMine??(['manager','finance'].includes(String(state.companies.find(c=>c.company_id===state.selected)?.role)))} onChange={e=>{setQueueMine(e.target.checked);setPage(0);}}/>Waiting for me ({listing?.waitingForMeCount??0})</label></div><p>Permitted status totals: {listing?.statusTotals.map(t=>`${t.state.replaceAll('_',' ')} ${t.count} · ${decimalAmount(t.total_minor,t.currency)} ${t.currency}${t.incomplete?' · incomplete':''}`).join(' · ')}</p><p>{listing?.count??0} matching reports</p><form onSubmit={e=>{e.preventDefault();void save({action:'create',title:new FormData(e.currentTarget).get('title')});}} className="claim-form-grid"><Field name="title" label="New report title" maxLength={160}/><button className="claim-primary" disabled={busy}>Create draft</button></form><ul className="claim-report-list">{listing?.reports.map(r=><li key={r.id}><button type="button" onClick={()=>{setDetail(null);setLocalSelected(r.id);router.replace(`/claims?id=${encodeURIComponent(r.id)}`);}} aria-pressed={selected===r.id}>{r.title}</button><span>{reportState(r.state)} · {decimalAmount(r.total_minor||'0',r.currency)} {r.currency}</span></li>)}</ul>{listing?.reports.length===0&&<p>No reports on this page.</p>}<div className="claim-links"><button type="button" disabled={page===0} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page+1}</span><button type="button" disabled={!listing||page+1>=listing.pages} onClick={()=>setPage(p=>p+1)}>Next</button></div></details>{current&&listing&&<section className="claim-stack"><header><h2>{current.report.title}</h2><p>{reportState(current.report.state)} · Version {current.report.version} · Total {decimalAmount(current.totalMinor,current.report.currency)} {current.report.currency}{current.totalIncomplete?' (incomplete: one or more lines needs an amount or rate)':''}</p>{current.canStartReview&&<button type="button" disabled={busy} onClick={()=>void save({action:'start_review',revision:current.report.revision})}>Start manager review</button>}<p className="claim-muted">Submitted versions freeze the lines, receipt references, rates and policy used for review. Export batches are retained for re-download and do not mark a report as paid.</p>{current.report.state==='changes_requested'&&current.isOwner&&<button type="button" disabled={busy} onClick={()=>void save({action:'revise'})}>Open requested changes</button>}{current.canDecide&&<div className="claim-links"><Button type="button" disabled={busy} onClick={()=>void save({action:'decide',revision:current.report.revision,stage:current.report.state==='manager_review'?'manager':'finance',decision:'approved'})}>Approve</Button><RequestChanges disabled={busy} submit={reason=>save({action:'decide',revision:current.report.revision,stage:current.report.state==='manager_review'?'manager':'finance',decision:'changes_requested',reason})}/></div>}{!current.canEdit&&current.isOwner&&['submitted','manager_review','finance_review','changes_requested'].includes(current.report.state)&&<button type="button" disabled={busy} onClick={()=>void save({action:'withdraw'})}>Withdraw for a new revision</button>}{current.canCorrect&&<button type="button" disabled={busy} onClick={()=>void save({action:'correct'})}>Start authorized correction</button>}{current.canArchive&&<button type="button" disabled={busy} onClick={()=>void save({action:'archive'})}>Archive exported report</button>}{current.canRestore&&<button type="button" disabled={busy} onClick={()=>void save({action:'restore'})}>Restore archived report</button>}{current.canExport&&<button type="button" disabled={busy||current.report.state!=='approved'} onClick={()=>void createFinanceBatch()}>Create finance export batch</button>}{exportBatches.length>0&&<section className="claim-export-batches" aria-label="Created finance export batches"><h3>Finance export batches</h3>{exportBatches.map(batch=><div key={batch.id}><p>Batch {batch.version}{batch.totalMinor&&batch.currency?' · '+decimalAmount(batch.totalMinor,batch.currency)+' '+batch.currency:''}</p><div className="claim-links"><button type="button" onClick={()=>void downloadBatch(batch,'csv')}>Download CSV</button><button type="button" onClick={()=>void downloadBatch(batch,'pdf')}>Download PDF</button></div></div>)}</section>}{['admin','finance'].includes(String(state.companies.find(c=>c.company_id===state.selected)?.role))&&current.approvals.filter(a=>a.decision==='pending'&&!a.active).map(a=><button type="button" key={a.id} disabled={busy} onClick={()=>void reassignApproval(a.id)}>Reassign inactive {a.stage} reviewer</button>)}</header>{current.approvals.some(approval=>approval.decision!=='pending')&&<section className="claim-card"><h3>Review history</h3><ul className="claim-records">{current.approvals.filter(approval=>approval.decision!=='pending').map(approval=><li key={approval.id}><span>{reportState(approval.stage)} · {reportState(approval.decision)}{approval.reason&&<small>{approval.reason}</small>}</span></li>)}</ul></section>}{['admin','finance'].includes(String(state.companies.find(c=>c.company_id===state.selected)?.role))&&<form className="claim-form-grid" onSubmit={e=>{e.preventDefault();void save({action:'dueDate',dueDate:new FormData(e.currentTarget).get('dueDate')||null});}}><Field name="dueDate" label="Review due date" type="date" value={current.report.due_date?.slice(0,10)||''}/><button disabled={busy}>Save due date</button></form>}<section className="claim-card" aria-label="Comments"><h3>Comments</h3>
          <div className="claim-links">
            {commentsBefore!==null&&<button type="button" disabled={busy}
              onClick={()=>setCommentPage({context:reportContext,before:null})}>Latest comments</button>}
            {current.olderCommentsBefore&&<button type="button" disabled={busy||detail?.commentsBefore!==commentsBefore}
              onClick={()=>setCommentPage({context:reportContext,before:current.olderCommentsBefore})}>Older comments</button>}
          </div>
          {current.comments.map(comment=><div key={comment.id}><p><strong>{comment.author}</strong> · {new Date(comment.created_at).toLocaleString()}{comment.removed_at?' · removed':comment.edited?' · edited':''}<br/>{comment.removed_at?'This comment was removed.':comment.body}</p>{!comment.removed_at&&comment.canManage&&<div className="claim-links"><button type="button" disabled={busy} onClick={()=>{const body=window.prompt('Edit comment',comment.body??'');if(body!==null&&body.trim())void save({action:'edit_comment',commentId:comment.id,body});}}>Edit comment</button><button type="button" disabled={busy} onClick={()=>{if(window.confirm('Remove this comment?'))void save({action:'remove_comment',commentId:comment.id});}}>Remove comment</button></div>}</div>)}<ReportTextForm key={reportDraftScope+':comment'} storageKey={reportDraftScope+':comment'} action="comment" busy={busy} save={save}/></section>{current.canEdit&&<ReportTextForm key={reportDraftScope+':title:'+current.report.version} storageKey={reportDraftScope+':title'} action="title" initialValue={current.report.title} busy={busy} save={save}/>}{current.lines.map((line,index)=><article className="claim-card" key={line.id}><h3>Expense {index+1} · {line.merchant||'Incomplete merchant'}</h3>{current.canEdit&&<button type="button" disabled={busy} onClick={()=>void save({action:'remove_line',lineId:line.id})}>Remove expense</button>}{current.canEdit?<LineForm key={line.id+current.report.version} line={line} report={current.report} categories={listing.categories} centers={listing.costCenters} save={save} busy={busy} storageKey={`claim-line:${state.selected}:${current.report.id}:${line.id}`}/>:<p>{line.expense_date?.slice(0,10)} · {line.purpose} · {line.original_amount} {line.original_currency} · {line.billable?'Billable':'Not billable'} · {line.notes}</p>}<p>Stored conversion: {line.company_minor===null?'Incomplete':decimalAmount(line.company_minor,line.company_currency)+' '+line.company_currency} · Rate {line.rate||'missing'} · {line.rate_date?.slice(0,10)||'same currency'} · {line.rounding}</p>{current.exceptions.filter(x=>x.lineId===line.id).map(x=><div className="claim-exception" key={x.type}><strong>{x.severity==='block'?'Needs review':'Possible duplicate'}</strong><p>{x.message}</p>{x.decision?<p>Reviewed with reason: {x.decision.reason}</p>:current.canOverride&&x.overridable?<form onSubmit={e=>{e.preventDefault();void save({action:'override',lineId:line.id,type:x.type,evidence:x.evidence,reason:new FormData(e.currentTarget).get('reason')});}} className="claim-stack"><Field name="reason" label="Review reason"/><button disabled={busy}>Record review reason</button></form>:<p>{x.overridable?'An authorized manager or finance reviewer can record a reason.':'Complete the missing fields.'}</p>}</div>)}<h4>Receipts</h4>{current.canEdit&&<form onSubmit={e=>void upload(e,line.id)} className="claim-stack"><label className="claim-field">Take a photo<input name="file" type="file" accept="image/jpeg,image/png" capture="environment" required/></label><label className="claim-field">Date format<select name="locale" defaultValue="en-GB"><option value="en-GB">Day / month / year</option><option value="en-US">Month / day / year</option><option value="it-IT">Italian</option><option value="de-DE">German</option></select></label><button disabled={busy}>Take and upload photo</button></form>}{current.receipts.filter(r=>r.line_id===line.id).map(r=><section className="claim-receipt" key={r.id}><p><strong>{r.filename}</strong> · {r.size} bytes · OCR {r.status} (attempt {r.attempts}/3)</p><p className="claim-hash">SHA256 {r.sha256}</p><button type="button" disabled={busy} onClick={()=>void receiptAction(r)}>Download original</button>{r.last_error&&<p>{r.last_error} Manual entry is always available.</p>}{r.result&&<dl>{['merchant','date','amount','currency'].map(field=>{const candidate=r.result?.[field];return <div key={field}><dt>{field}</dt><dd>{candidate?.value||'Not recognized'} · {candidate?.confidence||0}% · {candidate?.state||'failed'}{candidate?.source&&<small> — {candidate.source}</small>}{current.canEdit&&candidate?.value&&candidate.state!=='failed'&&<button type="button" disabled={busy} onClick={()=>void applyOcr(line.id,r.id,field)}>Use {field}</button>}</dd></div>;})}</dl>}<p>Use a suggestion to fill an empty field. Your existing entries stay unchanged.</p>{current.canEdit&&['failed','uncertain'].includes(r.status)&&r.attempts<3&&<button type="button" disabled={busy} onClick={()=>void receiptAction(r,true)}>Retry local extraction</button>}</section>)}{current.canEdit&&<form onSubmit={e=>void upload(e,line.id)} className="claim-stack"><label className="claim-field">Choose a receipt (JPEG, PNG or PDF; max 10 MB)<input name="file" type="file" accept="image/jpeg,image/png,application/pdf" required/></label><label className="claim-field">Date format<select name="locale" defaultValue="en-GB"><option value="en-GB">Day / month / year</option><option value="en-US">Month / day / year</option><option value="it-IT">Italian</option><option value="de-DE">German</option></select></label><button type="submit" className="claim-primary" disabled={busy}>Upload receipt</button>{busy&&<p className="claim-action-reason">Receipt upload is in progress.</p>}</form>}</article>)}{current.canEdit&&<div className="claim-links"><button type="button" className="claim-primary" disabled={submitDisabled} aria-describedby={submitDisabled?'submit-disabled-reason':undefined} onClick={()=>void save({action:'submit'})}>Submit for approval</button>{submitDisabled&&<p id="submit-disabled-reason" className="claim-action-reason">{submitReason}</p>}</div>}{current.canEdit&&<section className="claim-card"><h3>Add an expense</h3><LineForm key={'new'+current.report.version} report={current.report} categories={listing.categories} centers={listing.costCenters} save={save} busy={busy} storageKey={`claim-line:${state.selected}:${current.report.id}:new`}/></section>}</section>}</>}</Frame>;
}
