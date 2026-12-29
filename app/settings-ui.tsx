'use client';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Mail, MoreHorizontal, Plus } from 'lucide-react';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../components/ui/dropdown-menu';
import { PanelHeading } from '../components/house/app-shell';
import { avatarInitials, avatarStyle } from '../components/house/initials-avatar';
import { PanelEnter, PendingLabel, Shimmer } from '../components/house/motion';
import { api, ApiError } from './api-client';
import { FormDialog, openForm, useOpenForm } from './form-dialog';
import { NoCompany } from './home';
import { keep, recall } from './kept';
import { CheckField, chosen, Confirm, currencies, EmptyState, formatDay, MoneyField, none, Notice, roleLabel, SelectField, stateLabel, TextField, Toast, typedMinor, useLast } from './parts';
import { keys } from './preload';
import { Recovery } from './recovery-ui';
import { SettingsFrame, settingsSections, type SettingsSection } from './settings-parts';
import { money } from './report-parts';
import { useWorkspace } from './workspace';

type Person = { id:string; name:string; email:string; role:string; active:boolean; version:number };
type Named = { id:string; name:string; active:boolean; threshold_minor?:string|null };
type Invitation = { id:string; email:string; role:string; expires_at:string; accepted_at:string|null; revoked_at:string|null };
type Settings = { deliveries?:{id:string;status:string;attempts:number;last_error:string|null;retryable:boolean}[]; role:string; company:{ id:string; name:string; currency:string; version:number; receipt_threshold_minor:string }; people?:Person[]; teams?:Named[]; categories?:Named[]; costCenters?:Named[]; assignments?:{ team_id:string; member_id:string; manager:boolean }[]; invitations?:Invitation[]; emailDelivery?:{ configured:boolean; pending:string; retrying:string }; inactiveDrafts?:{id:string;title:string;owner:string;receipts:number}[] };
type Send=(body:Record<string,unknown>)=>Promise<string>;

const roles=['admin','finance','manager','employee'].map(value=>({value,label:roleLabel(value)}));
const values=(form:HTMLFormElement)=>Object.fromEntries(new FormData(form).entries());
// Which record a form in the address is about, such as "edit-<id>".
const subject=(form:string|null,kind:string)=>form?.startsWith(kind+'-')?form.slice(kind.length+1):null;

function Loading() {
  return <Card aria-busy="true"><span role="status" className="sr-only">Loading settings…</span><PanelHeading title={<Shimmer className="h-6 w-40 rounded"/>} description={<Shimmer className="h-5 w-64 max-w-full rounded"/>}/><ul data-panel-list="">{[0,1,2].map(row=><li key={row}><Shimmer className="h-5 w-48 rounded"/></li>)}</ul></Card>;
}
function RowMenu({label,children}:{label:string;children:ReactNode}) {
  return <DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={label}><MoreHorizontal aria-hidden="true"/></Button></DropdownMenuTrigger><DropdownMenuContent align="end">{children}</DropdownMenuContent></DropdownMenu>;
}

export function SettingsScreen({start='policy'}:{start?:SettingsSection}) {
  const {selected,membership,load:loadWorkspace}=useWorkspace(),params=useSearchParams();
  const [settings,setSettings]=useState<Settings|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const sequence=useRef(0),heading=useRef<HTMLHeadingElement>(null);
  const asked=params.get('section')??'';
  const [hash]=useState(()=>typeof window==='undefined'?'':window.location.hash.slice(1));
  const section=(settingsSections.find(([id])=>id===(asked||hash))?.[0]??start) as SettingsSection;
  // A message belongs to the section it came from.
  const [shown,setShown]=useState(section);
  if(shown!==section){setShown(section);setNotice('');}
  useEffect(()=>{
    if(selected&&sessionStorage.getItem('claim-focus-company-settings')===selected){
      sessionStorage.removeItem('claim-focus-company-settings');
      heading.current?.focus();
    }
  },[selected]);
  const memberId=membership?.id;
  const refresh=useCallback(async()=>{
    const current=++sequence.current;
    if(!selected||!memberId)return;
    try{const result=await api('/api/settings',undefined,selected);if(current===sequence.current){keep(keys.settings(memberId),result);setSettings(result);}}
    catch(error){
      if(current!==sequence.current)return;
      setNotice((error as Error).message);
      if(error instanceof ApiError&&[401,403].includes(error.status))void loadWorkspace(undefined,true);
    }
  },[selected,memberId,loadWorkspace]);
  useEffect(()=>{void Promise.resolve().then(refresh);},[refresh]);
  /** Sends one change. Returns what went wrong, or nothing. */
  const good=!notice||notice==='Saved.'||notice.startsWith('Removed ');
  useEffect(()=>{
    if(!notice||!good)return;
    const timer=setTimeout(()=>setNotice(''),6000);
    return()=>clearTimeout(timer);
  },[notice,good]);
  const send:Send=async body=>{
    setBusy(true);setNotice('');
    try {
      const result=await api('/api/settings',body,selected);
      const reclaimed=result.reclaimed as {receipts:number}|undefined;
      setNotice(reclaimed?(reclaimed.receipts===1?'Removed one unused receipt.':`Removed ${reclaimed.receipts} unused receipts.`):'Saved.');
      await refresh();
      if(body.action==='policy')await loadWorkspace();
      return '';
    } catch(error) {return (error as Error).message;}
    finally{setBusy(false);}
  };
  const act=async(body:Record<string,unknown>)=>{const problem=await send(body);if(problem)setNotice(problem);};
  if(!selected||!membership)return <NoCompany/>;
  const known=settings?.company.id===selected?settings:recall<Settings>(keys.settings(membership.id));
  const ready=known??null;
  const admin=(ready?.role??membership.role)==='admin';
  const current=admin?section:'policy';
  return <SettingsFrame current={current} admin={admin} headingRef={heading}>
    {notice&&<Toast id="settings-notice" message={notice} good={good} close={()=>setNotice('')}/>}
    <PanelEnter order={settingsSections.findIndex(([id])=>id===current)}>
      {current==='recovery'?<Recovery company={selected}/>:!ready?(notice&&!busy?<Button type="button" variant="outline" onClick={()=>{setNotice('');void refresh();}}>Try again</Button>:<Loading/>)
        :current==='policy'?<Policy key={`${ready.company.id}-${ready.company.version}`} settings={ready} send={send} busy={busy}/>
        :current==='categories'?<div className="grid grid-cols-[minmax(0,1fr)] gap-4"><Names action="category" title="Categories" one="category" description="Employees choose one for each expense." items={ready.categories} send={send} act={act} busy={busy}/><Thresholds items={ready.categories?.filter(item=>item.active)} send={send} currency={ready.company.currency}/></div>
        :current==='cost-centers'?<Names action="costCenter" title="Cost centers" one="cost center" description="Optional on each expense, for your accounts." items={ready.costCenters} send={send} act={act} busy={busy}/>
        :current==='teams'?<Names action="team" title="Teams" one="team" description="A team’s manager reviews its reports first." items={ready.teams} send={send} act={act} busy={busy}/>
        :current==='assignments'?<Assignments settings={ready} send={send} act={act} busy={busy}/>
        :current==='people'?<People people={ready.people} send={send}/>
        :current==='invitations'?<Invitations settings={ready} send={send} act={act} busy={busy}/>
        :current==='email'?<Deliveries settings={ready} act={act} busy={busy}/>
        :<Storage settings={ready} act={act} busy={busy}/>}
    </PanelEnter>
  </SettingsFrame>;
}

type Act=(body:Record<string,unknown>)=>Promise<void>;
function Policy({settings,send,busy}:{settings:Settings;send:Send;busy:boolean}) {
  const {company,role}=settings,[currency,setCurrency]=useState(company.currency),[problem,setProblem]=useState('');
  async function save(form:HTMLFormElement) {
    const {receiptThreshold,...rest}=values(form);
    let receiptThresholdMinor:string;
    try {receiptThresholdMinor=typedMinor(receiptThreshold,currency);}catch(error){setProblem((error as Error).message);return;}
    setProblem(await send({...rest,receiptThresholdMinor,action:'policy',version:company.version}));
  }
  return <Card className="claim-card"><PanelHeading title="Company policy" description="Currency changes apply to future reports."/>
    {role==='admin'?<form method="post" onSubmit={event=>{event.preventDefault();void save(event.currentTarget);}} className="grid gap-4 px-6 pt-1 pb-5">
      <TextField name="name" label="Company name" required defaultValue={company.name} maxLength={120}/>
      <div className="claim-form"><SelectField name="currency" label="Company currency" value={currency} onValueChange={setCurrency} options={currencies}/>
        <MoneyField name="receiptThreshold" label="Receipt threshold" required minor={company.receipt_threshold_minor} currency={currency} hint="An expense of this amount or more needs a receipt. With 0, every expense needs one."/></div>
      <Notice message={problem}/>
      <Button type="submit" disabled={busy} className="justify-self-end"><PendingLabel busy={busy} label="Save policy" pending="Saving…"/></Button>
    </form>:<dl className="grid gap-3 px-6 pt-1 pb-5 text-sm sm:grid-cols-[12rem_1fr]">{[['Company',company.name],['Currency',company.currency],['Receipt threshold',money(company.receipt_threshold_minor,company.currency)],['Your role',roleLabel(role)]].map(([label,value])=><div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="[overflow-wrap:anywhere] max-sm:-mt-2">{value}</dd></div>)}</dl>}
  </Card>;
}

function Names({action,title,one,description,items,send,act,busy}:{action:string;title:string;one:string;description:string;items?:Named[];send:Send;act:Act;busy:boolean}) {
  const form=useOpenForm(),item=useLast(items?.find(row=>row.id===subject(form,'rename'))??null);
  return <Card><PanelHeading title={title} description={description}><Button type="button" onClick={()=>openForm('new')}><Plus aria-hidden="true"/>Add {one}</Button></PanelHeading>
    {items?.length?<ul data-panel-list="">{items.map(row=><li key={row.id}><span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{row.name}</span>{!row.active&&<Badge>Inactive</Badge>}
      <RowMenu label={`More for ${row.name}`}><DropdownMenuItem onSelect={()=>openForm(`rename-${row.id}`)}>Rename</DropdownMenuItem><DropdownMenuItem disabled={busy} onSelect={()=>void act({action,id:row.id,name:row.name,active:!row.active})}>{row.active?'Deactivate':'Restore'}</DropdownMenuItem></RowMenu></li>)}</ul>
      :<EmptyState compact title={`No ${title.toLowerCase()} yet`}>Add the first {one} to use it on this company’s reports.</EmptyState>}
    <FormDialog form="new" title={`New ${one}`} description={description} action="Add" submit={data=>send({...data,action})}>
      <TextField name="name" label={`New ${one}`} required maxLength={120}/>
    </FormDialog>
    {item&&<FormDialog key={item.id} form={`rename-${item.id}`} title={`Rename ${one}`} description="Reports that use it show the new name." action="Rename" submit={data=>send({...data,action,id:item.id,active:item.active})}>
      <TextField name="name" label="Name" required maxLength={120} defaultValue={item.name}/>
    </FormDialog>}
  </Card>;
}

function Thresholds({items,send,currency}:{items?:Named[];send:Send;currency:string}) {
  const form=useOpenForm(),item=useLast(items?.find(row=>row.id===subject(form,'threshold'))??null);
  if(!items?.length)return null;
  return <Card><PanelHeading title="Category review thresholds" description="Expenses above the limit need a review reason."/>
    <ul data-panel-list="">{items.map(row=><li key={row.id}><span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{row.name}</span><span className="text-muted-foreground tabular-nums">{row.threshold_minor?money(row.threshold_minor,currency):'No limit'}</span>
      <Button type="button" size="sm" variant="outline" aria-label={`Change threshold for ${row.name}`} onClick={()=>openForm(`threshold-${row.id}`)}>Change</Button></li>)}</ul>
    {item&&<FormDialog key={item.id} form={`threshold-${item.id}`} title={`${item.name} threshold`} description="An expense above this amount needs a reason from a reviewer. Leave it blank for no limit." action="Save threshold" submit={async data=>{
      let thresholdMinor='';
      try {if(String(data.threshold).trim())thresholdMinor=typedMinor(data.threshold,currency);}catch(error){return (error as Error).message;}
      return send({thresholdMinor,action:'categoryThreshold',id:item.id});
    }}>
      <MoneyField name="threshold" label="Limit" minor={item.threshold_minor??null} currency={currency}/>
    </FormDialog>}
  </Card>;
}

function Assignments({settings,send,act,busy}:{settings:Settings;send:Send;act:Act;busy:boolean}) {
  const person=(id:string)=>settings.people?.find(p=>p.id===id)?.name??'Former member',team=(id:string)=>settings.teams?.find(t=>t.id===id)?.name??'Removed team';
  return <Card><PanelHeading title="Team assignments" description="Who belongs to which team, and who manages it."><Button type="button" onClick={()=>openForm('assign')}><Plus aria-hidden="true"/>Assign a person</Button></PanelHeading>
    {settings.assignments?.length?<ul data-panel-list="">{settings.assignments.map(row=><li key={`${row.team_id}-${row.member_id}`}><span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="block font-medium">{person(row.member_id)}</span><span className="block text-xs text-muted-foreground">{team(row.team_id)}</span></span>{row.manager&&<Badge tone="info">Manager</Badge>}
      <Confirm trigger={<Button type="button" size="sm" variant="outline" disabled={busy}>Remove</Button>} title={`Remove ${person(row.member_id)} from ${team(row.team_id)}?`} description="They stay in the company. You can assign them again." action="Remove" onConfirm={()=>void act({action:'assignment',teamId:row.team_id,memberId:row.member_id,manager:false,remove:true})}/></li>)}</ul>
      :<EmptyState compact title="No one is in a team yet">Assign people so their manager reviews their reports.</EmptyState>}
    <FormDialog form="assign" title="Assign a person" description="Managing a team needs the manager or admin role." action="Save assignment" submit={data=>send({action:'assignment',...data,manager:data.manager==='on'})}>
      <SelectField name="teamId" label="Team" required placeholder="Choose a team" options={settings.teams?.filter(t=>t.active).map(t=>({value:t.id,label:t.name}))??[]}/>
      <SelectField name="memberId" label="Person" required placeholder="Choose a person" options={settings.people?.filter(p=>p.active).map(p=>({value:p.id,label:`${p.name} (${roleLabel(p.role)})`}))??[]}/>
      <CheckField name="manager" label="Manages this team"/>
    </FormDialog>
  </Card>;
}

function People({people,send}:{people?:Person[];send:Send}) {
  const form=useOpenForm(),person=useLast(people?.find(row=>row.id===subject(form,'member'))??null);
  return <Card><PanelHeading title="People & permissions" description="At least one administrator always stays active. Changes take effect immediately."/>
    <ul data-panel-list="">{people?.map(row=><li key={row.id}><span data-avatar="small" aria-hidden="true" style={avatarStyle(row.id,row.name)}>{avatarInitials(row.name)}</span>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="block font-medium">{row.name}</span><span className="block text-xs text-muted-foreground">{row.email}</span></span>
      {!row.active&&<Badge>Inactive</Badge>}<span className="text-muted-foreground max-sm:hidden">{roleLabel(row.role)}</span>
      <Button type="button" size="sm" variant="outline" aria-label={`Edit ${row.name}`} onClick={()=>openForm(`member-${row.id}`)}>Edit</Button></li>)}</ul>
    {person&&<FormDialog key={person.id} form={`member-${person.id}`} title={person.name} description={person.email} action="Update member" submit={data=>send({action:'member',id:person.id,version:person.version,role:data.role,active:data.active==='on'})}>
      <SelectField name="role" label="Role" defaultValue={person.role} options={roles}/><div><CheckField name="active" label="Active" defaultChecked={person.active}/><p className="mt-1 text-xs text-muted-foreground">Without this they cannot sign in here. Reviews that wait for them go to an administrator, and they keep their teams.</p></div>
    </FormDialog>}
  </Card>;
}

function Invitations({settings,send,act,busy}:{settings:Settings;send:Send;act:Act;busy:boolean}) {
  const delivery=settings.emailDelivery,teams=settings.teams?.filter(t=>t.active)??[];
  return <Card id="invitations"><PanelHeading title="Invitations" description="They expire in seven days. The recipient must verify their email."><Button type="button" onClick={()=>openForm('invite')}><Plus aria-hidden="true"/>Invite a colleague</Button></PanelHeading>
    {delivery&&<p className="px-6 pb-4 text-sm text-muted-foreground">{delivery.configured?`Email queue: ${delivery.pending} pending, ${delivery.retrying} retrying. Neander checks queued deliveries regularly.`:'Neander email is not available yet. Invitations stay queued.'}</p>}
    {settings.invitations?.length?<ul data-panel-list="">{settings.invitations.map(row=>{const open=!row.accepted_at&&!row.revoked_at;return <li key={row.id}><span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="block font-medium">{row.email}</span><span className="block text-xs text-muted-foreground">{roleLabel(row.role)}{open&&` · Expires ${formatDay(row.expires_at)}`}</span></span>
      <Badge tone={row.accepted_at?'success':open?'info':'neutral'}>{row.accepted_at?'Accepted':row.revoked_at?'Revoked':'Open'}</Badge>
      {open&&<Confirm trigger={<Button type="button" size="sm" variant="outline" disabled={busy}>Revoke</Button>} title="Revoke this invitation?" description={`The link sent to ${row.email} stops working.`} action="Revoke invitation" onConfirm={()=>void act({action:'revokeInvitation',id:row.id})}/>}</li>;})}</ul>
      :<EmptyState compact icon={Mail} title="No invitations yet">Invite the people who submit or review expenses.</EmptyState>}
    <FormDialog form="invite" title="Invite a colleague" description="A new invitation revokes older open ones for the same address." action="Queue invitation" submit={data=>send({...data,teamId:chosen(data.teamId)??'',action:'invite'})}>
      <TextField name="email" label="Email address" type="email" required/>
      <SelectField name="role" label="Role" defaultValue="employee" options={roles}/>
      <SelectField name="teamId" label="Team (optional)" defaultValue={none} options={[{value:none,label:'No team'},...teams.map(t=>({value:t.id,label:t.name}))]}/>
    </FormDialog>
  </Card>;
}

function Deliveries({settings,act,busy}:{settings:Settings;act:Act;busy:boolean}) {
  return <Card><PanelHeading title="Email delivery" description="Accepted by the provider does not confirm inbox delivery. A retry may produce two copies."/>
    {settings.deliveries?.length?<ul data-panel-list="">{settings.deliveries.map(job=><li key={job.id}><span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="block font-medium">{stateLabel(job.status)}</span><span className="block text-xs text-muted-foreground">{job.attempts}/5 queue requests{job.last_error&&` · ${job.last_error}`}</span></span>
      {job.retryable&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>void act({action:'retryDelivery',id:job.id})}>Retry delivery</Button>}</li>)}</ul>
      :<EmptyState compact icon={Mail} title="No company email jobs yet">Invitations and review messages show up here.</EmptyState>}
  </Card>;
}

function Storage({settings,act,busy}:{settings:Settings;act:Act;busy:boolean}) {
  const [draft,setDraft]=useState<string|null>(null),chosen=settings.inactiveDrafts?.find(item=>item.id===draft),shown=useLast(chosen??null);
  return <Card><PanelHeading title="Receipt storage" description="Receipts used as evidence for a saved value or submitted revision are always kept."/>
    <ul data-panel-list=""><li className="flex-wrap"><span className="min-w-0 flex-[1_1_16rem]"><span className="block font-medium">Removed expenses</span><span className="block text-xs text-muted-foreground">Unused receipts from removed expenses, including in submitted and archived reports.</span></span>
      <Confirm trigger={<Button type="button" size="sm" variant="outline" disabled={busy}>Remove unused receipts</Button>} title="Permanently remove unused receipts?" description="This removes unused receipts from removed expenses in every report. It cannot be undone." action="Permanently remove unused receipts" onConfirm={()=>void act({action:'reclaimDraftReceipts',confirm:true})}/></li>
      {settings.inactiveDrafts?.map(item=><li key={item.id} className="flex-wrap"><span className="min-w-0 flex-[1_1_16rem] [overflow-wrap:anywhere]"><span className="block font-medium">{item.title}</span><span className="block text-xs text-muted-foreground">Draft of {item.owner}, who is inactive · {item.receipts} to remove</span></span>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>setDraft(item.id)}>Remove unused receipts</Button></li>)}</ul>
    <Confirm open={Boolean(chosen)} onOpenChange={open=>{if(!open)setDraft(null);}} title={`Remove unused receipts from “${shown?.title??''}”?`} description="They are removed permanently from this draft. It cannot be undone." action="Permanently remove selected receipts" onConfirm={()=>void act({action:'reclaimDraftReceipts',confirm:true,reportId:draft})}/>
  </Card>;
}
