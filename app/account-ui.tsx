'use client';
import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Monitor, MonitorSmartphone, Moon, Sun } from 'lucide-react';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { DropdownMenuItem } from '../components/ui/dropdown-menu';
import { ChoiceCards } from '../components/house/choice-cards';
import { PendingLabel, Shimmer } from '../components/house/motion';
import { SecretInput } from '../components/house/secret-input';
import { SettingRow, SettingRows } from '../components/house/setting-row';
import { themeKey } from '../components/house/theme';
import { api } from './api-client';
import { Confirm, EmptyState, Notice, RecordTable, roleLabel, RowMenu, useLast, When } from './parts';
import { keep, recall } from './kept';
import { keys } from './preload';
import { settingsHref, SettingsPart, type SettingsSection } from './settings-parts';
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
  return <SettingsPart title="Appearance" description="How the app looks for you on this device.">
    <SettingRows><SettingRow id="theme" control="wide" label="Theme"><ChoiceCards legend="Theme" options={themes} value={theme} onChange={choose}/></SettingRow></SettingRows></SettingsPart>;
}

function Profile() {
  const {user,membership}=useWorkspace(),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  if(!user)return null;
  async function verify() {
    setBusy(true);setMessage('');
    try {await api('/api/auth/send-verification-email',{email:user!.email,callbackURL:window.location.origin+settingsHref('profile')});setMessage('The email is on its way. Check your inbox.');}
    catch(error){setMessage((error as Error).message);}finally{setBusy(false);}
  }
  return <SettingsPart title="Profile" description="How your colleagues see you."><Notice message={message} className="mb-4"/>
    <SettingRows>
      <SettingRow id="profile-name" label="Name">{user.name}</SettingRow>
      <SettingRow id="profile-email" label="Email" help={user.emailVerified?'You sign in with this address.':'Verify this address to accept invitations.'}>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-2 md:justify-end"><span>{user.email}</span><Badge tone={user.emailVerified?'success':'warning'}>{user.emailVerified?'Verified':'Not verified'}</Badge>
          {!user.emailVerified&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void verify()}>Send verification email</Button>}</span></SettingRow>
      {membership&&<SettingRow id="profile-role" label="Role" help={`At ${membership.name}. An administrator manages it.`}>{roleLabel(membership.role)}</SettingRow>}
    </SettingRows></SettingsPart>;
}

function Password() {
  const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
  async function change(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget;
    setBusy(true);setMessage('');
    try {await api('/api/auth/change-password',Object.fromEntries(new FormData(form)));setMessage('Password changed. Your other devices were signed out.');form.reset();}
    catch(error){const text=(error as Error).message;setMessage(/^The email or password is wrong/.test(text)?'The current password is wrong. Check it and try again.':text);}finally{setBusy(false);}
  }
  return <SettingsPart title="Password" description="A new password signs out your other devices."><Notice message={message} className="mb-4"/>
    <form method="post" onSubmit={event=>void change(event)}><SettingRows>
      <SettingRow id="current-password-row" label="Current password"><SecretInput id="current-password" name="currentPassword" what="current password" aria-labelledby="current-password-row-label" className="md:w-72" required autoComplete="current-password"/></SettingRow>
      <SettingRow id="new-password-row" label="New password" help="At least 12 characters."><SecretInput id="new-password" name="newPassword" what="new password" aria-labelledby="new-password-row-label" aria-describedby="new-password-row-help" className="md:w-72" required minLength={12} maxLength={128} autoComplete="new-password"/></SettingRow>
      <div className="flex justify-end border-t border-(--edge) px-6 py-4 max-md:px-4"><Button type="submit" disabled={busy} aria-busy={busy}><PendingLabel busy={busy} label="Change password" pending="Changing…"/></Button></div>
    </SettingRows></form></SettingsPart>;
}

function Devices() {
  const {load}=useWorkspace(),[sessions,setSessions]=useState<Session[]|null>(()=>recall<Session[]>(keys.sessions)??null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[asked,setAsked]=useState<Session|null>(null);
  const shown=useLast(asked);
  const read=useCallback(async()=>{try{const next:Session[]=await api('/api/auth/list-sessions');keep(keys.sessions,next);setSessions(next);}catch(error){setSessions(list=>list??[]);setMessage((error as Error).message);}},[]);
  useEffect(()=>{void Promise.resolve().then(read);},[read]);
  async function signOut(session:Session) {
    setBusy(true);setMessage('');
    try {await api('/api/auth/revoke-session',{token:session.token});setMessage(`${device(session.userAgent)} is signed out.`);await load();await read();}
    catch(error){setMessage((error as Error).message);}finally{setBusy(false);}
  }
  return <SettingsPart title="Devices" description="Where you are signed in. Sign out a device you no longer use."><Notice message={message} className="mb-4"/>
    {sessions&&!sessions.length?<div data-panel=""><EmptyState compact icon={MonitorSmartphone} title="No devices to show">Open this page again in a moment.</EmptyState></div>
      :<RecordTable label="Devices" busy={!sessions} head={<><th>Device</th><th className="max-md:hidden">Signed in</th><th className="max-md:hidden">Until</th><th className="w-12 text-right!"><span className="sr-only">Actions</span></th></>}>
        {!sessions?<tr><td><Shimmer className="h-5 w-40 rounded"/></td><td className="max-md:hidden"><Shimmer className="h-5 w-24 rounded"/></td><td className="max-md:hidden"><Shimmer className="h-5 w-24 rounded"/></td><td/></tr>
          :sessions.map(session=><tr key={session.id}><td title={session.userAgent}><span className="font-medium">{device(session.userAgent)}</span><span className="block text-xs text-muted-foreground md:hidden">Signed in <When at={session.createdAt}/></span></td>
            <td className="whitespace-nowrap max-md:hidden"><When at={session.createdAt}/></td><td className="whitespace-nowrap max-md:hidden"><When at={session.expiresAt}/></td>
            <td className="text-right"><RowMenu label={`More for ${device(session.userAgent)}`} disabled={busy}><DropdownMenuItem destructive onSelect={()=>setAsked(session)}>Sign out</DropdownMenuItem></RowMenu></td></tr>)}</RecordTable>}
    <Confirm open={asked!==null} onOpenChange={open=>{if(!open)setAsked(null);}} title={`Sign out ${device(shown?.userAgent)}?`} description="It needs the password to return. If this is the device you are using, you are signed out here too." action="Sign out" onConfirm={()=>{if(asked)void signOut(asked);}}/>
  </SettingsPart>;
}

/** The pages about yourself. They work without a company too. */
export const accountPages:Partial<Record<SettingsSection,()=>React.ReactNode>>={profile:Profile,password:Password,devices:Devices,appearance:Appearance};
