'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Building2, Clock, Plus, ReceiptText } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { PageHeading, PanelHeading } from '../components/house/app-shell';
import { PageSkeleton } from '../components/house/motion';
import { homeSteps } from '../lib/home-totals';
import { claimsApi, ClaimApiError, isConnectionError } from './claims-api';
import { leaveForm, openForm } from './form-dialog';
import { HomeShape, MoneySplit, StepCards } from './home-money';
import { keep, recall } from './kept';
import { AppLink, useGo } from './link';
import { keys, readHome, type HomeData } from './preload';
import { EmptyState, Notice } from './parts';
import { NewReportForm, ReportTable } from './report-parts';
import { useWorkspace } from './workspace';

export function NoCompany() {
  return <><PageHeading title="Your company starts here" description="Join the company that invited you, or set up a new one."/>
    <Card><EmptyState icon={Building2} title="You are not in a company yet" action={<Button asChild><Link href="/setup">Set up a company</Link></Button>}>Accept the invitation from your email, or set up a company of your own.</EmptyState></Card></>;
}

export function Home() {
  const {selected,membership,user}=useWorkspace();
  if(!selected||!membership)return <NoCompany/>;
  return <Dashboard key={selected+membership.id} company={selected} memberId={membership.id} role={membership.role} name={user?.name??''}/>;
}

// The numbers count the reports a person may open, so say which ones those are.
const everyone='All reports in your company. Drafts that others have not sent are left out.';
const covers:Record<string,string>={admin:everyone,finance:everyone,
  manager:'Your own reports, and those your teams sent or you review.',employee:'Your own expense reports and where they are in review.'};

function Dashboard({company,memberId,role,name}:{company:string;memberId:string;role:string;name:string}) {
  const go=useGo(),{load:loadWorkspace}=useWorkspace();
  const [data,setData]=useState<HomeData|null>(()=>recall<HomeData>(keys.home(memberId))??null),[error,setError]=useState('');
  const load=useCallback(async()=>{
    try {
      const next=await readHome(company,memberId);
      keep(keys.home(memberId),next);setData(next);setError('');
    } catch(problem) {
      setError(isConnectionError(problem)?'The server can’t be reached. Check your connection and try again.':(problem as Error).message);
      if(problem instanceof ClaimApiError&&[401,403].includes(problem.status)){setData(null);void loadWorkspace(undefined,true);}
    }
  },[company,memberId,loadWorkspace]);
  useEffect(()=>{void Promise.resolve().then(load);},[load]);
  const {currency,steps}=homeSteps(data?.recent.statusTotals??[],data?.recent.company.currency??'');
  return <>
    <PageHeading title={`Hello, ${name}`} description={covers[role]??covers.employee}>
      <Button type="button" onClick={()=>openForm('report')}><Plus aria-hidden="true"/>New report</Button>
    </PageHeading>
    <NewReportForm create={async title=>{
      try {const result=await claimsApi(company,memberId,'',{action:'create',title});leaveForm();go(`/claims?id=${encodeURIComponent(result.id)}`);return '';}
      catch(problem) {return (problem as Error).message;}
    }}/>
    {error&&<div className="mb-4 flex flex-wrap items-center gap-3"><Notice message={error} className="flex-1"/><Button type="button" variant="outline" onClick={()=>void load()}>Try again</Button></div>}
    {!data&&!error&&<PageSkeleton label="Loading your reports…"><HomeShape/></PageSkeleton>}
    {data&&<div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {Boolean(data.queue.reports.length)&&<Card>
        <PanelHeading title={<span className="flex items-center gap-2"><Clock size={16} data-widget-icon="attention" aria-hidden="true"/>Waiting for you</span>}><Button asChild variant="link"><AppLink href="/claims?queue=mine">Open all {data.recent.waitingForMeCount}</AppLink></Button></PanelHeading>
        <ReportTable label="Waiting for you" reports={data.queue.reports}/>
      </Card>}
      {steps.some(step=>step.count)&&<><StepCards currency={currency} steps={steps}/><MoneySplit currency={currency} steps={steps}/></>}
      <Card>
        <PanelHeading title={<span className="flex items-center gap-2"><ReceiptText size={16} data-widget-icon="status" aria-hidden="true"/>Recent reports</span>}><Button asChild variant="link"><AppLink href="/claims?queue=all">Open expense reports</AppLink></Button></PanelHeading>
        <ReportTable label="Recent reports" reports={data.recent.reports} empty={<EmptyState compact icon={ReceiptText} title="No reports yet" action={<Button type="button" onClick={()=>openForm('report')}><Plus aria-hidden="true"/>New report</Button>}>Give your trip or period a name, then add expenses and receipts. Your totals show up here.</EmptyState>}/>
      </Card>
    </div>}
  </>;
}
