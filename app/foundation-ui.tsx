'use client';
import ProductImage from "next/image";
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { safeNextPath } from './next-path';
import { Button } from '../components/ui/button';
import { Input as SharedInput } from '../components/ui/input';
import { Alert, AlertDescription } from '../components/ui/alert';
import { Card } from '../components/ui/card';
type Company = { id:string; company_id:string; name:string; currency:string; role:string };
type Person = { id:string; name:string; email:string; role:string; active:boolean; version:number };
type Named = { id:string; name:string; active:boolean; threshold_minor?:string|null };
type Invitation = { id:string; email:string; role:string; expires_at:string; accepted_at:string|null; revoked_at:string|null };
type Settings = { deliveries?:{id:string;status:string;attempts:number;last_error:string|null;retryable:boolean}[]; role:string; company:{ id:string; name:string; currency:string; version:number; receipt_threshold_minor:string }; people?:Person[]; teams?:Named[]; categories?:Named[]; costCenters?:Named[]; assignments?:{ team_id:string; member_id:string; manager:boolean }[]; invitations?:Invitation[]; emailDelivery?:{ configured:boolean; pending:string; retrying:string }; inactiveDrafts?:{id:string;title:string;owner:string;receipts:number}[] };
class ApiError extends Error { constructor(message:string,public status:number) { super(message); } }
async function api(path:string, body?:unknown, company?:string) {
  const response = await fetch(path,{ method:body === undefined ? 'GET':'POST',headers:{ 'Content-Type':'application/json',...(company ? { 'x-claim-company':company }: {}) }, ...(body === undefined ? {} : { body:JSON.stringify(body) }) });
  const result = await response.json();
  if (!response.ok) throw new ApiError(typeof result.error === 'string' ? result.error : result.message || result.error?.message || 'Neander Expense Management could not complete this request.',response.status);
  return result;
}
function fields(event:FormEvent<HTMLFormElement>) { event.preventDefault(); return Object.fromEntries(new FormData(event.currentTarget).entries()); }
export function Frame({ children }: { children:ReactNode }) { return <div className="claim-foundation"><header className="claim-header"><Link href="/" className="claim-wordmark"><ProductImage unoptimized data-brand-mark="" src="/brand.svg" width={28} height={28} alt="" style={{ display: "inline-block", verticalAlign: "middle", marginRight: 8 }} />Neander Expense Management</Link><nav aria-label="Main navigation"><Link href="/">Workspace</Link><Link href="/claims">Expenses</Link><Link href="/settings">Settings</Link><Link href="/account">Account</Link></nav></header><main className="claim-main">{children}</main><footer className="claim-footer">Neander Expense Management · Track spending with clarity.</footer></div>; }
function Input({ name,label,type='text',...props }: { name:string;label:string;type?:string;required?:boolean;defaultValue?:string;minLength?:number;maxLength?:number;pattern?:string;autoComplete?:string;'aria-describedby'?:string;'aria-invalid'?:boolean }) { return <label className="claim-field">{label}<SharedInput name={name} type={type} required {...props}/></label>; }
function Role({ value='employee' }: {value?:string}) { return <label className="claim-field">Role<select name="role" defaultValue={value}>{['admin','finance','manager','employee'].map(role=><option key={role}>{role}</option>)}</select></label>; }
function Currency({ value='EUR' }: { value?:string }) { return <label className="claim-field">Company currency<select name="currency" defaultValue={value}>{Intl.supportedValuesOf('currency').map(code=><option key={code}>{code}</option>)}</select></label>; }
export function Notice({ message,id }: {message:string;id?:string}) { return message ? <Alert id={id} className="claim-notice" role="status" aria-live="polite"><AlertDescription>{message}</AlertDescription></Alert> : null; }
function AuthScreenContent({ mode }: {mode:'sign-in'|'sign-up'|'forgot-password'|'reset-password'|'invitation'|'setup'}) {
  const router=useRouter();
  const pathname=usePathname(),searchParams=useSearchParams();
  const [message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const [submitFailed,setSubmitFailed]=useState(false);
  const [invitationSession,setInvitationSession]=useState<boolean|null>(null);
  const heading=useRef<HTMLHeadingElement>(null);
  const form=useRef<HTMLFormElement>(null);
  const setupError=useRef<HTMLDivElement>(null);
  useEffect(()=>{ if(mode==='invitation') void api('/api/me').then(()=>setInvitationSession(true)).catch(error=>{ if(error instanceof ApiError && error.status===401) setInvitationSession(false); else setMessage((error as Error).message); }); },[mode]);
  const nextPath=safeNextPath(searchParams.get('next'));
  const enrollmentToken=mode==='sign-up' ? searchParams.get('token') : null;
  const enrollmentEmailError=enrollmentToken&&message==='This link does not match the email address you entered.' ? message : '';
  const claimError=submitFailed&&(mode==='setup'||nextPath==='/setup')&&enrollmentEmailError==='' ? message : '';
  const invitationPath=safeNextPath(`${pathname}${searchParams.size?`?${searchParams}`:''}`);
  const authNext=mode==='invitation' ? safeNextPath(invitationPath) : nextPath;
  const authHref=(path:string)=>authNext ? `${path}?next=${encodeURIComponent(authNext)}` : path;
  useEffect(()=>{
    if(mode==='setup'||nextPath==='/setup')heading.current?.focus();
  },[mode,nextPath,enrollmentToken]);
  useEffect(()=>{
    if(enrollmentEmailError)form.current?.querySelector<HTMLInputElement>('input[name="email"]')?.focus();
    else if(claimError)setupError.current?.focus();
  },[enrollmentEmailError,claimError]);
  const titles={ 'sign-in':'Welcome to Neander Expense Management', 'sign-up':'Create your account', 'forgot-password':'Reset your password', 'reset-password':'Choose a new password', invitation:'Join your company',setup:'Set up your company' };
  async function submit(event:FormEvent<HTMLFormElement>) {
    const body=fields(event); setBusy(true); setMessage(''); setSubmitFailed(false);
    try {
      const destination=safeNextPath(new URLSearchParams(window.location.search).get('next'))||nextPath;
      if (mode==='sign-in') { await api('/api/auth/sign-in/email',body); router.push(destination || '/'); }
      if (mode==='sign-up') {
        if (enrollmentToken) { await api('/api/auth/complete-sign-up',{...body,token:enrollmentToken}); router.replace(destination || '/'); }
        else { await api('/api/auth/sign-up/email',{email:body.email,callbackURL:window.location.origin+(destination||'/')}); setMessage('Check your email for a link to finish creating your account.'); }
      }
      if (mode==='forgot-password') { await api('/api/auth/request-password-reset',{email:body.email,redirectTo:window.location.origin+'/reset-password'}); setMessage('If an account exists, a reset email has been queued. Check your inbox.'); }
      if (mode==='reset-password') { await api('/api/auth/reset-password',{newPassword:body.password,token:new URLSearchParams(window.location.search).get('token')}); setMessage('Your password was reset and previous sessions were revoked. You can sign in now.'); }
      if (mode==='invitation') { const result=await api('/api/invitations/accept',{token:new URLSearchParams(window.location.search).get('token')}); localStorage.setItem('claim-company',result.companyId); router.push('/'); }
      if (mode==='setup') {
        try {
          const result=await api('/api/setup',body);
          localStorage.setItem('claim-company',result.companyId);
          sessionStorage.setItem('claim-focus-company-settings',result.companyId);
          router.push('/settings');
        }
        catch(error) { if(error instanceof ApiError && error.status===401){ router.push('/sign-in?next=%2Fsetup'); return; } throw error; }
      }
    } catch(error) { setMessage((error as Error).message); setSubmitFailed(true); } finally { setBusy(false); }
  }
  return <Frame><Card className="claim-auth"><p className="claim-eyebrow">Your workspace, in order</p><h1 ref={heading} tabIndex={-1}>{titles[mode]}</h1><p className="claim-muted">{mode==='setup' || (mode==='sign-up'&&nextPath==='/setup') ? 'Use the email address you published with in Neander to set up your company.' : mode==='invitation' ? 'Sign in with the invited email and verify it before accepting. Your invitation sets your company and role.' : 'A clear home for your company’s expenses and approvals.'}</p><form ref={form} onSubmit={submit} className="claim-stack">
    {enrollmentToken && <Input name="name" label="Your name" autoComplete="name" maxLength={120}/>}
    {['sign-in','sign-up','forgot-password'].includes(mode) && <div className="claim-stack">
      <Input name="email" label="Email address" type="email" autoComplete="email"
        aria-invalid={enrollmentEmailError?true:undefined} aria-describedby={enrollmentEmailError?'claim-email-error':undefined}/>
      <Notice id="claim-email-error" message={enrollmentEmailError}/>
    </div>}
    {mode==='sign-up'&&!enrollmentToken&&!authNext && <Link href="/sign-up?next=%2Fsetup">Set up a company</Link>}
    {(mode==='sign-in'||mode==='reset-password'||enrollmentToken) && <Input name="password" label={mode==='reset-password' ? 'New password (at least 12 characters)' : 'Password'} type="password" minLength={mode==='sign-in' ? 1:12} maxLength={128} autoComplete={mode==='sign-in'?'current-password':'new-password'}/>}
    {mode==='setup' && <><Input name="name" label="Company name" maxLength={120}/><Currency/><Input name="receiptThresholdMinor" label="Receipt threshold in minor units" aria-describedby="receipt-example" defaultValue="0" pattern="[0-9]{1,15}"/><small id="receipt-example">Example: EUR 10.00 = 1000</small></>}
    {mode==='invitation' && invitationSession===false ? <div className="claim-links"><Link href={authHref('/sign-in')}>Sign in</Link><Link href={authHref('/sign-up')}>Create account</Link></div> : <Button disabled={busy || (mode==='invitation' && invitationSession!==true)} className="claim-primary">{busy?'Working…':mode==='invitation'?'Accept invitation':mode==='setup'?'Create company':mode==='forgot-password'?'Send reset email':mode==='reset-password'?'Save new password':mode==='sign-up'?'Create account':'Sign in'}</Button>}</form>
    {claimError ? <div className="claim-auth-error" ref={setupError} tabIndex={-1}><Notice message={claimError}/></div> : <Notice message={enrollmentEmailError?'':message}/>}
    {mode!=='invitation' && <div className="claim-links">{mode!=='sign-in' && <Link href={authHref('/sign-in')}>Sign in</Link>}<Link href={authHref('/sign-up')} onClick={()=>{setMessage('');setSubmitFailed(false);}}>Create account</Link><Link href="/forgot-password">Forgot password?</Link><Link href="/account">Verify email</Link></div>}</Card></Frame>;
}
export function AuthScreen({mode}:{mode:'sign-in'|'sign-up'|'forgot-password'|'reset-password'|'invitation'|'setup'}) { return <Suspense fallback={<Frame><p>Loading…</p></Frame>}><AuthScreenContent mode={mode}/></Suspense>; }
type WorkspaceUser = { name:string; email:string; emailVerified:boolean };
type WorkspaceData = { user:WorkspaceUser; companies:Company[] };

export function useWorkspace() {
  const [companies,setCompanies]=useState<Company[]>([]),[selected,setSelected]=useState(''),[user,setUser]=useState<WorkspaceUser|null>(null),[message,setMessage]=useState(''),[loaded,setLoaded]=useState(false);
  const load=useCallback(async(shouldApply?:(workspace?:WorkspaceData)=>boolean)=>{
    try {
      const result:WorkspaceData=await api('/api/me');
      if(shouldApply && !shouldApply(result))return;
      setCompanies(result.companies);setUser(result.user);setMessage('');
      const stored=localStorage.getItem('claim-company');
      setSelected(result.companies.find(c=>c.company_id===stored)?.company_id??result.companies[0]?.company_id??'');
    }catch(error) {
      if(shouldApply && !shouldApply())return;
      if (error instanceof ApiError && error.status===401) {
        setUser(null);setCompanies([]);setSelected('');setMessage('You are not signed in. Sign in or create an account to open your workspace.');
      } else setMessage((error as Error).message);
    } finally {setLoaded(true);}
  },[]);
  useEffect(()=>{ void Promise.resolve().then(()=>load()); },[load]);
  function choose(value:string) {localStorage.setItem('claim-company',value);setSelected(value);}
  return {companies,selected,choose,user,message,setMessage,loaded,load};
}
export function CompanyPicker({companies,selected,choose}: {companies:Company[];selected:string;choose:(value:string)=>void}) {return <label className="claim-field claim-company-picker">Active company<select value={selected} onChange={event=>choose(event.target.value)}>{companies.map(c=><option key={c.company_id} value={c.company_id}>{c.name} · {c.role}</option>)}</select></label>;}
export function Workspace() {
  const state=useWorkspace();
  return <Frame><p className="claim-eyebrow">Neander Expense Management workspace</p><h1>{state.user?`Hello, ${state.user.name}`:'Welcome to Neander Expense Management'}</h1><p className="claim-muted">{state.companies.find(c=>c.company_id===state.selected)?.role==='employee' ? 'Add receipts, submit expense reports and follow their review.' : 'Manage expense policies and see reports through review.'}</p><Notice message={state.message}/>{!state.loaded?<p>Loading your workspace…</p>:state.user?!state.selected?<section className="claim-card"><h2>Your company starts here</h2><div className="claim-links"><Link className="claim-link-button" href="/setup">Set up a company</Link><p>Accept the invitation from your email</p></div></section>:<><CompanyPicker {...state}/><div className="claim-grid">{state.companies.find(c=>c.company_id===state.selected)?.role==='admin'&&<><section className="claim-card"><h2>{state.companies.find(c=>c.company_id===state.selected)?.name || 'Create your company'}</h2><p>Manage your currency, receipt rules, categories and cost centers.</p><Link className="claim-link-button" href="/settings">Open company settings</Link></section><section className="claim-card"><h2>A place for every role</h2><p>Invite your colleagues and assign the teams and managers who support them.</p><Link href="/settings#invitations">Manage invitations →</Link></section></>}<section className="claim-card"><h2>Expense reports</h2><p>Build draft reports, attach receipts and review local extraction and expense flags.</p><Link href="/claims">Open expense reports →</Link></section></div></>:<div className="claim-card"><h2>Your company starts here</h2><p>Sign in or create an account to join your company. Company owners can set up expense policies. If you were invited, open the invitation from your email.</p><div className="claim-links"><Link className="claim-link-button" href="/sign-in">Sign in</Link><Link href="/sign-up">Create account</Link></div></div>}</Frame>;
}
export function SettingsScreen() {
  const state=useWorkspace(),[settings,setSettings]=useState<Settings|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const sequence=useRef(0);
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    if(state.selected&&sessionStorage.getItem('claim-focus-company-settings')===state.selected){
      sessionStorage.removeItem('claim-focus-company-settings');
      heading.current?.focus();
    }
  },[state.selected]);
  const refresh=useCallback(async()=>{ const current=++sequence.current; if(!state.selected)return;setSettings(null);try{const result=await api('/api/settings',undefined,state.selected);if(current===sequence.current)setSettings(result);}catch(error){if(current===sequence.current)setNotice((error as Error).message);}},[state.selected]);
  useEffect(()=>{void Promise.resolve().then(refresh);},[refresh]);
  async function save(event:FormEvent<HTMLFormElement>,action:string,extra:Record<string,unknown>={}) { const body=fields(event);setBusy(true);setNotice('');try{await api('/api/settings',{...body,action,...extra},state.selected);setNotice('Saved.');await refresh();}catch(error){setNotice((error as Error).message);}finally{setBusy(false);} }
  async function perform(body:Record<string,unknown>) {setBusy(true);try{const result=await api('/api/settings',body,state.selected);const reclaimed=result.reclaimed as {receipts:number}|undefined;setNotice(reclaimed ? (reclaimed.receipts===1 ? 'Removed one unused receipt.' : `Removed ${reclaimed.receipts} unused receipts.`) : 'Saved.');await refresh();}catch(error){setNotice((error as Error).message);}finally{setBusy(false);}}
  return <Frame><p className="claim-eyebrow">Company administration</p><h1 ref={heading} tabIndex={-1}>Company settings</h1><p className="claim-muted">Build the foundation for clearer expense decisions.</p><Notice message={state.message||notice}/>{!state.loaded?<p>Loading your workspace…</p>:!state.user?<p><Link href="/sign-in">Sign in</Link> to manage your company.</p>:!state.selected?<p><Link href="/setup">Set up a company</Link> or accept the invitation in your email.</p>:<><CompanyPicker {...state}/>{settings?.company.id===state.selected && <><section className="claim-card"><h2>Company policy</h2><p>Receipt thresholds use the company’s minor units. Equality requires a receipt. Currency changes apply to future reports.</p>{settings.role==='admin'?<form key={`${state.selected}-${settings.company.version}`} onSubmit={e=>save(e,'policy',{version:settings.company.version})} className="claim-form-grid"><Input name="name" label="Company name" defaultValue={settings.company.name} maxLength={120}/><Currency value={settings.company.currency}/><Input name="receiptThresholdMinor" label="Receipt threshold (minor units)" defaultValue={settings.company.receipt_threshold_minor} pattern="[0-9]{1,15}"/><button disabled={busy} className="claim-primary">Save policy</button></form>:<p>{settings.company.name} · {settings.company.currency} · Receipt threshold {settings.company.receipt_threshold_minor} minor units. Your role is {settings.role}; an administrator manages settings.</p>}</section>
    {settings.role==='admin' && <>
      <section className="claim-card"><h2>Receipt storage</h2><details>
        <summary>Free space used by removed expenses</summary>
        <p>Permanently remove unused receipts from removed expenses, including in submitted and archived reports. Receipts used as evidence for a saved value or submitted revision are kept.</p>
        <button type="button" disabled={busy} onClick={()=>void perform({action:'reclaimDraftReceipts',confirm:true})}>Permanently remove unused receipts</button>
      </details>{Boolean(settings.inactiveDrafts?.length)&&<details>
        <summary>Free space from an inactive member’s draft</summary>
        <p>This permanently removes unused receipts from the selected draft. Receipts used as evidence for a saved value or submitted revision are kept.</p>
        <form className="claim-form-grid" onSubmit={e=>{const {reportId}=fields(e);void perform({action:'reclaimDraftReceipts',confirm:true,reportId});}}>
          <label className="claim-field">Draft report<select name="reportId" required>
            <option value="">Choose a draft</option>
            {settings.inactiveDrafts?.map(draft=><option key={draft.id} value={draft.id}>{draft.title} · {draft.owner} · {draft.receipts} to remove</option>)}
          </select></label>
          <button type="submit" disabled={busy}>Permanently remove selected receipts</button>
        </form>
      </details>}</section>
      <section className="claim-card"><h2>Category review thresholds</h2><p>Optional limits in company minor units. Expenses above the limit need a review reason.</p>{settings.categories?.map(category=><form key={category.id+'threshold'+category.threshold_minor} onSubmit={e=>save(e,'categoryThreshold',{id:category.id})} className="claim-form-grid"><Input name="thresholdMinor" label={category.name+' threshold (blank: no limit)'} defaultValue={category.threshold_minor||''} pattern="[0-9]{0,15}"/><button disabled={busy}>Save threshold</button></form>)}</section>

      <div className="claim-grid">{([['category','Categories',settings.categories],['costCenter','Cost centers',settings.costCenters],['team','Teams',settings.teams]] as const).map(([action,title,items])=><section className="claim-card" key={action}><h2>{title}</h2><form onSubmit={e=>save(e,action)} className="claim-stack"><Input name="name" label={`New ${action==='costCenter'?'cost center':action}`} maxLength={120}/><button disabled={busy}>Add</button></form><ul className="claim-records">{items?.map(item=><li key={item.id}><form onSubmit={e=>save(e,action,{id:item.id,active:item.active})}><label className="claim-field">Name<input name="name" defaultValue={item.name} required maxLength={120}/></label><div className="claim-links"><button disabled={busy}>Rename</button><button type="button" disabled={busy} onClick={()=>perform({action,id:item.id,name:item.name,active:!item.active})}>{item.active?'Deactivate':'Restore'}</button></div></form></li>)}</ul></section>)}</div>
      <section className="claim-card"><h2>People & permissions</h2><p>The company always keeps at least one active administrator. Changes take effect immediately.</p><div className="claim-people">{settings.people?.map(person=><form className="claim-person" key={`${person.id}-${person.version}`} onSubmit={e=>{const data=fields(e);void perform({action:'member',id:person.id,version:person.version,role:data.role,active:data.active==='on'});}}><div><strong>{person.name}</strong><p className="claim-muted">{person.email}</p></div><Role value={person.role}/><label className="claim-checkbox"><input type="checkbox" name="active" defaultChecked={person.active}/> Active</label><button disabled={busy}>Update member</button></form>)}</div></section>
      <section className="claim-card"><h2>Team assignments</h2><form onSubmit={e=>{const data=fields(e);void perform({action:'assignment',...data,manager:data.manager==='on'});}} className="claim-form-grid"><label className="claim-field">Team<select name="teamId" required><option value="">Choose a team</option>{settings.teams?.filter(t=>t.active).map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label><label className="claim-field">Person<select name="memberId" required><option value="">Choose a person</option>{settings.people?.filter(p=>p.active).map(p=><option key={p.id} value={p.id}>{p.name} ({p.role})</option>)}</select></label><label className="claim-checkbox"><input type="checkbox" name="manager"/> Manages this team (manager/admin role required)</label><button disabled={busy}>Save assignment</button></form><ul className="claim-records">{settings.assignments?.map(a=><li key={`${a.team_id}-${a.member_id}`}><span>{settings.people?.find(p=>p.id===a.member_id)?.name} · {settings.teams?.find(t=>t.id===a.team_id)?.name} {a.manager?'· Manager':''}</span><button disabled={busy} onClick={()=>perform({action:'assignment',teamId:a.team_id,memberId:a.member_id,manager:false,remove:true})}>Remove</button></li>)}</ul></section>
      <section className="claim-card"><h2>Email delivery</h2><p>Provider acceptance does not confirm inbox delivery. Neander can retry an uncertain submission, which may produce two copies.</p><ul className="claim-records">{settings.deliveries?.map(job=><li key={job.id}><span>{job.status.replaceAll('_',' ')} · {job.attempts}/5 queue requests<small>{job.last_error}</small></span>{job.retryable&&<button disabled={busy} onClick={()=>perform({action:'retryDelivery',id:job.id})}>Retry delivery</button>}</li>)}</ul>{!settings.deliveries?.length&&<p>No company email jobs yet.</p>}</section>
      <section className="claim-card" id="invitations"><h2>Invite a colleague</h2><p>Invitations expire in seven days. The recipient must verify their email. Sending a new invitation revokes older open invitations for that address.</p>{settings.emailDelivery && <Notice message={settings.emailDelivery.configured?`Email queue: ${settings.emailDelivery.pending} pending, ${settings.emailDelivery.retrying} retrying. Neander checks queued deliveries regularly.`:'Neander email is not available yet. Invitations stay queued.'}/>}<form onSubmit={e=>save(e,'invite')} className="claim-form-grid"><Input name="email" label="Email address" type="email"/><Role/><label className="claim-field">Team (optional)<select name="teamId"><option value="">No team</option>{settings.teams?.filter(t=>t.active).map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label><button disabled={busy} className="claim-primary">Queue invitation</button></form><ul className="claim-records">{settings.invitations?.map(i=><li key={i.id}><span>{i.email} · {i.role}<small>{i.accepted_at?'Accepted':i.revoked_at?'Revoked':`Expires ${new Date(i.expires_at).toLocaleDateString()}`}</small></span>{!i.accepted_at&&!i.revoked_at&&<button disabled={busy} onClick={()=>perform({action:'revokeInvitation',id:i.id})}>Revoke</button>}</li>)}</ul></section>
    </>}
  </>}</>}</Frame>;
}
export function AccountScreen() {
  const router=useRouter();
  const state=useWorkspace(),[sessions,setSessions]=useState<{id:string;token:string;userAgent?:string;createdAt:string;expiresAt:string}[]>([]),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const loadSessions=useCallback(async()=>{try{setSessions(await api('/api/auth/list-sessions'));}catch(error){setNotice((error as Error).message);}},[]);
  useEffect(()=>{void Promise.resolve().then(loadSessions);},[loadSessions]);
  async function run(path:string,body:unknown,message:string) {setBusy(true);setNotice('');try{await api(path,body);setNotice(message);await state.load();await loadSessions();}catch(error){setNotice((error as Error).message);}finally{setBusy(false);}}
  return <Frame><p className="claim-eyebrow">Your account</p><h1>Account & security</h1><Notice message={state.message||notice}/>{!state.loaded?<p>Loading your workspace…</p>:state.user?<><section className="claim-card"><h2>{state.user.name}</h2><p>{state.user.email} · {state.user.emailVerified?'Verified':'Email verification required for invitations'}</p>{!state.user.emailVerified&&<button disabled={busy} onClick={()=>run('/api/auth/send-verification-email',{email:state.user!.email,callbackURL:window.location.origin+'/account'},'Verification email queued. Check your inbox.')}>Send verification email</button>}<button disabled={busy} onClick={async()=>{try{await api('/api/auth/sign-out',{});router.push('/sign-in');}catch(error){setNotice((error as Error).message);}}}>Sign out</button></section><section className="claim-card"><h2>Change password</h2><p>Changing your password revokes every other session.</p><form className="claim-form-grid" onSubmit={e=>{const data=fields(e);void run('/api/auth/change-password',data,'Password changed. Other sessions have been revoked.');}}><Input name="currentPassword" label="Current password" type="password" autoComplete="current-password"/><Input name="newPassword" label="New password (at least 12 characters)" type="password" minLength={12} maxLength={128} autoComplete="new-password"/><button disabled={busy} className="claim-primary">Change password</button></form></section><section className="claim-card"><h2>Your sessions</h2><p>Revoke access on a device you no longer use. Revoking this device signs you out here too.</p><ul className="claim-records">{sessions.map(s=><li key={s.id}><span>{s.userAgent||'Unknown device'}<small>Started {new Date(s.createdAt).toLocaleString()} · Expires {new Date(s.expiresAt).toLocaleString()}</small></span><button disabled={busy} onClick={()=>run('/api/auth/revoke-session',{token:s.token},'Session revoked.')}>Revoke</button></li>)}</ul></section><Link href="/setup">Set up a new company</Link></>:<p><Link href="/sign-in">Sign in</Link> to view your account.</p>}</Frame>;
}
