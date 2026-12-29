'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { FileX } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { PageEnter, PageSkeleton, Shimmer } from '../components/house/motion';
import { claimsApi as api, ClaimApiError, isConnectionError, requestFeedback, type Detail, type FinanceExport, type Listing, type Receipt, type Save } from './claims-api';
import { ExpenseDrawer } from './expense-drawer';
import { NoCompany } from './home';
import { EmptyState, Notice, Toast, useLast } from './parts';
import { ReportDetail } from './report-detail';
import { ReportsList, type Filters } from './reports-list';
import { useWorkspace } from './workspace';

const goodNews=(text:string)=>text==='Saved.'||text.startsWith('Original receipt saved.');

export function ClaimsScreen() {
  const {selected}=useWorkspace();
  // Another company starts with its own list, filters and page.
  return selected?<Reports key={selected}/>:<NoCompany/>;
}

function Reports(){
 const state=useWorkspace(),router=useRouter(),searchParams=useSearchParams(),selected=searchParams.get('id')??'',expense=searchParams.get('expense');
 const { selected:company, companies, load:loadWorkspace, setTrail }=state;
 const workspaceEmail=state.user?.email;
 const membership=companies.find(c=>c.company_id===company);
 const memberId=membership?.id,role=membership?.role;
 const [listResult,setListing]=useState<{memberId:string;query:string;data:Listing}|null>(null),[detail,setDetail]=useState<{context:object;commentsBefore:string|null;data:Detail}|null>(null),[actionFeedback,setActionFeedback]=useState<{key:string;text:string}>(),[busy,setBusy]=useState(false),[page,setPage]=useState(0);
 // The home page links to a part of the list. Reviewers start with what waits for them.
 const [filters,setFilters]=useState<Filters>(()=>{
  const queue=searchParams.get('queue'),status=searchParams.get('status')??'';
  return {mine:queue?queue==='mine':!status&&['manager','finance'].includes(String(role)),status,category:'',from:'',to:'',q:''};
 });
 const sequence=useRef(0),latestLines=useRef<string[]>([]),lastProblem=useRef(''),[createdExports,setCreatedExports]=useState<{companyId:string;batches:FinanceExport[]}>();
 const listQuery=useMemo(()=>{
  const query=new URLSearchParams({page:String(page),size:'25'});
  if(filters.status)query.set('status',filters.status);
  if(filters.category)query.set('category',filters.category);
  if(filters.q)query.set('q',filters.q);
  if(filters.from)query.set('from',filters.from);
  if(filters.to)query.set('to',filters.to);
  if(filters.mine)query.set('queue','mine');
  return query.toString();
 },[page,filters]);
 const reportKey=`${company}:${memberId??''}:${selected}`;
 const reportContext=useMemo(()=>({key:reportKey}),[reportKey]);
 const [commentPage,setCommentPage]=useState<{context:typeof reportContext;before:string|null}>();
 const commentsBefore=commentPage?.context===reportContext?commentPage.before:null;
 const activeContext=useRef<typeof reportContext|null>(null),saving=useRef(false),reading=useRef(0);
 const listing=listResult?.memberId===memberId?listResult?.data??null:null;
 const [readFeedback,setReadFeedback]=useState<{context:typeof reportContext;text:string}>();
 const deniedContext=useRef<typeof reportContext|null>(null);
 const setMessage=(text:string)=>{lastProblem.current=text;setActionFeedback({key:reportContext.key,text});};
 const signIn=useCallback((id:string)=>{
  const next=`/claims?${new URLSearchParams({id})}`;
  router.replace(`/sign-in?${new URLSearchParams({next})}`);
 },[router]);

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
  let activeRead=seq, detailFailed=false;
  try{
   if(selected){
    try {
     const detailQuery=new URLSearchParams({id:selected});
     if(commentsBefore!==null)detailQuery.set('commentsBefore',commentsBefore);
     const view:Detail=await api(company,memberId,'?'+detailQuery);
     if(seq!==sequence.current)return;
     latestLines.current=view.lines.map(line=>line.id);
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
   const list=await api(company,memberId,`?${listQuery}`);
   if(activeRead!==sequence.current)return;
   setListing({memberId,query:listQuery,data:list});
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
 },[company,memberId,selected,listQuery,reportContext,denyAccess,commentsBefore]);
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
    router.push(`/claims?id=${encodeURIComponent(result.id)}`);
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

 // Messages that say all is well leave by themselves.
 const feedback=actionFeedback?.key===reportKey?actionFeedback.text:'';
 useEffect(()=>{
  if(!goodNews(feedback))return;
  const timer=setTimeout(()=>setActionFeedback(undefined),6000);
  return()=>clearTimeout(timer);
 },[feedback,actionFeedback]);
 const title=current?.report.title??null;
 useEffect(()=>{setTrail(selected?title??'Report':null);},[selected,title,setTrail]);

 // The open expense is part of the address, so a reload and the Back button keep to it.
 const address=(id?:string)=>`/claims?${new URLSearchParams({id:selected,...(id?{expense:id}:{})})}`;
 const openExpense=(id:string)=>{setActionFeedback(undefined);window.history.pushState(null,'',address(id));};
 const closeExpense=()=>window.history.replaceState(null,'',address());
 const drawerOpen=Boolean(current&&expense&&(current.lines.some(line=>line.id===expense)||(expense==='new'&&current.canEdit)));
 const shownExpense=useLast(drawerOpen?expense:null);
 const saveExpense:Save=async(body,onSaved)=>{
  const adding=body.action==='line'&&!body.lineId,before=latestLines.current;
  const saved=await save(body,onSaved);
  if(saved&&adding&&activeContext.current===reportContext){
   // The new expense stays open for its receipt.
   const added=latestLines.current.find(id=>!before.includes(id));
   window.history.replaceState(null,'',address(added));
  }
  return saved;
 };

 async function upload(event:FormEvent<HTMLFormElement>,lineId:string){
  event.preventDefault();
  if(!current)return;
  const form=new FormData(event.currentTarget),file=form.get('file') as File;
  if(!file?.size){setMessage('Choose a receipt first.');return;}
  if(file.size>10000000){setMessage('Receipt exceeds 10 MB.');return;}
  setBusy(true);
  try{
   const response=await fetch(`/api/claims/${current.report.id}/receipts?lineId=${lineId}`,{method:'POST',headers:{'x-claim-company':company,'x-claim-version':String(current.report.version),'x-claim-filename':encodeURIComponent(file.name),'x-claim-locale':String(form.get('locale')),'Content-Type':file.type},body:file});
   const result=await response.json();
   if(!response.ok)throw new Error(result.error);
   setMessage('Original receipt saved. Local extraction is queued; you can enter or correct fields now.');
   await refresh();
  }catch(e){setMessage((e as Error).message);}finally{setBusy(false);}
 }
 function download(blob:Blob,name:string){
  const url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 async function downloadBatch(batch:FinanceExport,format:'csv'|'pdf'){
  const file=await fetch(`/api/export?id=${batch.id}&format=${format}`,{headers:{'x-claim-company':company}});
  if(!file.ok){setMessage('Finance batch saved, but a download failed.');return;}
  download(await file.blob(),`claim-batch-${batch.version}.${format}`);
 }
 async function createFinanceBatch(){
  setBusy(true);
  try{
   const batches:FinanceExport[]=[];
   while(true){
    const response=await fetch('/api/export',{method:'POST',headers:{'Content-Type':'application/json','x-claim-company':company},body:'{}'}),result=await response.json();
    if(!response.ok){if(batches.length&&response.status===409)break;throw new Error(result.error);}
    batches.push(result);
   }
   setCreatedExports({companyId:company,batches});
   setMessage(`${batches.length} finance batch${batches.length===1?'':'es'} saved; export does not mean paid.`);
  }catch(e){setMessage((e as Error).message);}finally{setBusy(false);}
 }
 async function receiptAction(receipt:Receipt,retry=false){
  setBusy(true);
  try{
   const response=await fetch(`/api/receipts/${receipt.id}${retry?'/ocr?run=now':''}`,{method:retry?'POST':'GET',headers:{'x-claim-company':company,...(retry?{'Content-Type':'application/json'}:{})},...(retry?{body:'{}'}:{})});
   if(!response.ok)throw new Error((await response.json()).error);
   if(retry){setMessage('Extraction status updated.');await refresh();}
   else download(await response.blob(),receipt.filename);
  }catch(e){setMessage((e as Error).message);}finally{setBusy(false);}
 }
 const recentExports=current?.canExport&&createdExports?.companyId===company?createdExports?.batches??[]:[];
 const batchById=new Map((current?.financeExports??[]).map(batch=>[batch.id,batch]));
 for(const batch of recentExports)batchById.set(batch.id,batch);
 const exportBatches=[...batchById.values()].sort((left,right)=>right.version-left.version);
 const problem=readFeedback?.context===reportContext?readFeedback.text:'';
 const toast=feedback&&<Toast id="claim-report-action-feedback" message={feedback} good={goodNews(feedback)} close={()=>setActionFeedback(undefined)}/>;
 return <>
  <Notice id="claim-report-read-feedback" message={problem} className="mb-4"/>
  <PageEnter page={selected||'list'}>
   {!selected?<ReportsList company={company} listing={listing} updating={Boolean(listResult&&listResult.query!==listQuery)} filters={filters} page={page} setPage={setPage} busy={busy}
     change={next=>{setFilters(value=>({...value,...next}));setPage(0);}}
     create={async name=>await save({action:'create',title:name})?'':lastProblem.current||'Try again.'} onImported={refresh}/>
    :current&&listing?<ReportDetail detail={current} listing={listing} role={role??''} busy={busy} save={save} scope={reportDraftScope} openExpense={openExpense} feedback={feedback}
     exports={exportBatches} createExport={()=>void createFinanceBatch()} downloadExport={(batch,format)=>void downloadBatch(batch,format)}
     comments={{paged:commentsBefore!==null,ready:detail?.commentsBefore===commentsBefore,older:()=>setCommentPage({context:reportContext,before:current.olderCommentsBefore}),latest:()=>setCommentPage({context:reportContext,before:null})}}/>
    :problem?<Card><EmptyState icon={FileX} title="This report is not available" action={<Button type="button" variant="outline" onClick={()=>router.push('/claims')}>Back to expense reports</Button>}/></Card>
    :<PageSkeleton label="Loading report…"><Shimmer className="mb-2 h-8 w-64 max-w-full rounded-lg"/><Shimmer className="mb-6 h-5 w-48 rounded"/><div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]"><Shimmer className="h-72 rounded-[14px]"/><Shimmer className="h-72 rounded-[14px]"/></div></PageSkeleton>}
  </PageEnter>
  {current&&listing&&<ExpenseDrawer open={drawerOpen} close={closeExpense} expense={shownExpense} detail={current} listing={listing} save={saveExpense} busy={busy} upload={(event,lineId)=>void upload(event,lineId)} receiptAction={(receipt,retry)=>void receiptAction(receipt,retry)}
   storageKey={`claim-line:${company}:${current.report.id}:`} feedback={toast}/>}
  {selected&&!drawerOpen&&toast}
 </>;
}
