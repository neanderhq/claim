'use client';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Mail, Plus, Tags, UserPlus, UsersRound, type LucideIcon } from 'lucide-react';
import { Badge, type Tone } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { DropdownMenuItem } from '../components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { GroupAvatar } from '../components/house/group-avatar';
import { InlineText } from '../components/house/inline-text';
import { PanelEnter } from '../components/house/motion';
import { SettingRow, SettingRows } from '../components/house/setting-row';
import { decimalAmount } from '../lib/expense-money';
import { accountPages } from './account-ui';
import { api, ApiError } from './api-client';
import { FormDialog, openForm, useOpenForm } from './form-dialog';
import { keep, recall } from './kept';
import { CheckField, chosen, Confirm, currencies, EmptyState, formatTime, money, MoneyField, none, Person, RecordTable, roleLabel, RowMenu, SelectField, stateLabel, TextField, Toast, typedMinor, useLast, When } from './parts';
import { LogoField } from './logo-field';
import { PageLoader } from './page-loader';
import { keys } from './preload';
import { Recovery } from './recovery-ui';
import { SettingsFrame, settingsLabel, settingsOrder, SettingsPart, settingsSection } from './settings-parts';
import { useWorkspace } from './workspace';

type Member = { id:string; name:string; email:string; role:string; active:boolean; version:number };
type Named = { id:string; name:string; active:boolean; threshold_minor?:string|null };
type Invitation = { id:string; email:string; role:string; expires_at:string; accepted_at:string|null; revoked_at:string|null };
type Settings = { deliveries?:{id:string;status:string;attempts:number;last_error:string|null;retryable:boolean;created_at:string}[]; role:string; company:{ id:string; name:string; currency:string; logo_version:string|null; version:number; receipt_threshold_minor:string }; people?:Member[]; teams?:Named[]; categories?:Named[]; costCenters?:Named[]; assignments?:{ team_id:string; member_id:string; manager:boolean }[]; invitations?:Invitation[]; emailDelivery?:{ configured:boolean; pending:string; retrying:string }; inactiveDrafts?:{id:string;title:string;owner:string;receipts:number}[] };
type Send=(body:Record<string,unknown>)=>Promise<string>;

const roles=['admin','finance','manager','employee'].map(value=>({value,label:roleLabel(value)}));
// Which record a form in the address is about, such as "edit-<id>".
const subject=(form:string|null,kind:string)=>form?.startsWith(kind+'-')?form.slice(kind.length+1):null;

export function SettingsScreen() {
  const {selected,membership,load:loadWorkspace,setTrail}=useWorkspace(),params=useSearchParams();
  const [settings,setSettings]=useState<Settings|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const sequence=useRef(0),heading=useRef<HTMLHeadingElement>(null);
  const asked=params.get('section')??'';
  const [hash]=useState(()=>typeof window==='undefined'?'':window.location.hash.slice(1));
  const known=settings?.company.id===selected?settings:membership?recall<Settings>(keys.settings(membership.id)):undefined;
  const ready=known??null,admin=(ready?.role??membership?.role)==='admin';
  const section=settingsSection(asked||hash,Boolean(membership),admin),label=settingsLabel(section);
  useEffect(()=>{setTrail(label);},[label,setTrail]);
  // The first page waits as a whole. After that the menu stays.
  const [framed,setFramed]=useState(false);
  if(!framed&&(ready||notice||accountPages[section]))setFramed(true);
  // A message belongs to the section it came from.
  const [shown,setShown]=useState(section);
  if(shown!==section){setShown(section);setNotice('');}
  useEffect(()=>{
    if(framed&&selected&&sessionStorage.getItem('claim-focus-company-settings')===selected){
      sessionStorage.removeItem('claim-focus-company-settings');
      heading.current?.focus();
    }
  },[selected,framed]);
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
      // First the new record, so that a next change starts from it.
      await refresh();
      if(body.action==='policy')await loadWorkspace();
      setNotice(reclaimed?(reclaimed.receipts===1?'Removed one unused receipt.':`Removed ${reclaimed.receipts} unused receipts.`):'Saved.');
      return '';
    } catch(error) {return (error as Error).message;}
    finally{setBusy(false);}
  };
  const act=async(body:Record<string,unknown>)=>{const problem=await send(body);if(problem)setNotice(problem);};
  const Own=accountPages[section],team=section==='teams'&&ready?ready.teams?.find(item=>item.id===params.get('team'))??null:null;
  const toast=notice&&<Toast id="settings-notice" message={notice} good={good} close={()=>setNotice('')}/>;
  if(!framed)return <PageLoader label="Loading settings…"/>;
  return <SettingsFrame current={section} member={Boolean(membership)} admin={admin} headingRef={heading}>
    {!team&&toast}
    <PanelEnter order={settingsOrder(section)}>
      {Own?<Own/>:!ready?(notice&&!busy?<Button type="button" variant="outline" onClick={()=>{setNotice('');void refresh();}}>Try again</Button>:<PageLoader inside label="Loading settings…"/>)
        :section==='general'?<General key={ready.company.id} settings={ready} admin={admin} send={send} reload={async()=>{await Promise.all([refresh(),loadWorkspace(undefined,true)]);}}/>
        :section==='people'?<People settings={ready} send={send} act={act} busy={busy}/>
        :section==='teams'?<Teams settings={ready} open={team} send={send} act={act} busy={busy} notice={toast}/>
        :section==='categories'?<Categories settings={ready} send={send} act={act} busy={busy}/>
        :section==='cost-centers'?<Names action="costCenter" title="Cost centers" one="cost center" description="Optional on each expense, for your accounts." icon={Tags} items={ready.costCenters} send={send} act={act} busy={busy}/>
        :section==='email'?<Deliveries settings={ready} act={act} busy={busy}/>
        :<><Recovery company={selected}/><Receipts settings={ready} act={act} busy={busy}/></>}
    </PanelEnter>
  </SettingsFrame>;
}

type Act=(body:Record<string,unknown>)=>Promise<void>;
type Part={settings:Settings;send:Send;act:Act;busy:boolean};
const quiet='max-md:hidden';
const actions=<th className="w-12 text-right!"><span className="sr-only">Actions</span></th>;
const Active=({on}:{on:boolean})=><Badge tone={on?'success':'neutral'}>{on?'Active':'Inactive'}</Badge>;

function General({settings,admin,send,reload}:{settings:Settings;admin:boolean;send:Send;reload:()=>Promise<void>}) {
  const {company}=settings,{name,currency,version,receipt_threshold_minor:threshold}=company;
  const [next,setNext]=useState(''),[problem,setProblem]=useState(''),[saved,setSaved]=useState(false);
  const save=async(change:Record<string,string>)=>send({action:'policy',name,currency,receiptThresholdMinor:threshold,version,...change});
  async function change(text:Record<string,string>) {const wrong=await save(text);if(wrong)throw new Error(wrong);}
  async function choose(value:string) {
    if(value===currency||next)return;
    setNext(value);setProblem('');setSaved(false);
    let receiptThresholdMinor='';
    // The amount stays the same number: 50.00 in the old currency becomes 50.00 in the new one.
    try {receiptThresholdMinor=typedMinor(decimalAmount(threshold,currency).replace(/\.0+$/,''),value);}
    catch {setProblem(`${value} has fewer decimals. Change the receipt threshold to a whole amount first.`);setNext('');return;}
    const wrong=await save({currency:value,receiptThresholdMinor});
    setProblem(wrong);setSaved(!wrong);setNext('');
  }
  const help={name:'Shown at the top of the side panel.',currency:'For reports you create from now on. Existing reports keep theirs.',threshold:'An expense of this amount or more needs a receipt. With 0, every expense needs one.'};
  return <SettingsPart title="General" description={admin?'What applies to everyone in this company.':'An administrator manages these settings.'}><SettingRows>
    <LogoField name={name} version={company.logo_version} company={company.id} admin={admin} saved={reload}/>
    {admin?<><InlineText id="company-name" label="Company name" help={help.name} value={name} maxLength={120} onSave={text=>change({name:text})}/>
      <SettingRow id="company-currency" label="Company currency" help={help.currency} error={problem} status={saved?'Company currency saved.':''}>
        <Select value={next||currency} disabled={Boolean(next)} onValueChange={value=>void choose(value)}><SelectTrigger aria-labelledby="company-currency-label" aria-describedby="company-currency-help" className="md:w-32"><SelectValue/></SelectTrigger>
          <SelectContent>{currencies.map(item=><SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent></Select></SettingRow>
      <InlineText id="receipt-threshold" label="Receipt threshold" help={help.threshold} value={money(threshold,currency)} maxLength={30} onSave={async text=>change({receiptThresholdMinor:typedMinor(text,currency)})}/></>
    :<><SettingRow id="company-name" label="Company name">{name}</SettingRow><SettingRow id="company-currency" label="Company currency">{currency}</SettingRow>
      <SettingRow id="receipt-threshold" label="Receipt threshold" help={help.threshold}>{money(threshold,currency)}</SettingRow></>}
  </SettingRows></SettingsPart>;
}

type NamesProps={action:string;title:string;one:string;description:string;icon:LucideIcon;items?:Named[];send:Send;act:Act;busy:boolean;
  /** Another column between the name and its status, and more in the menu. */
  extra?:{head:string;cell:(item:Named)=>ReactNode;menu:(item:Named)=>ReactNode}};
/** A list that people choose from: add, rename, and put out of use. */
function Names({action,title,one,description,icon,items,send,act,busy,extra}:NamesProps) {
  const add=<Button type="button" onClick={()=>openForm('new')}><Plus aria-hidden="true"/>Add {one}</Button>;
  return <SettingsPart title={title} description={description} action={Boolean(items?.length)&&add}>
    {items?.length?<RecordTable label={title} head={<><th>Name</th>{extra&&<th>{extra.head}</th>}<th className={quiet}>Status</th>{actions}</>}>
      {items.map(row=><tr key={row.id}><td><span className="font-medium [overflow-wrap:anywhere]">{row.name}</span>{!row.active&&<span className="mt-1.5 block md:hidden"><Active on={false}/></span>}</td>
        {extra&&<td>{extra.cell(row)}</td>}<td className={quiet}><Active on={row.active}/></td>
        <td className="text-right"><RowMenu label={`More for ${row.name}`}><DropdownMenuItem onSelect={()=>openForm(`rename-${row.id}`)}>Rename</DropdownMenuItem>{extra?.menu(row)}
          <DropdownMenuItem disabled={busy} onSelect={()=>void act({action,id:row.id,name:row.name,active:!row.active})}>{row.active?'Deactivate':'Restore'}</DropdownMenuItem></RowMenu></td></tr>)}</RecordTable>
      :<div data-panel=""><EmptyState icon={icon} title={`No ${title.toLowerCase()} yet`} action={add}>{description}</EmptyState></div>}
    <NameForms action={action} one={one} description={description} items={items} send={send}/>
  </SettingsPart>;
}
function NameForms({action,one,description,items,send}:{action:string;one:string;description:string;items?:Named[];send:Send}) {
  const form=useOpenForm(),item=useLast(items?.find(row=>row.id===subject(form,'rename'))??null);
  return <><FormDialog form="new" title={`New ${one}`} description={description} action="Add" submit={data=>send({...data,action})}>
      <TextField name="name" label={`New ${one}`} required maxLength={120}/>
    </FormDialog>
    {item&&<FormDialog key={item.id} form={`rename-${item.id}`} title={`Rename ${one}`} description="It shows the new name everywhere." action="Rename" submit={data=>send({...data,action,id:item.id,active:item.active})}>
      <TextField name="name" label="Name" required maxLength={120} defaultValue={item.name}/>
    </FormDialog>}</>;
}

function Categories({settings,send,act,busy}:Part) {
  const {categories:items,company:{currency}}=settings,form=useOpenForm(),item=useLast(items?.find(row=>row.id===subject(form,'threshold'))??null);
  return <><Names action="category" title="Categories" one="category" description="Employees choose one for each expense. Above its limit, a reviewer gives a reason." icon={Tags} items={items} send={send} act={act} busy={busy}
      extra={{head:'Limit',cell:row=>row.threshold_minor?<span className="whitespace-nowrap tabular-nums">{money(row.threshold_minor,currency)}</span>:<span className="text-muted-foreground">No limit</span>,
        menu:row=>row.active&&<DropdownMenuItem onSelect={()=>openForm(`threshold-${row.id}`)}>Change limit</DropdownMenuItem>}}/>
    {item&&<FormDialog key={item.id} form={`threshold-${item.id}`} title={`Limit for ${item.name}`} description="An expense above this amount needs a reason from a reviewer. Leave it blank for no limit." action="Save limit" submit={async data=>{
      let thresholdMinor='';
      try {if(String(data.threshold).trim())thresholdMinor=typedMinor(data.threshold,currency);}catch(error){return (error as Error).message;}
      return send({thresholdMinor,action:'categoryThreshold',id:item.id});
    }}>
      <MoneyField name="threshold" label="Limit" minor={item.threshold_minor??null} currency={currency}/>
    </FormDialog>}</>;
}

const teamAddress=(id?:string)=>`/settings?section=teams${id?`&team=${id}`:''}`;
const openTeam=(id:string)=>window.history.pushState(null,'',teamAddress(id));
function Teams({settings,open,send,act,busy,notice}:Part&{open:Named|null;notice:ReactNode}) {
  const {teams=[],people=[],assignments=[]}=settings,team=useLast(open);
  const described='The team’s manager reviews its reports first.';
  const members=(id?:string)=>assignments.filter(row=>row.team_id===id).map(row=>({...row,person:people.find(person=>person.id===row.member_id)})).sort((a,b)=>Number(b.manager)-Number(a.manager)||(a.person?.name??'').localeCompare(b.person?.name??''));
  const managers=(id:string)=>members(id).filter(row=>row.manager).map(row=>row.person?.name??'Former member');
  const list=members(team?.id),free=people.filter(person=>person.active&&!list.some(row=>row.member_id===person.id));
  const add=<Button type="button" onClick={()=>openForm('new')}><Plus aria-hidden="true"/>Add team</Button>;
  const assign=<Button type="button" variant="outline" disabled={!free.length} onClick={()=>openForm('assign')}><UserPlus aria-hidden="true"/>Add a person</Button>;
  return <SettingsPart title="Teams" description={described} action={teams.length>0&&add}>
    {teams.length?<RecordTable label="Teams" head={<><th>Team</th><th className={quiet}>People</th><th className={quiet}>Status</th>{actions}</>}>
      {teams.map(row=>{const lead=managers(row.id),count=members(row.id).length;return <tr key={row.id} data-record-row="" className="cursor-pointer transition-colors duration-150 hover:bg-secondary" onClick={event=>{if(!(event.target as HTMLElement).closest('button,[role="menu"]'))openTeam(row.id);}}>
        <td><span className="flex min-w-0 items-center gap-3"><GroupAvatar id={row.id} name={row.name} icon={UsersRound} size="small"/><span className="min-w-0 [overflow-wrap:anywhere]"><button type="button" className="cursor-pointer text-left font-medium hover:underline" onClick={()=>openTeam(row.id)}>{row.name}</button>
          <span className="block text-xs text-muted-foreground">{lead.length?`Managed by ${lead.join(', ')}`:'No manager yet'}<span className="md:hidden"> · {count} {count===1?'person':'people'}</span></span></span></span></td>
        <td className={`tabular-nums ${quiet}`}>{count}</td><td className={quiet}><Active on={row.active}/></td>
        <td className="text-right"><RowMenu label={`More for ${row.name}`}><DropdownMenuItem onSelect={()=>openTeam(row.id)}>See people</DropdownMenuItem><DropdownMenuItem onSelect={()=>openForm(`rename-${row.id}`)}>Rename</DropdownMenuItem>
          <DropdownMenuItem disabled={busy} onSelect={()=>void act({action:'team',id:row.id,name:row.name,active:!row.active})}>{row.active?'Deactivate':'Restore'}</DropdownMenuItem></RowMenu></td></tr>;})}</RecordTable>
      :<div data-panel=""><EmptyState icon={UsersRound} title="No teams yet" action={add}>{described}</EmptyState></div>}
    <NameForms action="team" one="team" description={described} items={teams} send={send}/>
    <Dialog open={open!==null} onOpenChange={next=>{if(!next&&!busy)window.history.replaceState(null,'',teamAddress());}}><DialogContent drawer>{team&&<>
      <header className="flex flex-none items-center gap-3 px-6 pt-4 pb-4 pr-14"><GroupAvatar id={team.id} name={team.name} icon={UsersRound}/><div className="min-w-0"><DialogTitle>{team.name}</DialogTitle><DialogDescription>{described}</DialogDescription></div></header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-(--edge)">
        {list.length?<ul data-panel-list="" aria-label={`People in ${team.name}`}>{list.map(row=>{const name=row.person?.name??'Former member';return <li key={row.member_id}>
          <span className="min-w-0 flex-1"><Person id={row.member_id} name={name} note={<>{row.person?.email??'No longer here'}{row.manager&&<span className="md:hidden"> · Manager</span>}</>}/></span>{row.manager&&<span className="text-muted-foreground max-md:hidden">Manager</span>}
          <RowMenu label={`More for ${name}`} disabled={busy}>
            {(row.manager||['admin','manager'].includes(row.person?.role??''))&&<DropdownMenuItem onSelect={()=>void act({action:'assignment',teamId:team.id,memberId:row.member_id,manager:!row.manager})}>{row.manager?'Stop managing this team':'Make team manager'}</DropdownMenuItem>}
            <DropdownMenuItem destructive onSelect={()=>void act({action:'assignment',teamId:team.id,memberId:row.member_id,manager:false,remove:true})}>Remove from team</DropdownMenuItem></RowMenu></li>;})}</ul>
          :<EmptyState icon={UsersRound} title="No one is in this team yet" action={team.active&&assign}>Add people so their manager reviews their reports.</EmptyState>}</div>
      {notice}
      {list.length>0&&team.active&&<footer className="flex flex-none justify-end border-t border-(--edge) px-6 py-4">{assign}</footer>}
      <FormDialog form="assign" title={`Add a person to ${team.name}`} description="Managing a team needs the manager or admin role." action="Add to team" submit={data=>send({action:'assignment',teamId:team.id,memberId:data.memberId,manager:data.manager==='on'})}>
        <SelectField name="memberId" label="Person" required placeholder="Choose a person" options={free.map(person=>({value:person.id,label:`${person.name} (${roleLabel(person.role)})`,person}))}/>
        <CheckField name="manager" label="Manages this team"/>
      </FormDialog></>}</DialogContent></Dialog>
  </SettingsPart>;
}

function People({settings,send,act,busy}:Part) {
  const {people=[],invitations=[]}=settings,teams=settings.teams?.filter(team=>team.active)??[];
  const form=useOpenForm(),person=useLast(people.find(row=>row.id===subject(form,'member'))??null);
  const [leaving,setLeaving]=useState<Member|null>(null),[revoking,setRevoking]=useState<Invitation|null>(null),left=useLast(leaving),revoked=useLast(revoking);
  const change=(row:Member,next:Partial<Member>)=>({action:'member',id:row.id,version:row.version,role:row.role,active:row.active,...next});
  return <><SettingsPart title="People" description="Who can use this company, and what they may do." action={<Button type="button" onClick={()=>openForm('invite')}><UserPlus aria-hidden="true"/>Invite a colleague</Button>}>
      <RecordTable label="People" head={<><th>Name</th><th className={quiet}>Role</th><th className={quiet}>Status</th>{actions}</>}>
        {people.map(row=><tr key={row.id}><td><Person id={row.id} name={row.name} note={<>{row.email}<span className="md:hidden"> · {roleLabel(row.role)}</span></>}/>{!row.active&&<span className="mt-1.5 block md:hidden"><Active on={false}/></span>}</td>
          <td className={quiet}>{roleLabel(row.role)}</td><td className={quiet}><Active on={row.active}/></td>
          <td className="text-right"><RowMenu label={`More for ${row.name}`} disabled={busy}><DropdownMenuItem onSelect={()=>openForm(`member-${row.id}`)}>Change role</DropdownMenuItem>
            {row.active?<DropdownMenuItem destructive onSelect={()=>setLeaving(row)}>Deactivate</DropdownMenuItem>:<DropdownMenuItem onSelect={()=>void act(change(row,{active:true}))}>Reactivate</DropdownMenuItem>}</RowMenu></td></tr>)}</RecordTable>
      <Confirm open={leaving!==null} onOpenChange={open=>{if(!open)setLeaving(null);}} title={`Deactivate ${left?.name??''}?`} description="They cannot sign in here any more. Reviews that wait for them go to an administrator, and they keep their teams. You can reactivate them." action="Deactivate" onConfirm={()=>{if(leaving)void act(change(leaving,{active:false}));}}/>
      {person&&<FormDialog key={person.id} form={`member-${person.id}`} title={`Role of ${person.name}`} description="It changes what they may do at once. One administrator always stays active." action="Save role" submit={data=>send(change(person,{role:String(data.role)}))}>
        <SelectField name="role" label="Role" defaultValue={person.role} options={roles}/>
      </FormDialog>}
      <FormDialog form="invite" title="Invite a colleague" description="The link works for seven days. A new invitation replaces older open ones for the same address." action="Send invitation" pending="Sending…" submit={data=>send({...data,teamId:chosen(data.teamId)??'',action:'invite'})}>
        <TextField name="email" label="Email address" type="email" required/>
        <SelectField name="role" label="Role" defaultValue="employee" options={roles}/>
        <SelectField name="teamId" label="Team (optional)" defaultValue={none} options={[{value:none,label:'No team'},...teams.map(team=>({value:team.id,label:team.name}))]}/>
      </FormDialog>
    </SettingsPart>
    {invitations.length>0&&<SettingsPart title="Invitations" description={settings.emailDelivery?.configured===false?'Email is not available yet. Invitations are sent as soon as it is.':'The recipient must verify their email before they can join.'}>
      <RecordTable label="Invitations" head={<><th>Email</th><th className={quiet}>Role</th><th className={quiet}>Status</th><th className={quiet}>Expires</th>{actions}</>}>
        {invitations.map(row=>{const open=!row.accepted_at&&!row.revoked_at,late=open&&new Date(row.expires_at).getTime()<opened,state=<Badge tone={row.accepted_at?'success':late?'critical':open?'warning':'neutral'}>{row.accepted_at?'Accepted':late?'Expired':open?'Waiting':'Withdrawn'}</Badge>;
          return <tr key={row.id}><td><span className="font-medium [overflow-wrap:anywhere]">{row.email}</span><span className="mt-1.5 block md:hidden">{state}</span></td><td className={quiet}>{roleLabel(row.role)}</td><td className={quiet}>{state}</td><td className={`whitespace-nowrap ${quiet}`}>{open?<When at={row.expires_at}/>:'—'}</td>
            <td className="text-right">{open&&<RowMenu label={`More for ${row.email}`} disabled={busy}><DropdownMenuItem destructive onSelect={()=>setRevoking(row)}>Withdraw invitation</DropdownMenuItem></RowMenu>}</td></tr>;})}</RecordTable>
      <Confirm open={revoking!==null} onOpenChange={open=>{if(!open)setRevoking(null);}} title="Withdraw this invitation?" description={`The link sent to ${revoked?.email??''} stops working.`} action="Withdraw invitation" onConfirm={()=>{if(revoking)void act({action:'revokeInvitation',id:revoking.id});}}/>
    </SettingsPart>}</>;
}
// Open invitations are compared with the time this page was loaded.
const opened=Date.now();

const mail:Record<string,[string,Tone]>={pending:['Waiting','warning'],queued:['Waiting','warning'],deferred:['Waiting','warning'],not_configured:['Waiting','warning'],disabled:['Waiting','warning'],retry:['Trying again','warning'],uncertain:['Not confirmed','warning'],processing:['Sending','info'],
  provider_accepted:['Sent','success'],sent:['Sent','success'],failed:['Failed','critical'],rejected:['Failed','critical'],expired:['Expired','critical'],cancelled:['Cancelled','neutral']};
function Deliveries({settings,act,busy}:Omit<Part,'send'>) {
  const {deliveries=[],emailDelivery}=settings;
  return <SettingsPart title="Email delivery" description={emailDelivery?.configured===false?'Email is not available yet. Messages wait until it is.':'The last messages of this company. “Sent” does not confirm that it reached the inbox.'}>
    {deliveries.length?<RecordTable label="Email delivery" head={<><th>Message of</th><th className={quiet}>Status</th><th className={quiet}>Tries</th>{actions}</>}>
      {deliveries.map(job=>{const [word,tone]=mail[job.status]??[stateLabel(job.status),'neutral' as Tone];return <tr key={job.id}><td><span className="font-medium">{formatTime(job.created_at)}</span>{job.last_error&&<span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{job.last_error}</span>}<span className="mt-1.5 block md:hidden"><Badge tone={tone}>{word}</Badge></span></td>
        <td className={quiet}><Badge tone={tone}>{word}</Badge></td><td className={`tabular-nums ${quiet}`}>{job.attempts} of 5</td>
        <td className="text-right">{job.retryable&&<RowMenu label={`More for the message of ${formatTime(job.created_at)}`} disabled={busy}><DropdownMenuItem onSelect={()=>void act({action:'retryDelivery',id:job.id})}>Try again (may arrive twice)</DropdownMenuItem></RowMenu>}</td></tr>;})}</RecordTable>
      :<div data-panel=""><EmptyState icon={Mail} title="No messages yet">Invitations and review messages show up here.</EmptyState></div>}
  </SettingsPart>;
}

function Receipts({settings,act,busy}:Omit<Part,'send'>) {
  const [draft,setDraft]=useState<string|null>(null),chosen=settings.inactiveDrafts?.find(item=>item.id===draft),shown=useLast(chosen??null);
  return <SettingsPart title="Unused receipts" description="Free up space. Receipts that a value or a submitted report relies on are always kept."><SettingRows>
      <SettingRow id="removed-expenses" label="From removed expenses" help="In every report, also submitted and archived ones.">
        <Confirm trigger={<Button type="button" variant="outline" disabled={busy}>Remove unused receipts</Button>} title="Permanently remove unused receipts?" description="This removes unused receipts from removed expenses in every report. It cannot be undone." action="Permanently remove unused receipts" onConfirm={()=>void act({action:'reclaimDraftReceipts',confirm:true})}/></SettingRow>
      {settings.inactiveDrafts?.map(item=><SettingRow key={item.id} id={`draft-${item.id}`} label={item.title} help={`Draft of ${item.owner}, who is inactive · ${item.receipts} to remove`}>
        <Button type="button" variant="outline" disabled={busy} onClick={()=>setDraft(item.id)}>Remove unused receipts</Button></SettingRow>)}</SettingRows>
    <Confirm open={Boolean(chosen)} onOpenChange={open=>{if(!open)setDraft(null);}} title={`Remove unused receipts from “${shown?.title??''}”?`} description="They are removed permanently from this draft. It cannot be undone." action="Permanently remove selected receipts" onConfirm={()=>void act({action:'reclaimDraftReceipts',confirm:true,reportId:draft})}/>
  </SettingsPart>;
}
