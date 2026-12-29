'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Building2, CircleCheck, Clock, FilePen, Hourglass, Inbox, Plus, ReceiptText } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { PageHeading, PanelHeading } from '../components/house/app-shell';
import { Shimmer } from '../components/house/motion';
import { claimsApi, ClaimApiError } from './claims-api';
import { leaveForm, openForm } from './form-dialog';
import { keep, recall } from './kept';
import { AppLink, useGo } from './link';
import { keys, readHome, type HomeData } from './preload';
import { EmptyState, Notice } from './parts';
import { NewReportForm, ReportTable, type Report } from './report-parts';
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

function Dashboard({company,memberId,role,name}:{company:string;memberId:string;role:string;name:string}) {
  const go=useGo(),{load:loadWorkspace}=useWorkspace();
  const [data,setData]=useState<HomeData|null>(()=>recall<HomeData>(keys.home(memberId))??null),[error,setError]=useState('');
  const load=useCallback(async()=>{
    try {
      const next=await readHome(company,memberId);
      keep(keys.home(memberId),next);setData(next);setError('');
    } catch(problem) {
      setError((problem as Error).message);
      if(problem instanceof ClaimApiError&&[401,403].includes(problem.status)){setData(null);void loadWorkspace(undefined,true);}
    }
  },[company,memberId,loadWorkspace]);
  useEffect(()=>{void Promise.resolve().then(load);},[load]);
  const reviewer=role!=='employee';
  const count=(...states:string[])=>data?.recent.statusTotals.filter(total=>states.includes(total.state)).reduce((sum,total)=>sum+total.count,0)??0;
  const mine=data?.drafts.reports.filter(report=>report.owner_id===memberId)??[];
  const metrics=[
    {label:'Waiting for you',value:data?.recent.waitingForMeCount,href:'/claims?queue=mine',icon:Clock,tone:'attention'},
    {label:'Drafts',value:count('draft'),href:'/claims?status=draft',icon:FilePen,tone:'work'},
    {label:'In review',value:count('submitted','manager_review','finance_review'),href:'/claims?queue=all',icon:Hourglass,tone:'status'},
    {label:'Approved',value:count('approved'),href:'/claims?status=approved',icon:CircleCheck,tone:'complete'},
  ];
  return <>
    <PageHeading title={`Hello, ${name}`} description={reviewer?'Reports waiting for your review, and your own expenses.':'Your expense reports and where they are in review.'}>
      <Button type="button" onClick={()=>openForm('report')}><Plus aria-hidden="true"/>New report</Button>
    </PageHeading>
    <NewReportForm create={async title=>{
      try {const result=await claimsApi(company,memberId,'',{action:'create',title});leaveForm();go(`/claims?id=${encodeURIComponent(result.id)}`);return '';}
      catch(problem) {return (problem as Error).message;}
    }}/>
    {error&&<div className="mb-4 flex flex-wrap items-center gap-3"><Notice message={error} className="flex-1"/><Button type="button" variant="outline" onClick={()=>void load()}>Try again</Button></div>}
    <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">{metrics.map(metric=>
      <AppLink key={metric.label} href={metric.href} className="rounded-[14px]"><Card data-stat="" className="gap-2 p-5 transition-colors duration-150 hover:bg-secondary max-sm:p-4">
        <span className="flex items-center justify-between gap-2 text-sm text-muted-foreground">{metric.label}<metric.icon size={16} data-widget-icon={metric.tone} aria-hidden="true"/></span>
        {data?<strong className="text-2xl leading-8 font-semibold tracking-tight tabular-nums">{metric.value}</strong>:<Shimmer className="h-8 w-10 rounded-md"/>}
      </Card></AppLink>)}</div>
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {(reviewer||Boolean(data?.queue.reports.length))&&<Card>
        <PanelHeading title={<span className="flex items-center gap-2"><Clock size={16} data-widget-icon="attention" aria-hidden="true"/>Waiting for you</span>}/>
        <ReportTable label="Waiting for you" reports={data?.queue.reports} empty={<EmptyState compact icon={Inbox} title="Nothing is waiting for you">Reports that need your decision show up here.</EmptyState>}/>
      </Card>}
      {mine.length>0&&<Card>
        <PanelHeading title={<span className="flex items-center gap-2"><FilePen size={16} data-widget-icon="work" aria-hidden="true"/>Your drafts</span>}/>
        <ReportTable label="Your drafts" reports={mine.slice(0,6) as Report[]}/>
      </Card>}
      <Card>
        <PanelHeading title={<span className="flex items-center gap-2"><ReceiptText size={16} data-widget-icon="status" aria-hidden="true"/>Recent reports</span>}><Button asChild variant="link"><AppLink href="/claims?queue=all">Open expense reports</AppLink></Button></PanelHeading>
        <ReportTable label="Recent reports" reports={data?.recent.reports} empty={<EmptyState compact icon={ReceiptText} title="No reports yet">Start with New report, then add your expenses and receipts.</EmptyState>}/>
      </Card>
    </div>
  </>;
}
