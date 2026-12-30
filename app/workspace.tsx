'use client';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, FileDown, House, ReceiptText, Settings as SettingsIcon } from 'lucide-react';
import { AppShell } from '../components/house/app-shell';
import { PageEnter } from '../components/house/motion';
import { DropdownMenuContent, DropdownMenuItemIndicator, DropdownMenuRadioGroup, DropdownMenuRadioItem } from '../components/ui/dropdown-menu';
import { logoAddress } from '../lib/logo';
import type { PublicCompany } from '../server/logo';
import { appName, pages } from '../lib/page-titles';
import { AuthScreen } from './auth-screen';
import { api, ApiError } from './api-client';
import { forgetAll } from './kept';
import { AppLink } from './link';
import { PageFallback } from './page-fallback';
import { OpeningLoader } from './page-loader';
import { PageTitle } from './page-title';
import { setPreloadScope } from './preload';
import { BrandMark } from './brand';
import { roleLabel } from './parts';

export type Company = { id:string; company_id:string; name:string; currency:string; role:string; logo_version:string|null };
type WorkspaceUser = { name:string; email:string; emailVerified:boolean };
type WorkspaceData = { user:WorkspaceUser; companies:Company[] };

function useWorkspaceState() {
  const [companies,setCompanies]=useState<Company[]>([]),[selected,setSelected]=useState(''),[user,setUser]=useState<WorkspaceUser|null>(null),[message,setMessage]=useState(''),[loaded,setLoaded]=useState(false),[visited,setVisited]=useState<PublicCompany|null>(null);
  const account=useRef('');
  /** `quiet` keeps a failed check in the background to itself. */
  const load=useCallback(async(shouldApply?:(workspace?:WorkspaceData)=>boolean,quiet=false)=>{
    try {
      const result:WorkspaceData=await api('/api/me');
      if(shouldApply && !shouldApply(result))return;
      if(account.current!==result.user.email)forgetAll();
      account.current=result.user.email;
      setCompanies(result.companies);setUser(result.user);setMessage('');
      const stored=localStorage.getItem('claim-company');
      setSelected(result.companies.find(c=>c.company_id===stored)?.company_id??result.companies[0]?.company_id??'');
    }catch(error) {
      if(shouldApply && !shouldApply())return;
      if (error instanceof ApiError && error.status===401) {
        forgetAll();account.current='';
        setVisited((await api('/api/company').catch(()=>null))?.company??null);
        setUser(null);setCompanies([]);setSelected('');setMessage('');
      } else if(!quiet)setMessage((error as Error).message);
    } finally {setLoaded(true);}
  },[]);
  function choose(value:string) {localStorage.setItem('claim-company',value);setSelected(value);}
  const membership=companies.find(company=>company.company_id===selected);
  return {companies,selected,membership,choose,user,message,setMessage,loaded,load,visited};
}
type WorkspaceState=ReturnType<typeof useWorkspaceState>&{setTrail:(label:string|null)=>void};
const WorkspaceContext=createContext<WorkspaceState|null>(null);
export function useWorkspace() {
  const state=useContext(WorkspaceContext);
  if(!state)throw new Error('This page needs the workspace layout.');
  return state;
}

function CompanyMark({name,logo}:{name:string;logo:string|null}) {
  return <span aria-hidden="true" className={`grid size-7 flex-none place-items-center overflow-hidden rounded-lg text-[13px] font-semibold ${logo?'':'bg-foreground text-background'}`}>
    {/* eslint-disable-next-line @next/next/no-img-element -- served by this app, already at its size */}
    {logo?<img src={logo} alt="" className="size-full object-contain"/>:(name.trim()[0]??'').toUpperCase()}</span>;
}
/** The signed-in frame around every page. It stays in place while the pages change. */
export function WorkspaceShell({children}:{children:ReactNode}) {
  const state=useWorkspaceState(),{load,loaded,user,companies,selected,membership}=state;
  const pathname=usePathname(),router=useRouter();
  const [trail,setTrailState]=useState<{path:string;label:string}|null>(null);
  // A wait belongs to one click on one visit. A new page or the browser's Back and Forward start the next visit, and a wait from before no longer counts.
  const [visit,setVisit]=useState(0),[asked,setAsked]=useState<{to:string;visit:number}|null>(null);
  const pending=asked?.visit===visit?asked.to:null;
  const [shownPath,setShownPath]=useState(pathname);
  if(shownPath!==pathname){setShownPath(pathname);setVisit(visit+1);}
  // A page that is ready opens at once. A slow one shows the logo, together with its place in the menu.
  const waiting=useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(()=>()=>clearTimeout(waiting.current),[pathname]);
  // Back can lead to another address of the same page, such as from a report to the list.
  useEffect(()=>{
    const back=()=>{clearTimeout(waiting.current);setVisit(value=>value+1);};
    window.addEventListener('popstate',back);
    return()=>window.removeEventListener('popstate',back);
  },[]);
  const [signingOut,setSigningOut]=useState(false),[signOutError,setSignOutError]=useState('');
  const setTrail=useCallback((label:string|null)=>setTrailState(label?{path:pathname,label}:null),[pathname]);
  // Once for the whole visit, and again when the person comes back to this tab. Every read and change is checked by the server anyway.
  useEffect(()=>{
    void Promise.resolve().then(()=>load());
    const back=()=>{if(document.visibilityState==='visible')void load(undefined,true);};
    document.addEventListener('visibilitychange',back);window.addEventListener('focus',back);
    return()=>{document.removeEventListener('visibilitychange',back);window.removeEventListener('focus',back);};
  },[load]);
  const memberId=membership?.id,role=membership?.role;
  useEffect(()=>{
    setPreloadScope(memberId&&role?{company:selected,member:memberId,role}:null);
    return()=>setPreloadScope(null);
  },[selected,memberId,role]);
  // A link to one report keeps its address through sign-in.
  useEffect(()=>{
    const id=pathname==='/claims'?new URLSearchParams(window.location.search).get('id'):null;
    if(loaded&&!user&&id)router.replace(`/sign-in?${new URLSearchParams({next:`/claims?${new URLSearchParams({id})}`})}`);
  },[loaded,user,pathname,router]);

  if(!loaded)return <OpeningLoader/>;
  if(!user)return <AuthScreen mode="sign-in" inline company={state.visited} initialMessage={state.message} onSignedIn={()=>load()}/>;

  async function signOut() {
    setSigningOut(true);setSignOutError('');
    try {await api('/api/auth/sign-out',{});forgetAll();router.push('/sign-in');}
    catch(error) {setSignOutError(error instanceof ApiError?error.message:'The server can’t be reached. Check your connection and try again.');setSigningOut(false);}
  }
  function choose(value:string) {
    if(value===selected)return;
    state.choose(value);
    // The open report belongs to the other company.
    if(pathname==='/claims'&&window.location.search)router.replace('/claims');
  }
  const path=pending??pathname,label=pages[path]??pages['/'];
  const steps=trail?.path===path?[trail.label]:[];
  const problem=signOutError||state.message;
  function follow(_:unknown,href:string) {
    clearTimeout(waiting.current);
    const to=href.split('?')[0];
    if(to!==pathname&&pages[to])waiting.current=setTimeout(()=>setAsked({to,visit}),100);
    else setAsked(null);
  }
  return <WorkspaceContext.Provider value={{...state,choose,setTrail}}>
    <PageTitle page={steps[0]??label}/>
    <AppShell
      brand={{name:appName,href:'/',mark:<BrandMark/>}}
      workspace={membership?{name:membership.name,logo:logoAddress(membership.logo_version),menu:companies.length>1?<DropdownMenuContent align="start" className="w-64">
        <DropdownMenuRadioGroup value={selected} onValueChange={choose}>{companies.map(company=>
          <DropdownMenuRadioItem key={company.company_id} value={company.company_id} textValue={company.name}>
            <CompanyMark name={company.name} logo={logoAddress(company.logo_version)}/><span className="min-w-0 flex-1"><span className="block truncate font-medium">{company.name}</span><span className="block text-xs text-muted-foreground">{roleLabel(company.role)}</span></span>
            <DropdownMenuItemIndicator><Check aria-hidden="true"/></DropdownMenuItemIndicator>
          </DropdownMenuRadioItem>)}</DropdownMenuRadioGroup>
      </DropdownMenuContent>:undefined}:undefined}
      groups={[{caption:'Workspace',items:[{label:'Home',href:'/',icon:House},{label:'Expense reports',href:'/claims',icon:ReceiptText},...(role&&['admin','finance'].includes(role)?[{label:'Exports',href:'/exports',icon:FileDown}]:[])]}]}
      manage={[{label:'Settings',href:'/settings',icon:SettingsIcon}]}
      account={{page:{href:'/settings?section=profile',label:'Your profile'},id:membership?.id??user.email,name:user.name,role:membership?roleLabel(membership.role):'Member',email:user.email,signOut:()=>void signOut(),signingOut}}
      current={path}
      crumbs={[...(path==='/settings'?[]:[{label:'Workspace'}]),{label,href:path},...steps.map(label=>({label}))]}
      link={AppLink}
      onNavigate={follow}
    >
      {problem&&<p role="alert" className="mt-0 mb-4 rounded-lg bg-[#fef2f2] px-3 py-2 text-sm text-[#991b1b] dark:bg-[#2a1212] dark:text-[#fecaca]">{problem}</p>}
      {/* The reports page has its own entry, for the list and for each report. */}
      {pending?<PageEnter page={pending}><PageFallback path={pending}/></PageEnter>:pathname==='/claims'?children:<PageEnter page={pathname}>{children}</PageEnter>}
    </AppShell>
  </WorkspaceContext.Provider>;
}
