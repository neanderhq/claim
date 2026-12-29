'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, House, Plus, ReceiptText, Settings as SettingsIcon } from 'lucide-react';
import { AppShell, HeaderSettings } from '../components/house/app-shell';
import { AppLoader, PageEnter } from '../components/house/motion';
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuItemIndicator, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator } from '../components/ui/dropdown-menu';
import { AuthScreen } from './auth-screen';
import { api, ApiError } from './api-client';
import { forgetAll } from './kept';
import { AppLink } from './link';
import { PageFallback } from './page-fallback';
import { setPreloadScope } from './preload';
import { BrandMark } from './brand';
import { roleLabel } from './parts';

export type Company = { id:string; company_id:string; name:string; currency:string; role:string };
type WorkspaceUser = { name:string; email:string; emailVerified:boolean };
type WorkspaceData = { user:WorkspaceUser; companies:Company[] };

function useWorkspaceState() {
  const [companies,setCompanies]=useState<Company[]>([]),[selected,setSelected]=useState(''),[user,setUser]=useState<WorkspaceUser|null>(null),[message,setMessage]=useState(''),[loaded,setLoaded]=useState(false);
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
        setUser(null);setCompanies([]);setSelected('');setMessage('');
      } else if(!quiet)setMessage((error as Error).message);
    } finally {setLoaded(true);}
  },[]);
  function choose(value:string) {localStorage.setItem('claim-company',value);setSelected(value);}
  const membership=companies.find(company=>company.company_id===selected);
  return {companies,selected,membership,choose,user,message,setMessage,loaded,load};
}
type WorkspaceState=ReturnType<typeof useWorkspaceState>&{setTrail:(label:string|null)=>void};
const WorkspaceContext=createContext<WorkspaceState|null>(null);
export function useWorkspace() {
  const state=useContext(WorkspaceContext);
  if(!state)throw new Error('This page needs the workspace layout.');
  return state;
}

const pages:Record<string,{label:string;current:string;parent?:{label:string;href:string}}>={
  '/':{label:'Home',current:'/'},
  '/claims':{label:'Expense reports',current:'/claims'},
  '/settings':{label:'Company settings',current:'/settings'},
  '/recovery':{label:'Backup and restore',current:'/settings',parent:{label:'Company settings',href:'/settings'}},
  '/account':{label:'Account & security',current:'/account'},
};

/** The signed-in frame around every page. It stays in place while the pages change. */
export function WorkspaceShell({children}:{children:ReactNode}) {
  const state=useWorkspaceState(),{load,loaded,user,companies,selected,membership}=state;
  const pathname=usePathname(),router=useRouter();
  const [trail,setTrailState]=useState<{path:string;label:string}|null>(null);
  const [pending,setPending]=useState<string|null>(null);
  const [shownPath,setShownPath]=useState(pathname);
  if(shownPath!==pathname){setShownPath(pathname);setPending(null);}
  // A page that is ready opens at once. A slow one shows its title and shape, together with its place in the menu.
  const waiting=useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(()=>()=>clearTimeout(waiting.current),[pathname]);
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

  if(!loaded)return <AppLoader mark={<BrandMark size={32}/>} label="Loading your workspace…"/>;
  if(!user)return <AuthScreen mode="sign-in" inline initialMessage={state.message} onSignedIn={()=>load()}/>;

  async function signOut() {
    setSigningOut(true);setSignOutError('');
    try {await api('/api/auth/sign-out',{});forgetAll();router.push('/sign-in');}
    catch(error) {setSignOutError((error as Error).message);setSigningOut(false);}
  }
  function choose(value:string) {
    if(value===selected)return;
    state.choose(value);
    // The open report belongs to the other company.
    if(pathname==='/claims'&&window.location.search)router.replace('/claims');
  }
  const path=pending??pathname,page=pages[path]??pages['/'];
  const steps=trail?.path===path?[trail.label]:[];
  const problem=signOutError||state.message;
  function follow(_:unknown,href:string) {
    clearTimeout(waiting.current);
    const to=href.split('?')[0];
    if(to!==pathname&&pages[to])waiting.current=setTimeout(()=>setPending(to),100);
    else setPending(null);
  }
  return <WorkspaceContext.Provider value={{...state,choose,setTrail}}>
    <AppShell
      brand={{name:'Neander Expense Management',href:'/',mark:<BrandMark/>}}
      workspace={membership?{name:membership.name,menu:<DropdownMenuContent align="start" className="w-64">
        <DropdownMenuRadioGroup value={selected} onValueChange={choose}>{companies.map(company=>
          <DropdownMenuRadioItem key={company.company_id} value={company.company_id} textValue={company.name}>
            <span className="min-w-0 flex-1"><span className="block truncate font-medium">{company.name}</span><span className="block text-xs text-muted-foreground">{roleLabel(company.role)}</span></span>
            <DropdownMenuItemIndicator><Check aria-hidden="true"/></DropdownMenuItemIndicator>
          </DropdownMenuRadioItem>)}</DropdownMenuRadioGroup>
        <DropdownMenuSeparator/>
        <DropdownMenuItem asChild><Link href="/setup"><Plus aria-hidden="true"/>Set up a new company</Link></DropdownMenuItem>
      </DropdownMenuContent>}:undefined}
      groups={[{caption:'Workspace',items:[{label:'Home',href:'/',icon:House},{label:'Expense reports',href:'/claims',icon:ReceiptText}]}]}
      manage={[{label:'Settings',href:'/settings',icon:SettingsIcon}]}
      account={{page:{href:'/account',label:'Account & security'},id:user.email,name:user.name,role:membership?roleLabel(membership.role):'Member',email:user.email,signOut:()=>void signOut(),signingOut}}
      current={page.current}
      crumbs={[...(page.parent?[page.parent]:[]),{label:page.label,href:path},...steps.map(label=>({label}))]}
      headerEnd={<HeaderSettings href="/settings" link={AppLink} onNavigate={follow}/>}
      link={AppLink}
      onNavigate={follow}
    >
      {problem&&<p role="alert" className="mt-0 mb-4 rounded-lg bg-[#fef2f2] px-3 py-2 text-sm text-[#991b1b] dark:bg-[#2a1212] dark:text-[#fecaca]">{problem}</p>}
      {/* The reports page has its own entry, for the list and for each report. */}
      {pending?<PageEnter page={pending}><PageFallback path={pending}/></PageEnter>:pathname==='/claims'?children:<PageEnter page={pathname}>{children}</PageEnter>}
    </AppShell>
  </WorkspaceContext.Provider>;
}
