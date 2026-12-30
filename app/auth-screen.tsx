'use client';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { api, ApiError } from './api-client';
import { BrandMark } from './brand';
import { appName, authTitles } from '../lib/page-titles';
import type { PublicCompany } from '../server/logo';
import { safeNextPath } from './next-path';
import { PageTitle } from './page-title';
import { currencies, SelectField, typedMinor } from './parts';
import '../components/house/auth.css';

export type Mode='sign-in'|'sign-up'|'forgot-password'|'reset-password'|'invitation'|'setup';
const titles:Record<Mode,string>={ 'sign-in':'Welcome back', 'sign-up':'Create your account', 'forgot-password':'Reset your password', 'reset-password':'Choose a new password', invitation:'Join your company',setup:'Set up your company' };
const descriptions:Record<Mode,string>={
  'sign-in':'Sign in to your expenses and approvals.','sign-up':'We’ll email you a link to finish creating it.','forgot-password':'We’ll email you a link to choose a new one.',
  'reset-password':'Use at least 12 characters.',invitation:'Sign in with the invited email and verify it before accepting. Your invitation sets your company and role.',
  setup:'Use the email address you published with in Neander to set up your company.',
};

/** The page around one card, for signing in and for pages that stand alone. */
export function AuthFrame({title,description,options,footer,company,children}:{title:string;description:string;options?:ReactNode;footer?:ReactNode;company?:PublicCompany|null;children:ReactNode}) {
  return <main data-auth-page=""><div data-auth-column="" data-content-enter="">
    <div data-ui="auth-brand"><span data-ui="brand-mark"><BrandMark size={44}/></span><span data-ui="brand-name">{appName}</span></div>
    <section data-auth-card="">{company&&<div className="flex min-w-0 items-center gap-3">
      {/* eslint-disable-next-line @next/next/no-img-element -- served by this app, already at its size */}
      <img src={company.logo} alt="" className="size-10 flex-none rounded-lg object-contain"/><span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{company.name}</span></div>}<header data-auth-heading=""><h1 tabIndex={-1}>{title}</h1><p>{description}</p></header>{children}{options&&<div data-auth-options="">{options}</div>}</section>
    {footer&&<p data-auth-footer="">{footer}</p>}
  </div></main>;
}
function AuthField({label,id,children,...input}:ComponentProps<'input'>&{label:string;id:string}) {
  return <div data-auth-field=""><label htmlFor={id}>{label}</label><input id={id} name={id} required {...input}/>{children}</div>;
}
function PasswordField({label,children,...input}:Omit<ComponentProps<'input'>,'type'>&{label:string}) {
  const [shown,setShown]=useState(false),Icon=shown?EyeOff:Eye;
  return <div data-auth-field=""><label htmlFor="password">{label}</label>
    <input id="password" name="password" required {...input} type={shown?'text':'password'} autoCapitalize="none" spellCheck={false}/>
    <button type="button" data-auth-reveal="" aria-controls="password" aria-label={shown?'Hide password':'Show password'} onClick={()=>setShown(!shown)}><Icon aria-hidden="true"/></button>
    {children}</div>;
}

function AuthScreenContent({mode,inline=false,initialMessage='',company=null,onSignedIn}:{mode:Mode;inline?:boolean;company?:PublicCompany|null;initialMessage?:string;onSignedIn?:()=>Promise<void>}) {
  const router=useRouter();
  const pathname=usePathname(),searchParams=useSearchParams();
  const [message,setMessage]=useState(initialMessage),[busy,setBusy]=useState(false);
  const [submitFailed,setSubmitFailed]=useState(Boolean(initialMessage));
  const [invitationSession,setInvitationSession]=useState<boolean|null>(null);
  const form=useRef<HTMLFormElement>(null);
  const messageBox=useRef<HTMLParagraphElement>(null);
  useEffect(()=>{ if(mode==='invitation') void api('/api/me').then(()=>setInvitationSession(true)).catch(error=>{ if(error instanceof ApiError && error.status===401) setInvitationSession(false); else setMessage((error as Error).message); }); },[mode]);
  const nextPath=safeNextPath(searchParams.get('next'));
  const enrollmentToken=mode==='sign-up' ? searchParams.get('token') : null;
  const enrollmentEmailError=Boolean(enrollmentToken&&message==='This link does not match the email address you entered.');
  const claimError=submitFailed&&(mode==='setup'||nextPath==='/setup')&&!enrollmentEmailError ? message : '';
  const invitationPath=safeNextPath(`${pathname}${searchParams.size?`?${searchParams}`:''}`);
  // Shown in place of a signed-in page, the form leads back to that page.
  const authNext=mode==='invitation'||(inline&&pathname!=='/') ? invitationPath : nextPath;
  const authHref=(path:string)=>authNext ? `${path}?next=${encodeURIComponent(authNext)}` : path;
  const settingUp=mode==='setup'||(mode==='sign-up'&&nextPath==='/setup');
  useEffect(()=>{
    if(mode==='setup'||nextPath==='/setup')form.current?.closest('[data-auth-card]')?.querySelector('h1')?.focus();
  },[mode,nextPath,enrollmentToken]);
  useEffect(()=>{
    if(enrollmentEmailError)form.current?.querySelector<HTMLInputElement>('input[name="email"]')?.focus();
    else if(claimError)messageBox.current?.focus();
  },[enrollmentEmailError,claimError]);
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body=Object.fromEntries(new FormData(event.currentTarget).entries());
    setBusy(true); setMessage(''); setSubmitFailed(false);
    try {
      const destination=safeNextPath(new URLSearchParams(window.location.search).get('next'))||nextPath;
      if (mode==='sign-in') { await api('/api/auth/sign-in/email',body); if(onSignedIn)await onSignedIn(); else router.push(destination || '/'); }
      if (mode==='sign-up') {
        if (enrollmentToken) { await api('/api/auth/complete-sign-up',{...body,token:enrollmentToken}); router.replace(destination || '/'); }
        else { await api('/api/auth/sign-up/email',{email:body.email,callbackURL:window.location.origin+(destination||'/')}); setMessage('Check your email for a link to finish creating your account.'); }
      }
      if (mode==='forgot-password') { await api('/api/auth/request-password-reset',{email:body.email,redirectTo:window.location.origin+'/reset-password'}); setMessage('If an account exists, a reset email has been queued. Check your inbox.'); }
      if (mode==='reset-password') { await api('/api/auth/reset-password',{newPassword:body.password,token:new URLSearchParams(window.location.search).get('token')}); setMessage('Your password is changed and your devices were signed out. You can sign in now.'); }
      if (mode==='invitation') { const result=await api('/api/invitations/accept',{token:new URLSearchParams(window.location.search).get('token')}); localStorage.setItem('claim-company',result.companyId); router.push('/'); }
      if (mode==='setup') {
        try {
          const {receiptThreshold,...rest}=body;
          const result=await api('/api/setup',{...rest,receiptThresholdMinor:typedMinor(receiptThreshold,String(body.currency))});
          localStorage.setItem('claim-company',result.companyId);
          sessionStorage.setItem('claim-focus-company-settings',result.companyId);
          router.push('/settings?section=general');
        }
        catch(error) { if(error instanceof ApiError && error.status===401){ router.push('/sign-in?next=%2Fsetup'); return; } throw error; }
      }
    } catch(error) { setMessage((error as Error).message); setSubmitFailed(true); } finally { setBusy(false); }
  }
  const actions:Record<Mode,[string,string]>={'sign-in':['Sign in','Signing in…'],'sign-up':['Create account',enrollmentToken?'Creating account…':'Sending link…'],'forgot-password':['Send reset email','Sending…'],'reset-password':['Save new password','Saving…'],invitation:['Accept invitation','Joining…'],setup:['Create company','Creating…']};
  const signedOutInvitation=mode==='invitation'&&invitationSession===false;
  const options=mode==='sign-in'?<Link data-action="secondary" href={authHref('/sign-up')}>Create account</Link>
    :mode==='sign-up'&&!enrollmentToken&&!authNext?<Link data-action="secondary" href="/sign-up?next=%2Fsetup" onClick={()=>{setMessage('');setSubmitFailed(false);}}>Set up a company</Link>:null;
  const footer=mode==='sign-in'?'Invited to a company? Open the link in your invitation email.':mode==='invitation'?'Your company’s expenses and approvals in one place.':<>Already have an account? <Link href={authHref('/sign-in')}>Sign in</Link></>;
  return <><PageTitle page={authTitles[mode]}/><AuthFrame title={titles[mode]} description={settingUp?descriptions.setup:enrollmentToken?'Add your name and a password of at least 12 characters.':descriptions[mode]} options={options} footer={footer} company={company}>
    <form ref={form} method="post" onSubmit={submit} data-auth-form="">
      {enrollmentToken&&<AuthField id="name" label="Your name" autoComplete="name" maxLength={120}/>}
      {['sign-in','sign-up','forgot-password'].includes(mode)&&<AuthField id="email" label="Email address" type="email" autoComplete={mode==='sign-in'?'username':'email'} aria-invalid={enrollmentEmailError||undefined} aria-describedby={enrollmentEmailError?'auth-message':undefined}/>}
      {(mode==='sign-in'||mode==='reset-password'||enrollmentToken)&&<PasswordField label={mode==='reset-password'?'New password':'Password'} minLength={mode==='sign-in'?1:12} maxLength={128} autoComplete={mode==='sign-in'?'current-password':'new-password'}>
        {mode==='sign-in'&&<Link data-auth-link="" href="/forgot-password">Forgot password?</Link>}</PasswordField>}
      {mode==='setup'&&<><AuthField id="name" label="Company name" maxLength={120}/>
        <div data-auth-field=""><SelectField name="currency" label="Company currency" defaultValue="EUR" options={currencies}/></div>
        <AuthField id="receiptThreshold" label="Receipt threshold" aria-describedby="receipt-example" defaultValue="0" inputMode="decimal" maxLength={20}><p data-auth-hint="" id="receipt-example">Expenses of this amount or more need a receipt, for example 25.00. With 0, every expense needs one.</p></AuthField></>}
      {message&&<p ref={messageBox} id="auth-message" tabIndex={-1} data-auth-message={submitFailed?'error':'notice'} role="status" aria-live="polite">{message}</p>}
      {signedOutInvitation?<><Link data-action="primary" href={authHref('/sign-in')}>Sign in</Link><Link data-action="secondary" href={authHref('/sign-up')}>Create account</Link></>
        :<button type="submit" data-action="primary" disabled={busy||(mode==='invitation'&&invitationSession!==true)} aria-busy={busy}>{actions[mode][busy?1:0]}</button>}
    </form>
  </AuthFrame></>;
}
export function AuthScreen(props:ComponentProps<typeof AuthScreenContent>) { return <Suspense fallback={<main data-auth-page=""/>}><AuthScreenContent {...props}/></Suspense>; }
