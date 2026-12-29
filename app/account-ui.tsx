'use client';
import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { MailWarning, Monitor, Moon, Sun } from 'lucide-react';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { PageHeading, PanelHeading } from '../components/house/app-shell';
import { PendingLabel, Shimmer } from '../components/house/motion';
import { ChoiceCards } from '../components/house/choice-cards';
import { themeKey } from '../components/house/theme';
import { SecretInput } from '../components/house/secret-input';
import { api } from './api-client';
import { Confirm, formatTime, Notice } from './parts';
import { keep, recall } from './kept';
import { keys } from './preload';
import { useWorkspace } from './workspace';

type Session={id:string;token:string;userAgent?:string;createdAt:string;expiresAt:string};
function device(userAgent?:string) {
  if(!userAgent)return 'Unknown device';
  const browser=/Edg\//.test(userAgent)?'Edge':/Firefox\//.test(userAgent)?'Firefox':/Chrome\//.test(userAgent)?'Chrome':/Safari\//.test(userAgent)?'Safari':'';
  const system=/iPhone|iPad/.test(userAgent)?'iOS':/Android/.test(userAgent)?'Android':/Mac OS X/.test(userAgent)?'macOS':/Windows/.test(userAgent)?'Windows':/Linux/.test(userAgent)?'Linux':'';
  return browser&&system?`${browser} on ${system}`:browser||system||userAgent;
}

const themes=[{value:'system',label:'System',note:'Follows your device',icon:Monitor},{value:'light',label:'Light',icon:Sun},{value:'dark',label:'Dark',icon:Moon}];
function onTheme(change:()=>void) {
  // The menu can change the theme too, and so can another tab.
  const watch=new MutationObserver(change);
  watch.observe(document.documentElement,{attributes:true,attributeFilter:['class']});
  window.addEventListener('storage',change);
  return()=>{watch.disconnect();window.removeEventListener('storage',change);};
}
function savedTheme() {try{return localStorage.getItem(themeKey)??'system';}catch{return 'system';}}
function Appearance() {
  const theme=useSyncExternalStore(onTheme,savedTheme,()=>'system'),[,redraw]=useState(0);
  function choose(value:string) {
    try{if(value==='system')localStorage.removeItem(themeKey);else localStorage.setItem(themeKey,value);}catch{/* Keep it for this visit. */}
    document.documentElement.classList.toggle('dark',value==='system'?matchMedia('(prefers-color-scheme: dark)').matches:value==='dark');
    redraw(count=>count+1);
  }
  return <Card className="claim-card"><PanelHeading title="Appearance"/><div className="px-6 pt-1 pb-5"><ChoiceCards legend="Theme" options={themes} value={theme} onChange={choose}/></div></Card>;
}

export function AccountScreen() {
  const {user,load}=useWorkspace(),[sessions,setSessions]=useState<Session[]|null>(()=>recall<Session[]>(keys.sessions)??null),[notice,setNotice]=useState(''),[busy,setBusy]=useState('');
  const loadSessions=useCallback(async()=>{try{const next:Session[]=await api('/api/auth/list-sessions');keep(keys.sessions,next);setSessions(next);}catch(error){setSessions(list=>list??[]);setNotice((error as Error).message);}},[]);
  useEffect(()=>{void Promise.resolve().then(loadSessions);},[loadSessions]);
  async function run(path:string,body:unknown,message:string,form?:HTMLFormElement) {
    setBusy(path);setNotice('');
    try {await api(path,body);setNotice(message);form?.reset();await load();await loadSessions();}
    catch(error){setNotice((error as Error).message);}
    finally{setBusy('');}
  }
  function changePassword(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget;
    void run('/api/auth/change-password',Object.fromEntries(new FormData(form)),'Password changed. Other sessions have been revoked.',form);
  }
  if(!user)return null;
  return <><PageHeading title="Account & security" description="Your sign-in details and the devices that use them."/>
    <Notice message={notice} className="mb-4"/>
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <Card className="claim-card"><PanelHeading title={user.name} description={user.email}><Badge tone={user.emailVerified?'success':'warning'}>{user.emailVerified?'Verified':'Not verified'}</Badge></PanelHeading>
        {!user.emailVerified&&<div data-action-row="" className="border-t border-(--edge) px-6 py-4"><p className="flex items-center gap-2 text-sm text-muted-foreground"><MailWarning aria-hidden="true" className="size-4 shrink-0"/>Verify your email to accept invitations.</p>
          <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={()=>run('/api/auth/send-verification-email',{email:user.email,callbackURL:window.location.origin+'/account'},'Verification email queued. Check your inbox.')}>Send verification email</Button></div>}
      </Card>
      <Appearance/>
      <Card className="claim-card"><PanelHeading title="Change password" description="Changing your password revokes every other session."/>
        <form method="post" className="grid gap-4 px-6 pt-1 pb-5" onSubmit={changePassword}><div className="claim-form">
          <div className="claim-field"><label htmlFor="current-password">Current password</label><SecretInput id="current-password" name="currentPassword" what="current password" required autoComplete="current-password"/></div>
          <div className="claim-field"><label htmlFor="new-password">New password (at least 12 characters)</label><SecretInput id="new-password" name="newPassword" what="new password" required minLength={12} maxLength={128} autoComplete="new-password"/></div></div>
          <Button type="submit" className="justify-self-end" disabled={Boolean(busy)}><PendingLabel busy={busy==='/api/auth/change-password'} label="Change password" pending="Changing…"/></Button>
        </form>
      </Card>
      <Card className="claim-card"><PanelHeading title="Your sessions" description="Revoke access on a device you no longer use. Revoking this device signs you out here too."/>
        <ul data-panel-list="" aria-busy={!sessions}>{!sessions?<li><Shimmer className="h-5 w-56 rounded"/></li>:sessions.map(session=><li key={session.id}>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]" title={session.userAgent}><span className="block font-medium">{device(session.userAgent)}</span><span className="block text-xs text-muted-foreground">Started {formatTime(session.createdAt)} · Expires {formatTime(session.expiresAt)}</span></span>
          <Confirm trigger={<Button type="button" size="sm" variant="outline" disabled={Boolean(busy)}>Revoke</Button>} title="Revoke this session?" description={`${device(session.userAgent)} is signed out and needs the password to return.`} action="Revoke session" onConfirm={()=>void run('/api/auth/revoke-session',{token:session.token},'Session revoked.')}/>
        </li>)}</ul>
      </Card>
    </div></>;
}
