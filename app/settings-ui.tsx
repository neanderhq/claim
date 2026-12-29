'use client';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Mail, MoreHorizontal, Plus } from 'lucide-react';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../components/ui/dropdown-menu';
import { PanelHeading } from '../components/house/app-shell';
import { avatarInitials, avatarStyle } from '../components/house/initials-avatar';
import { PanelEnter, PendingLabel, Shimmer } from '../components/house/motion';
import { api } from './api-client';
import { NoCompany } from './home';
import { CheckField, Confirm, EmptyState, Field, formatDay, NativeSelect, Notice, roleLabel, SelectField, stateLabel, TextField, useLast } from './parts';
import { SettingsFrame, settingsSections, type SettingsSection } from './settings-parts';
import { useWorkspace } from './workspace';

type Person = { id:string; name:string; email:string; role:string; active:boolean; version:number };
type Named = { id:string; name:string; active:boolean; threshold_minor?:string|null };
type Invitation = { id:string; email:string; role:string; expires_at:string; accepted_at:string|null; revoked_at:string|null };
type Settings = { deliveries?:{id:string;status:string;attempts:number;last_error:string|null;retryable:boolean}[]; role:string; company:{ id:string; name:string; currency:string; version:number; receipt_threshold_minor:string }; people?:Person[]; teams?:Named[]; categories?:Named[]; costCenters?:Named[]; assignments?:{ team_id:string; member_id:string; manager:boolean }[]; invitations?:Invitation[]; emailDelivery?:{ configured:boolean; pending:string; retrying:string }; inactiveDrafts?:{id:string;title:string;owner:string;receipts:number}[] };
type Send=(body:Record<string,unknown>)=>Promise<string>;

const roles=['admin','finance','manager','employee'].map(value=>({value,label:roleLabel(value)}));
const values=(form:HTMLFormElement)=>Object.fromEntries(new FormData(form).entries());

/** A short form in a dialog. What went wrong is said in the dialog; a saved form closes it. */
function FormDialog({open,onClose,title,description,action,submit,children}:{open:boolean;onClose:()=>void;title:string;description:string;action:string;submit:(data:Record<string,FormDataEntryValue>)=>Promise<string>;children:ReactNode}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function send(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data=values(event.currentTarget);
    setBusy(true);setError('');
    const problem=await submit(data);
    setBusy(false);
    if(problem)setError(problem);else onClose();
  }
  return <Dialog open={open} onOpenChange={next=>{if(!next&&!busy){setError('');onClose();}}}><DialogContent>
    <form method="post" onSubmit={send} className="grid gap-5">
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
      <div className="grid gap-4">{children}</div>
      <Notice message={error}/>
      <DialogFooter><DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancel</Button></DialogClose><Button type="submit" disabled={busy}><PendingLabel busy={busy} label={action} pending="Saving…"/></Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
function Loading() {
  return <Card aria-busy="true"><span role="status" className="sr-only">Loading settings…</span><PanelHeading title={<Shimmer className="h-6 w-40 rounded"/>} description={<Shimmer className="h-5 w-64 max-w-full rounded"/>}/><ul data-panel-list="">{[0,1,2].map(row=><li key={row}><Shimmer className="h-5 w-48 rounded"/></li>)}</ul></Card>;
}
function RowMenu({label,children}:{label:string;children:ReactNode}) {
  return <DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={label}><MoreHorizontal aria-hidden="true"/></Button></DropdownMenuTrigger><DropdownMenuContent align="end">{children}</DropdownMenuContent></DropdownMenu>;
}

export function SettingsScreen() {
  const {selected,membership,load:loadWorkspace}=useWorkspace(),params=useSearchParams();
  const [settings,setSettings]=useState<Settings|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const sequence=useRef(0),heading=useRef<HTMLHeadingElement>(null);
  const asked=params.get('section')??'';
  const [hash]=useState(()=>typeof window==='undefined'?'':window.location.hash.slice(1));
  const section=(settingsSections.find(([id])=>id===(asked||hash))?.[0]??'policy') as SettingsSection;
  // A message belongs to the section it came from.
  const [shown,setShown]=useState(section);
  if(shown!==section){setShown(section);setNotice('');}
  useEffect(()=>{
    if(selected&&sessionStorage.getItem('claim-focus-company-settings')===selected){
      sessionStorage.removeItem('claim-focus-company-settings');
      heading.current?.focus();
    }
  },[selected]);
  const refresh=useCallback(async()=>{
    const current=++sequence.current;
    if(!selected)return;
    try{const result=await api('/api/settings',undefined,selected);if(current===sequence.current)setSettings(result);}
    catch(error){if(current===sequence.current)setNotice((error as Error).message);}
  },[selected]);
  useEffect(()=>{void Promise.resolve().then(refresh);},[refresh]);
  /** Sends one change. Returns what went wrong, or nothing. */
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
  const ready=settings?.company.id===selected?settings:null;
  const admin=(ready?.role??membership.role)==='admin';
  const current=admin?section:'policy';
  return <SettingsFrame current={current} admin={admin} headingRef={heading}>
    <Notice message={notice} className="mb-4"/>
    <PanelEnter order={settingsSections.findIndex(([id])=>id===current)}>
      {!ready?(notice&&!busy?<Button type="button" variant="outline" onClick={()=>{setNotice('');void refresh();}}>Try again</Button>:<Loading/>)
        :current==='policy'?<Policy settings={ready} act={act} busy={busy}/>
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
function Policy({settings,act,busy}:{settings:Settings;act:Act;busy:boolean}) {
  const {company,role}=settings;
  return <Card className="claim-card"><PanelHeading title="Company policy" description="Currency changes apply to future reports."/>
    {role==='admin'?<form key={`${company.id}-${company.version}`} method="post" onSubmit={event=>{event.preventDefault();void act({...values(event.currentTarget),action:'policy',version:company.version});}} className="grid gap-4 border-t border-(--edge) px-6 py-5">
      <TextField name="name" label="Company name" required defaultValue={company.name} maxLength={120}/>
      <div className="claim-form"><Field label="Company currency"><NativeSelect name="currency" defaultValue={company.currency}>{Intl.supportedValuesOf('currency').map(code=><option key={code}>{code}</option>)}</NativeSelect></Field>
        <TextField name="receiptThresholdMinor" label="Receipt threshold (minor units)" required inputMode="numeric" defaultValue={company.receipt_threshold_minor} pattern="[0-9]{1,15}" hint="Example: EUR 10.00 = 1000. An expense of this amount or more needs a receipt."/></div>
      <Button type="submit" disabled={busy} className="justify-self-end"><PendingLabel busy={busy} label="Save policy" pending="Saving…"/></Button>
    </form>:<dl className="grid gap-3 border-t border-(--edge) px-6 py-5 text-sm sm:grid-cols-[12rem_1fr]">{[['Company',company.name],['Currency',company.currency],['Receipt threshold',`${company.receipt_threshold_minor} minor units`],['Your role',roleLabel(role)]].map(([label,value])=><div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="[overflow-wrap:anywhere] max-sm:-mt-2">{value}</dd></div>)}</dl>}
  </Card>;
}

function Names({action,title,one,description,items,send,act,busy}:{action:string;title:string;one:string;description:string;items?:Named[];send:Send;act:Act;busy:boolean}) {
  const [editing,setEditing]=useState<Named|'new'|null>(null),target=useLast(editing);
  const item=target&&target!=='new'?target:null;
  return <Card><PanelHeading title={title} description={description}><Button type="button" onClick={()=>setEditing('new')}><Plus aria-hidden="true"/>Add {one}</Button></PanelHeading>
    {items?.length?<ul data-panel-list="">{items.map(row=><li key={row.id}><span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{row.name}</span>{!row.active&&<Badge>Inactive</Badge>}
      <RowMenu label={`More for ${row.name}`}><DropdownMenuItem onSelect={()=>setEditing(row)}>Rename</DropdownMenuItem><DropdownMenuItem disabled={busy} onSelect={()=>void act({action,id:row.id,name:row.name,active:!row.active})}>{row.active?'Deactivate':'Restore'}</DropdownMenuItem></RowMenu></li>)}</ul>
      :<EmptyState compact title={`No ${title.toLowerCase()} yet`}>Add the first {one} to use it on this company’s reports.</EmptyState>}
    <FormDialog key={item?.id??'new'} open={editing!==null} onClose={()=>setEditing(null)} title={item?`Rename ${one}`:`New ${one}`} description={item?'Reports that use it show the new name.':description} action={item?'Rename':'Add'}
      submit={data=>send({...data,action,...(item?{id:item.id,active:item.active}:{})})}>
      <TextField name="name" label={item?'Name':`New ${one}`} required maxLength={120} defaultValue={item?.name}/>
    </FormDialog>
  </Card>;
}

function Thresholds({items,send,currency}:{items?:Named[];send:Send;currency:string}) {
  const [editing,setEditing]=useState<Named|null>(null),item=useLast(editing);
  if(!items?.length)return null;
  return <Card><PanelHeading title="Category review thresholds" description="Expenses above the limit need a review reason."/>
    <ul data-panel-list="">{items.map(row=><li key={row.id}><span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{row.name}</span><span className="text-muted-foreground tabular-nums">{row.threshold_minor?`${row.threshold_minor} minor units`:'No limit'}</span>
      <Button type="button" size="sm" variant="outline" aria-label={`Change threshold for ${row.name}`} onClick={()=>setEditing(row)}>Change</Button></li>)}</ul>
    <FormDialog key={item?.id} open={editing!==null} onClose={()=>setEditing(null)} title={`${item?.name??''} threshold`} description={`An amount in ${currency} minor units. Leave it blank for no limit.`} action="Save threshold" submit={data=>send({...data,action:'categoryThreshold',id:item?.id})}>
      <TextField name="thresholdMinor" label={`${item?.name??''} threshold (blank: no limit)`} inputMode="numeric" defaultValue={item?.threshold_minor||''} pattern="[0-9]{0,15}"/>
    </FormDialog>
  </Card>;
}

function Assignments({settings,send,act,busy}:{settings:Settings;send:Send;act:Act;busy:boolean}) {
  const [adding,setAdding]=useState(false);
  const person=(id:string)=>settings.people?.find(p=>p.id===id)?.name??'Former member',team=(id:string)=>settings.teams?.find(t=>t.id===id)?.name??'Removed team';
  return <Card><PanelHeading title="Team assignments" description="Who belongs to which team, and who manages it."><Button type="button" onClick={()=>setAdding(true)}><Plus aria-hidden="true"/>Assign a person</Button></PanelHeading>
    {settings.assignments?.length?<ul data-panel-list="">{settings.assignments.map(row=><li key={`${row.team_id}-${row.member_id}`}><span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="block font-medium">{person(row.member_id)}</span><span className="block text-xs text-muted-foreground">{team(row.team_id)}</span></span>{row.manager&&<Badge tone="info">Manager</Badge>}
      <Confirm trigger={<Button type="button" size="sm" variant="outline" disabled={busy}>Remove</Button>} title={`Remove ${person(row.member_id)} from ${team(row.team_id)}?`} description="They stay in the company. You can assign them again." action="Remove" onConfirm={()=>void act({action:'assignment',teamId:row.team_id,memberId:row.member_id,manager:false,remove:true})}/></li>)}</ul>
      :<EmptyState compact title="No one is in a team yet">Assign people so their manager reviews their reports.</EmptyState>}
    <FormDialog open={adding} onClose={()=>setAdding(false)} title="Assign a person" description="Managing a team needs the manager or admin role." action="Save assignment" submit={data=>send({action:'assignment',...data,manager:data.manager==='on'})}>
      <SelectField name="teamId" label="Team" required placeholder="Choose a team" options={settings.teams?.filter(t=>t.active).map(t=>({value:t.id,label:t.name}))??[]}/>
      <SelectField name="memberId" label="Person" required placeholder="Choose a person" options={settings.people?.filter(p=>p.active).map(p=>({value:p.id,label:`${p.name} (${roleLabel(p.role)})`}))??[]}/>
      <CheckField name="manager" label="Manages this team"/>
    </FormDialog>
  </Card>;
}

function People({people,send}:{people?:Person[];send:Send}) {
  const [editing,setEditing]=useState<Person|null>(null),person=useLast(editing);
  return <Card><PanelHeading title="People & permissions" description="At least one administrator always stays active. Changes take effect immediately."/>
    <ul data-panel-list="">{people?.map(row=><li key={row.id}><span data-avatar="small" aria-hidden="true" style={avatarStyle(row.id,row.name)}>{avatarInitials(row.name)}</span>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="block font-medium">{row.name}</span><span className="block text-xs text-muted-foreground">{row.email}</span></span>
      {!row.active&&<Badge>Inactive</Badge>}<span className="text-muted-foreground max-sm:hidden">{roleLabel(row.role)}</span>
      <Button type="button" size="sm" variant="outline" aria-label={`Edit ${row.name}`} onClick={()=>setEditing(row)}>Edit</Button></li>)}</ul>
    <FormDialog key={person?`${person.id}-${person.version}`:''} open={editing!==null} onClose={()=>setEditing(null)} title={person?.name??''} description={person?.email??''} action="Update member" submit={data=>send({action:'member',id:person?.id,version:person?.version,role:data.role,active:data.active==='on'})}>
      <SelectField name="role" label="Role" defaultValue={person?.role} options={roles}/><CheckField name="active" label="Active" defaultChecked={person?.active}/>
    </FormDialog>
  </Card>;
}

function Invitations({settings,send,act,busy}:{settings:Settings;send:Send;act:Act;busy:boolean}) {
  const [inviting,setInviting]=useState(false),delivery=settings.emailDelivery,teams=settings.teams?.filter(t=>t.active)??[];
  return <Card id="invitations"><PanelHeading title="Invitations" description="They expire in seven days. The recipient must verify their email."><Button type="button" onClick={()=>setInviting(true)}><Plus aria-hidden="true"/>Invite a colleague</Button></PanelHeading>
    {delivery&&<p className="px-6 pb-4 text-sm text-muted-foreground">{delivery.configured?`Email queue: ${delivery.pending} pending, ${delivery.retrying} retrying. Neander checks queued deliveries regularly.`:'Neander email is not available yet. Invitations stay queued.'}</p>}
    {settings.invitations?.length?<ul data-panel-list="">{settings.invitations.map(row=>{const open=!row.accepted_at&&!row.revoked_at;return <li key={row.id}><span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="block font-medium">{row.email}</span><span className="block text-xs text-muted-foreground">{roleLabel(row.role)}{open&&` · Expires ${formatDay(row.expires_at)}`}</span></span>
      <Badge tone={row.accepted_at?'success':open?'info':'neutral'}>{row.accepted_at?'Accepted':row.revoked_at?'Revoked':'Open'}</Badge>
      {open&&<Confirm trigger={<Button type="button" size="sm" variant="outline" disabled={busy}>Revoke</Button>} title="Revoke this invitation?" description={`The link sent to ${row.email} stops working.`} action="Revoke invitation" onConfirm={()=>void act({action:'revokeInvitation',id:row.id})}/>}</li>;})}</ul>
      :<EmptyState compact icon={Mail} title="No invitations yet">Invite the people who submit or review expenses.</EmptyState>}
    <FormDialog open={inviting} onClose={()=>setInviting(false)} title="Invite a colleague" description="A new invitation revokes older open ones for the same address." action="Queue invitation" submit={data=>send({...data,teamId:data.teamId==='none'?'':data.teamId??'',action:'invite'})}>
      <TextField name="email" label="Email address" type="email" required/>
      <SelectField name="role" label="Role" defaultValue="employee" options={roles}/>
      <SelectField name="teamId" label="Team (optional)" defaultValue="none" options={[{value:'none',label:'No team'},...teams.map(t=>({value:t.id,label:t.name}))]}/>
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
