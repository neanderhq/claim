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
type Detail={financeExports?:FinanceExport[];report:Report;lines:Line[];receipts:Receipt[];comments:Comment[];approvals:Approval[];exceptions:Exception[];totalMinor:string;totalIncomplete:boolean;isOwner:boolean;canEdit:boolean;canOverride:boolean;canDecide:boolean;canStartReview:boolean;canExport:boolean;canCorrect:boolean;canArchive:boolean;canRestore:boolean};
type Listing={reports:Report[];categories:Named[];costCenters:Named[];company:{currency:string;name:string};count:number;pages:number;waitingForMeCount:number;statusTotals:{state:string;currency:string;count:number;total_minor:string;incomplete:boolean}[]};
const reportStateLabel:Record<string,string>={draft:'Draft',submitted:'Submitted',manager_review:'Manager review',finance_review:'Finance review',changes_requested:'Changes requested',approved:'Approved',exported:'Exported',archived:'Archived'};
function reportState(state:string){return reportStateLabel[state]??state.replaceAll('_',' ').replace(/\b\w/g,(letter)=>letter.toUpperCase());}
type Denial = 401 | 403 | 404;
type CompanyScope = {id:string; denial?:401|403; accessRevision:number; listRevision:number};
type ReportScope = {company:CompanyScope; id:string|null; denial?:Denial; reading?:Promise<void>};
type ReportView = {scope:ReportScope; detail?:Detail; error?:string; denial?:Denial; needsRefresh?:boolean};
type ReportFeedback = {scope:ReportScope; text:string} | {company:CompanyScope; id:string; text:string};
const readTimeout=8_000;
const reportPath=(id:string)=>'/claims?'+new URLSearchParams({id});
const signInPath=(id:string)=>'/sign-in?'+new URLSearchParams({next:reportPath(id)});

class ClaimError extends Error {
 constructor(public status:number,message:string,public access?:'company'|'report'){super(message);}
}
async function requireSuccess(response:Response){
 if(response.ok)return;
 const result=await response.json().catch(()=>null);
 throw new ClaimError(response.status,result?.error||'Claim could not complete this request.',result?.access);
}
async function api<T>(company:string,query='',body?:unknown):Promise<T>{
 const controller=body?undefined:new AbortController();
 const timeout=controller&&setTimeout(()=>controller.abort(),readTimeout);
 try{
  const response=await fetch('/api/claims'+query,{
   method:body?'POST':'GET',headers:{'Content-Type':'application/json','x-claim-company':company},
   ...(body?{body:JSON.stringify(body)}:{signal:controller?.signal}),
  });
  await requireSuccess(response);
  return await response.json();
 }finally{clearTimeout(timeout);}
}
function actionError(error:unknown){
 return error instanceof ClaimError?error.message:'Claim could not complete the request. Check your connection and try again.';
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
function ReportTitle({title,disabled,save}:{title:string;disabled:boolean;save:(body:Record<string,unknown>)=>Promise<boolean>}){
 const [draft,setDraft]=useState<string|null>(null);
 return <form className="claim-form-grid" onSubmit={async event=>{
  event.preventDefault();
  if(await save({action:'title',title:draft??title}))setDraft(value=>value===draft?null:value);
 }}>
  <label className="claim-field">Report title<Input name="title" value={draft??title} onChange={event=>setDraft(event.target.value)} maxLength={160}/></label>
  <button disabled={disabled}>Rename report</button>
 </form>;
}
export function ClaimsScreen(){
 const state=useWorkspace(),router=useRouter(),searchParams=useSearchParams(),selected=searchParams.get('id'),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[page,setPage]=useState(0),[statusFilter,setStatusFilter]=useState(''),[categoryFilter,setCategoryFilter]=useState(''),[search,setSearch]=useState(''),[searchInput,setSearchInput]=useState(''),[importType,setImportType]=useState('expenses'),[importCsv,setImportCsv]=useState(''),[importKey,setImportKey]=useState(''),[importPreview,setImportPreview]=useState<ImportPreview|null>(null),[queueMine,setQueueMine]=useState<boolean|null>(null),[dateFrom,setDateFrom]=useState(''),[dateTo,setDateTo]=useState('');
 const [createdExports,setCreatedExports]=useState<{companyId:string;batches:FinanceExport[]}>();
 const [reportView,setReportView]=useState<ReportView>();
 const [listView,setListView]=useState<{scope:CompanyScope;data?:Listing;error?:string}>();
 const [companyDenial,setCompanyDenial]=useState<{scope:CompanyScope;status:401|403}>();
 const [feedback,setFeedback]=useState<ReportFeedback>();
 const company=useMemo<CompanyScope>(()=>({id:state.selected,accessRevision:0,listRevision:0}),[state.selected]);
 const scope=useMemo<ReportScope>(()=>({company,id:selected}),[company,selected]);
 const role=state.companies.find(c=>c.company_id===company.id)?.role;
 const query=new URLSearchParams({page:String(page),size:'25'});
 if(statusFilter)query.set('status',statusFilter);
 if(categoryFilter)query.set('category',categoryFilter);
 if(search)query.set('q',search);
 if(dateFrom)query.set('from',dateFrom);
 if(dateTo)query.set('to',dateTo);
 if(queueMine??['manager','finance'].includes(String(role)))query.set('queue','mine');
 const listQuery=query.toString();
 const listRequest=useMemo<{company:CompanyScope;query:string;pending?:boolean}>(()=>({company,query:listQuery}),[company,listQuery]);
 const active=useRef<ReportScope|null>(null),activeList=useRef<typeof listRequest|null>(null);
 useLayoutEffect(()=>{active.current=scope;return()=>{active.current=null;};},[scope]);
 useLayoutEffect(()=>{activeList.current=listRequest;return()=>{activeList.current=null;};},[listRequest]);
 useEffect(()=>{if(state.loaded&&!state.user&&selected)router.replace(signInPath(selected));},[state.loaded,state.user,selected,router]);

 const denyAccess=useCallback((target:ReportScope,error:unknown,source:'detail'|'list'|'action')=>{
  if(!(error instanceof ClaimError))return false;
  const {status,access}=error;
  const current=active.current;
  if(current?.company!==target.company)return false;
  if(status===401||(status===403&&access==='company')){
   if(target.company.denial===status)return true;
   target.company.denial=status;
   // Responses from before the denial must stay stale after recovery.
   target.company.accessRevision++;
   setCompanyDenial({scope:target.company,status});
   setReportView({scope:current});
   setListView({scope:target.company});
   return true;
  }
  if(target.id&&((status===403&&access==='report')||(status===404&&(source==='detail'||access==='report')))){
   // A list started before this denial can still contain the report.
   target.company.listRevision++;
   setListView(view=>view?.scope===target.company&&view.data
    ?{...view,data:{...view.data,reports:view.data.reports.filter(report=>report.id!==target.id)}}:view);
   if(current.id===target.id){
    current.denial=status;
    setReportView({scope:current,denial:status});
   }
   return true;
  }
  return false;
 },[]);

 const restoreCompanyAccess=useCallback((company:CompanyScope)=>{
  company.accessRevision++;
  company.denial=undefined;
  setCompanyDenial(undefined);
 },[]);

 const refreshReport=useCallback(async(target:ReportScope,afterWrite=false)=>{
  // A read started before commit can still confirm denial. Wait for it, then
  // fetch the committed version before allowing another versioned action.
  if(afterWrite&&target.reading)await target.reading;
  const company=target.company;
  const recovering=company.denial===403;
  if(active.current!==target||!target.id||company.denial===401||(!recovering&&target.denial))return;
  if(target.reading)return target.reading;
  if(afterWrite&&!recovering)setReportView(view=>({...(view?.scope===target?view:{scope:target}),needsRefresh:true}));
  const revision=company.accessRevision;
  const isCurrent=()=>active.current===target&&company.accessRevision===revision;
  const id=target.id;
  target.reading=(async()=>{
   try{
    const detail=await api<Detail>(company.id,'?id='+encodeURIComponent(id));
    if(!isCurrent()||(!recovering&&target.denial))return;
    if(recovering){
     target.denial=undefined;
     restoreCompanyAccess(company);
    }
    setReportView({scope:target,detail});
   }catch(error){
    if(!isCurrent()||(!recovering&&target.denial))return;
    // A scoped report denial is returned after the server checks membership.
    if(recovering&&error instanceof ClaimError&&error.access==='report'&&(error.status===403||error.status===404)){
     restoreCompanyAccess(company);
    }
    if(denyAccess(target,error,'detail')||recovering)return;
    const message=error instanceof ClaimError?error.message:'Check your connection and try again.';
    setReportView(view=>({...(view?.scope===target?view:{scope:target}),error:'Could not refresh this report. '+message}));
   }finally{target.reading=undefined;}
  })();
  return target.reading;
 },[denyAccess,restoreCompanyAccess]);

 const refreshList=useCallback(async()=>{
  const target=active.current;
  if(!company.id||target?.company!==company||activeList.current!==listRequest||listRequest.pending)return;
  const recovering=company.denial===403;
  // When a report is selected, its detail read rechecks company access.
  if(company.denial===401||(recovering&&target.id))return;
  listRequest.pending=true;
  const revision=company.listRevision;
  const accessRevision=company.accessRevision;
  const isCurrent=()=>active.current?.company===company&&company.accessRevision===accessRevision&&company.listRevision===revision;
  try{
   const data=await api<Listing>(company.id,'?'+listRequest.query);
   if(!isCurrent()||activeList.current!==listRequest||(recovering&&active.current!==target))return;
   if(recovering)restoreCompanyAccess(company);
   setListView({scope:company,data});
  }catch(error){
   if(!isCurrent())return;
   if(denyAccess(target,error,'list')||recovering||activeList.current!==listRequest)return;
   setListView(view=>({...(view?.scope===company?view:{scope:company}),error:'Could not refresh reports. '+actionError(error)}));
  }finally{listRequest.pending=false;}
 },[company,listRequest,denyAccess,restoreCompanyAccess]);

 useEffect(()=>{
  void Promise.resolve().then(refreshList);
  const timer=setInterval(()=>void refreshList(),5000);
  return()=>clearInterval(timer);
 },[refreshList]);
 useEffect(()=>{
  const read=()=>void refreshReport(scope);
  void Promise.resolve().then(read);
  const timer=setInterval(read,5000);
  return()=>clearInterval(timer);
 },[scope,refreshReport]);
 async function refresh(){
  await Promise.all([refreshList(),refreshReport(scope)]);
 }
 const authorized=companyDenial?.scope!==company;
 const listing=authorized&&listView?.scope===company?listView.data:undefined;
 const view=reportView?.scope===scope?reportView:undefined;
 const detail=authorized?view?.detail:undefined;
 const reportBusy=busy||Boolean(view?.needsRefresh);

 async function reportAction(work:()=>Promise<void>,success?:string){
  if(reportBusy||active.current!==scope||!detail||scope.denial||company.denial)return false;
  const revision=company.accessRevision;
  setBusy(true);
  setFeedback({scope,text:''});
  try{
   await work();
   if(company.accessRevision!==revision)return true;
   const open=active.current;
   if(success&&open?.company.id===company.id&&open.id===scope.id&&!open.denial&&!open.company.denial){
    setFeedback({scope:open,text:success});
    await refreshReport(open,true);
   }
   if(success&&active.current?.company===company)void refreshList();
   return true;
  }catch(error){
   if(company.accessRevision===revision&&!denyAccess(scope,error,'action')&&!scope.denial&&active.current===scope){
    setFeedback({scope,text:actionError(error)});
   }
   return false;
  }finally{setBusy(false);}
 }
 async function save(body:Record<string,unknown>):Promise<boolean>{
  if(body.action!=='create'){
   return reportAction(async()=>{await api(company.id,'',{reportId:detail?.report.id,version:detail?.report.version,...body});},'Saved.');
  }
  if(!company.id||company.denial||busy)return false;
  const revision=company.accessRevision;
  setBusy(true);setMessage('');
  try{
   const result=await api<{id:string}>(company.id,'',body);
   if(active.current===scope&&company.accessRevision===revision){
    setFeedback({company,id:result.id,text:'Saved.'});
    router.replace(reportPath(result.id));
    void refreshList();
   }
   return true;
  }catch(error){
   if(company.accessRevision===revision&&!denyAccess(scope,error,'action')&&active.current===scope)setMessage(actionError(error));
   return false;
  }finally{setBusy(false);}
 }
 async function upload(event:FormEvent<HTMLFormElement>,lineId:string){
  event.preventDefault();
  if(!detail)return;
  const form=new FormData(event.currentTarget),file=form.get('file') as File;
  if(!file?.size||file.size>10000000){
   setFeedback({scope,text:file?.size?'Receipt exceeds 10 MB.':'Choose a receipt first.'});
   return;
  }
  await reportAction(async()=>{
   const response=await fetch(`/api/claims/${detail.report.id}/receipts?lineId=${lineId}`,{
    method:'POST',headers:{'x-claim-company':company.id,'x-claim-version':String(detail.report.version),
     'x-claim-filename':encodeURIComponent(file.name),'x-claim-locale':String(form.get('locale')),'Content-Type':file.type},body:file,
   });
   await requireSuccess(response);
  },'Original receipt saved. Local extraction is queued; you can enter or correct fields now.');
 }
 async function downloadBatch(batch:{id:string;version:number},format:'csv'|'pdf'){const file=await fetch(`/api/export?id=${batch.id}&format=${format}`,{headers:{'x-claim-company':state.selected}});if(!file.ok){setMessage('Finance batch saved, but a download failed.');return;}const url=URL.createObjectURL(await file.blob()),a=document.createElement('a');a.href=url;a.download=`claim-batch-${batch.version}.${format}`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 async function createFinanceBatch(){if(!state.selected)return;setBusy(true);try{const batches:{id:string;version:number;totalMinor:string;currency:string}[]=[];while(true){const response=await fetch('/api/export',{method:'POST',headers:{'Content-Type':'application/json','x-claim-company':state.selected},body:'{}'}),result=await response.json();if(!response.ok){if(batches.length&&response.status===409)break;throw new Error(result.error);}batches.push(result);}setCreatedExports({companyId:state.selected,batches});setMessage(`${batches.length} finance batch${batches.length===1?'':'es'} saved; export does not mean paid.`);}catch(e){setMessage((e as Error).message);}finally{setBusy(false);}}
 async function applyOcr(lineId:string,receiptId:string,field:string){await save({action:'apply_ocr',lineId,receiptId,fields:[field]});}
 async function reassignApproval(approvalId:string){const approverId=window.prompt('Enter the active reviewer membership ID:');if(approverId?.trim())await save({action:'reassign',approvalId,approverId:approverId.trim()});}
 async function receiptAction(receipt:Receipt,retry=false){
  const revision=company.accessRevision;
  await reportAction(async()=>{
   const response=await fetch(`/api/receipts/${receipt.id}${retry?'/ocr?run=now':''}`,{
    method:retry?'POST':'GET',headers:{'x-claim-company':company.id,...(retry?{'Content-Type':'application/json'}:{})},
    ...(retry?{body:'{}'}:{}),
   });
   await requireSuccess(response);
   if(retry)return;
   const bytes=await response.blob();
   if(active.current!==scope||scope.denial||company.accessRevision!==revision)return;
   const url=URL.createObjectURL(bytes),a=document.createElement('a');
   a.href=url;a.download=receipt.filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  },retry?'Extraction status updated.':undefined);
 }
 async function importRequest(action:'preview'|'apply'){if(!state.selected)return;const key=importKey||crypto.randomUUID();setImportKey(key);setBusy(true);try{const response=await fetch('/api/import',{method:'POST',headers:{'Content-Type':'application/json','x-claim-company':state.selected,'Idempotency-Key':key},body:JSON.stringify({action,type:importType,csv:importCsv})}),result=await response.json();if(!response.ok)throw new Error(result.error);setImportPreview(result);setMessage(action==='apply'?'Import applied safely.':'Preview ready. Review every row before applying.');if(action==='apply')await refresh();}catch(e){setMessage((e as Error).message);}finally{setBusy(false);}}
 const current=detail?.report.id===selected&&listing&&role?detail:null;
 const reportMessage=feedback&&('scope' in feedback
  ?feedback.scope===scope
  :feedback.company===company&&feedback.id===current?.report.id)?feedback.text:'';
 const submitDisabled=reportBusy||Boolean(current?.totalIncomplete)||Boolean(current?.exceptions.some(x=>x.severity==='block'&&!x.decision));
 const submitReason=reportBusy?'Please wait for the current save to finish.':current?.totalIncomplete?'Complete the missing amount or exchange rate before submitting.':current?.exceptions.some(x=>x.severity==='block'&&!x.decision)?'An authorized reviewer must record a reason for each blocking exception before submitting.':'';
 const recentExports=createdExports?.companyId===state.selected?createdExports?.batches??[]:[];
 const batchById=new Map((current?.financeExports??[]).map(batch=>[batch.id,batch]));
 for(const batch of recentExports)batchById.set(batch.id,batch);
 const exportBatches=[...batchById.values()].sort((left,right)=>right.version-left.version);
 return <Frame><p className="claim-eyebrow">EXPENSE REPORTS</p><h1>Your expenses, with the evidence</h1><p className="claim-muted">Save drafts, attach original receipts and check local extraction. Amounts use exact half-even rounding; rates and converted values are stored with each line.</p><Notice message={state.message||(authorized?message:'')}/>{!state.loaded?<p>Loading your workspace…</p>:!state.user?<p><Link href="/sign-in">Sign in</Link> to open reports.</p>:!state.selected?<p><Link href="/setup">Set up a company</Link> first.</p>:<><CompanyPicker {...state} choose={value=>{state.choose(value);if(selected)router.replace('/claims');setMessage('');setPage(0);setStatusFilter('');setCategoryFilter('');setQueueMine(null);setDateFrom('');setDateTo('');setSearch('');setSearchInput('');}}/>{!authorized?<div className="claim-card" role="status">{companyDenial?.status===401?<>Your session has ended. <Link href={selected?signInPath(selected):'/sign-in'}>Sign in again</Link></>:<>You no longer have access to this company. This page checks for restored access. You can also choose another company or ask an administrator for access.</>}</div>:<>{listView?.scope===company&&listView.error&&<Notice message={listView.error}/>}
 {state.companies.find(c=>c.company_id===state.selected)?.role==='admin'&&<Link href="/recovery">Company backup and restore →</Link>}<details className="claim-card claim-collapsible"><summary>CSV import</summary><p>Preview row errors and duplicate warnings first. Applying the same file with the same key is safe to retry.</p><label className="claim-field">Import type<select value={importType} onChange={e=>{setImportType(e.target.value);setImportPreview(null);setImportKey('');}}><option value="expenses">Expenses</option><option value="categories">Categories</option><option value="employees">Employees</option></select></label><label className="claim-field">CSV file<input type="file" accept=".csv,text/csv" onChange={async e=>{const file=e.target.files?.[0];if(file){setImportCsv(await file.text());setImportPreview(null);setImportKey('');}}}/></label><textarea aria-label="CSV contents" value={importCsv} onChange={e=>{setImportCsv(e.target.value);setImportPreview(null);setImportKey('');}} rows={5} placeholder="Paste CSV contents"/><div className="claim-links"><button type="button" disabled={busy||!importCsv} onClick={()=>void importRequest('preview')}>Preview import</button><button type="button" disabled={busy||!importPreview||(importPreview.errorCount??0)>0||importPreview.applied} onClick={()=>void importRequest('apply')}>Apply preview</button></div>{importPreview?.rows?.map(row=><p key={row.row}>Row {row.row}: {row.errors.join(' ')} {row.duplicates.join(' ')}</p>)}</details><details className="claim-card claim-collapsible" open={!selected}><summary>Reports and filters</summary><div className="claim-form-grid"><label className="claim-field">Search reports<input value={searchInput} onChange={e=>setSearchInput(e.target.value)} placeholder="Title, merchant or employee"/></label><button type="button" onClick={()=>{setSearch(searchInput.trim());setPage(0);}}>Search</button><label className="claim-field">Status<select value={statusFilter} onChange={e=>{setStatusFilter(e.target.value);setPage(0);}}><option value="">All statuses</option>{['draft','submitted','manager_review','finance_review','changes_requested','approved','exported','archived'].map(x=><option key={x} value={x}>{reportState(x)}</option>)}</select></label><label className="claim-field">Category<select value={categoryFilter} onChange={e=>{setCategoryFilter(e.target.value);setPage(0);}}><option value="">All categories</option>{listing?.categories.map(category=><option key={category.id} value={category.id}>{category.name}</option>)}</select></label><label className="claim-field">From date<input type="date" value={dateFrom} onChange={e=>{setDateFrom(e.target.value);setPage(0);}}/></label><label className="claim-field">To date<input type="date" value={dateTo} onChange={e=>{setDateTo(e.target.value);setPage(0);}}/></label><label className="claim-field claim-check"><input type="checkbox" checked={queueMine??(['manager','finance'].includes(String(state.companies.find(c=>c.company_id===state.selected)?.role)))} onChange={e=>{setQueueMine(e.target.checked);setPage(0);}}/>Waiting for me ({listing?.waitingForMeCount??0})</label></div><p>Permitted status totals: {listing?.statusTotals.map(t=>`${t.state.replaceAll('_',' ')} ${t.count} · ${decimalAmount(t.total_minor,t.currency)} ${t.currency}${t.incomplete?' · incomplete':''}`).join(' · ')}</p><p>{listing?.count??0} matching reports</p><form onSubmit={e=>{e.preventDefault();void save({action:'create',title:new FormData(e.currentTarget).get('title')});}} className="claim-form-grid"><Field name="title" label="New report title" maxLength={160}/><button className="claim-primary" disabled={busy}>Create draft</button></form><ul className="claim-report-list">{listing?.reports.map(r=><li key={r.id}><button type="button" onClick={()=>router.replace(reportPath(r.id))} aria-pressed={selected===r.id}>{r.title}</button><span>{reportState(r.state)} · {decimalAmount(r.total_minor||'0',r.currency)} {r.currency}</span></li>)}</ul>{listing?.reports.length===0&&<p>No reports on this page.</p>}<div className="claim-links"><button type="button" disabled={page===0} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page+1}</span><button type="button" disabled={!listing||page+1>=listing.pages} onClick={()=>setPage(p=>p+1)}>Next</button></div></details>
 {view?.denial&&<div className="claim-card" role="status">
  {view.denial===404?'This report is missing or you no longer have access to it.':'You no longer have access to this report.'}{' '}
  <Link href="/claims">Back to reports</Link>
 </div>}
 {!view?.denial&&<Notice message={reportMessage}/>}
 {view?.error&&<div className="claim-card"><Notice message={view.error}/><button type="button" onClick={()=>void refresh()}>Retry</button></div>}
 {current&&listing&&<section className="claim-stack" key={current.report.id}><header><h2>{current.report.title}</h2><p>{reportState(current.report.state)} · Version {current.report.version} · Total {decimalAmount(current.totalMinor,current.report.currency)} {current.report.currency}{current.totalIncomplete?' (incomplete: one or more lines needs an amount or rate)':''}</p>{current.canStartReview&&<button type="button" disabled={reportBusy} onClick={()=>void save({action:'start_review',revision:current.report.revision})}>Start manager review</button>}<p className="claim-muted">Submitted versions freeze the lines, receipt references, rates and policy used for review. Export batches are retained for re-download and do not mark a report as paid.</p>{current.report.state==='changes_requested'&&current.isOwner&&<button type="button" disabled={reportBusy} onClick={()=>void save({action:'revise'})}>Open requested changes</button>}{current.canDecide&&<div className="claim-links"><Button type="button" disabled={reportBusy} onClick={()=>void save({action:'decide',revision:current.report.revision,stage:current.report.state==='manager_review'?'manager':'finance',decision:'approved'})}>Approve</Button><RequestChanges disabled={reportBusy} submit={reason=>save({action:'decide',revision:current.report.revision,stage:current.report.state==='manager_review'?'manager':'finance',decision:'changes_requested',reason})}/></div>}{!current.canEdit&&current.isOwner&&['submitted','manager_review','finance_review','changes_requested'].includes(current.report.state)&&<button type="button" disabled={reportBusy} onClick={()=>void save({action:'withdraw'})}>Withdraw for a new revision</button>}{current.canCorrect&&<button type="button" disabled={reportBusy} onClick={()=>void save({action:'correct'})}>Start authorized correction</button>}{current.canArchive&&<button type="button" disabled={reportBusy} onClick={()=>void save({action:'archive'})}>Archive exported report</button>}{current.canRestore&&<button type="button" disabled={reportBusy} onClick={()=>void save({action:'restore'})}>Restore archived report</button>}{current.canExport&&<button type="button" disabled={busy||current.report.state!=='approved'} onClick={()=>void createFinanceBatch()}>Create finance export batch</button>}{exportBatches.length>0&&<section className="claim-export-batches" aria-label="Created finance export batches"><h3>Finance export batches</h3>{exportBatches.map(batch=><div key={batch.id}><p>Batch {batch.version}{batch.totalMinor&&batch.currency?' · '+decimalAmount(batch.totalMinor,batch.currency)+' '+batch.currency:''}</p><div className="claim-links"><button type="button" onClick={()=>void downloadBatch(batch,'csv')}>Download CSV</button><button type="button" onClick={()=>void downloadBatch(batch,'pdf')}>Download PDF</button></div></div>)}</section>}{['admin','finance'].includes(String(state.companies.find(c=>c.company_id===state.selected)?.role))&&current.approvals.filter(a=>a.decision==='pending'&&!a.active).map(a=><button type="button" key={a.id} disabled={reportBusy} onClick={()=>void reassignApproval(a.id)}>Reassign inactive {a.stage} reviewer</button>)}</header>{current.approvals.some(approval=>approval.decision!=='pending')&&<section className="claim-card"><h3>Review history</h3><ul className="claim-records">{current.approvals.filter(approval=>approval.decision!=='pending').map(approval=><li key={approval.id}><span>{reportState(approval.stage)} · {reportState(approval.decision)}{approval.reason&&<small>{approval.reason}</small>}</span></li>)}</ul></section>}{['admin','finance'].includes(String(state.companies.find(c=>c.company_id===state.selected)?.role))&&<form className="claim-form-grid" onSubmit={e=>{e.preventDefault();void save({action:'dueDate',dueDate:new FormData(e.currentTarget).get('dueDate')||null});}}><Field name="dueDate" label="Review due date" type="date" value={current.report.due_date?.slice(0,10)||''}/><button disabled={reportBusy}>Save due date</button></form>}<section className="claim-card"><h3>Comments</h3>{current.comments.map(comment=><div key={comment.id}><p><strong>{comment.author}</strong> · {new Date(comment.created_at).toLocaleString()}{comment.removed_at?' · removed':comment.edited?' · edited':''}<br/>{comment.removed_at?'This comment was removed.':comment.body}</p>{!comment.removed_at&&comment.canManage&&<div className="claim-links"><button type="button" disabled={reportBusy} onClick={()=>{const body=window.prompt('Edit comment',comment.body??'');if(body!==null&&body.trim())void save({action:'edit_comment',commentId:comment.id,body});}}>Edit comment</button><button type="button" disabled={reportBusy} onClick={()=>{if(window.confirm('Remove this comment?'))void save({action:'remove_comment',commentId:comment.id});}}>Remove comment</button></div>}</div>)}<form className="claim-stack" onSubmit={e=>{e.preventDefault();const input=e.currentTarget.elements.namedItem('body') as HTMLTextAreaElement;const body=input.value;void save({action:'comment',body}).then(saved=>{if(saved&&input.value===body)input.value='';});}}><label className="claim-field">Add a comment<textarea name="body" maxLength={4000} required rows={3}/></label><button disabled={reportBusy}>Post comment</button></form></section>{current.canEdit&&<ReportTitle title={current.report.title} disabled={reportBusy} save={save}/>}{current.lines.map((line,index)=><article className="claim-card" key={line.id}><h3>Expense {index+1} · {line.merchant||'Incomplete merchant'}</h3>{current.canEdit&&<button type="button" disabled={reportBusy} onClick={()=>void save({action:'remove_line',lineId:line.id})}>Remove expense</button>}{current.canEdit?<LineForm key={line.id+current.report.version} line={line} report={current.report} categories={listing.categories} centers={listing.costCenters} save={save} busy={reportBusy} storageKey={`claim-line:${state.selected}:${current.report.id}:${line.id}`}/>:<p>{line.expense_date?.slice(0,10)} · {line.purpose} · {line.original_amount} {line.original_currency} · {line.billable?'Billable':'Not billable'} · {line.notes}</p>}<p>Stored conversion: {line.company_minor===null?'Incomplete':decimalAmount(line.company_minor,line.company_currency)+' '+line.company_currency} · Rate {line.rate||'missing'} · {line.rate_date?.slice(0,10)||'same currency'} · {line.rounding}</p>{current.exceptions.filter(x=>x.lineId===line.id).map(x=><div className="claim-exception" key={x.type}><strong>{x.severity==='block'?'Needs review':'Possible duplicate'}</strong><p>{x.message}</p>{x.decision?<p>Reviewed with reason: {x.decision.reason}</p>:current.canOverride&&x.overridable?<form onSubmit={e=>{e.preventDefault();void save({action:'override',lineId:line.id,type:x.type,evidence:x.evidence,reason:new FormData(e.currentTarget).get('reason')});}} className="claim-stack"><Field name="reason" label="Review reason"/><button disabled={reportBusy}>Record review reason</button></form>:<p>{x.overridable?'An authorized manager or finance reviewer can record a reason.':'Complete the missing fields.'}</p>}</div>)}<h4>Receipts</h4>{current.canEdit&&<form onSubmit={e=>void upload(e,line.id)} className="claim-stack"><label className="claim-field">Take a photo<input name="file" type="file" accept="image/jpeg,image/png" capture="environment" required/></label><label className="claim-field">Date format<select name="locale" defaultValue="en-GB"><option value="en-GB">Day / month / year</option><option value="en-US">Month / day / year</option><option value="it-IT">Italian</option><option value="de-DE">German</option></select></label><button disabled={reportBusy}>Take and upload photo</button></form>}{current.receipts.filter(r=>r.line_id===line.id).map(r=><section className="claim-receipt" key={r.id}><p><strong>{r.filename}</strong> · {r.size} bytes · OCR {r.status} (attempt {r.attempts}/3)</p><p className="claim-hash">SHA256 {r.sha256}</p><button type="button" disabled={reportBusy} onClick={()=>void receiptAction(r)}>Download original</button>{r.last_error&&<p>{r.last_error} Manual entry is always available.</p>}{r.result&&<dl>{['merchant','date','amount','currency'].map(field=>{const candidate=r.result?.[field];return <div key={field}><dt>{field}</dt><dd>{candidate?.value||'Not recognized'} · {candidate?.confidence||0}% · {candidate?.state||'failed'}{candidate?.source&&<small> — {candidate.source}</small>}{current.canEdit&&candidate?.value&&candidate.state!=='failed'&&<button type="button" disabled={reportBusy} onClick={()=>void applyOcr(line.id,r.id,field)}>Use {field}</button>}</dd></div>;})}</dl>}<p>Use a suggestion to fill an empty field. Your existing entries stay unchanged.</p>{current.canEdit&&['failed','uncertain'].includes(r.status)&&r.attempts<3&&<button type="button" disabled={reportBusy} onClick={()=>void receiptAction(r,true)}>Retry local extraction</button>}</section>)}{current.canEdit&&<form onSubmit={e=>void upload(e,line.id)} className="claim-stack"><label className="claim-field">Choose a receipt (JPEG, PNG or PDF; max 10 MB)<input name="file" type="file" accept="image/jpeg,image/png,application/pdf" required/></label><label className="claim-field">Date format<select name="locale" defaultValue="en-GB"><option value="en-GB">Day / month / year</option><option value="en-US">Month / day / year</option><option value="it-IT">Italian</option><option value="de-DE">German</option></select></label><button type="submit" className="claim-primary" disabled={reportBusy}>Upload receipt</button>{busy&&<p className="claim-action-reason">Receipt upload is in progress.</p>}</form>}</article>)}{current.canEdit&&<div className="claim-links"><button type="button" className="claim-primary" disabled={submitDisabled} aria-describedby={submitDisabled?'submit-disabled-reason':undefined} onClick={()=>void save({action:'submit'})}>Submit for approval</button>{submitDisabled&&<p id="submit-disabled-reason" className="claim-action-reason">{submitReason}</p>}</div>}{current.canEdit&&<section className="claim-card"><h3>Add an expense</h3><LineForm key={'new'+current.report.version} report={current.report} categories={listing.categories} centers={listing.costCenters} save={save} busy={reportBusy} storageKey={`claim-line:${state.selected}:${current.report.id}:new`}/></section>}</section>}</>}</>}</Frame>;
}
