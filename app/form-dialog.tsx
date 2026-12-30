'use client';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '../components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { PendingLabel } from '../components/house/motion';
import { Confirm, Notice } from './parts';

// A short form is part of the address, over the page it was opened from.
function address(form?:string) {
  const url=new URL(window.location.href);
  if(form)url.searchParams.set('open',form);else url.searchParams.delete('open');
  return url.pathname+url.search;
}
export const openForm=(form:string)=>window.history.pushState(null,'',address(form));
export function leaveForm() {if(new URL(window.location.href).searchParams.has('open'))window.history.replaceState(null,'',address());}
export const useOpenForm=()=>useSearchParams().get('open');

/** A form of one to three fields in a small window. Problems are said in the window; a saved form closes it. Typed text is never lost without asking. */
export function FormDialog({form,title,description,action,pending='Saving…',submit,children}:{form:string;title:string;description:string;action:string;pending?:string;submit:(data:Record<string,FormDataEntryValue>)=>Promise<string>;children:ReactNode}) {
  const asked=useOpenForm()===form;
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[typed,setTyped]=useState(false),[asking,setAsking]=useState(false);
  // The Back button takes the form out of the address. With typed text it stays until the person decides.
  const left=typed&&!asked,decided=useRef(false);
  useEffect(()=>{
    if(!typed)return;
    const warn=(event:BeforeUnloadEvent)=>event.preventDefault();
    window.addEventListener('beforeunload',warn);
    return()=>window.removeEventListener('beforeunload',warn);
  },[typed]);
  function done() {decided.current=true;setTyped(false);setAsking(false);setError('');leaveForm();}
  async function send(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy)return;
    const data=Object.fromEntries(new FormData(event.currentTarget).entries());
    setBusy(true);setError('');
    const problem=await submit(data);
    setBusy(false);
    if(problem)setError(problem);else done();
  }
  return <>
    <Dialog open={asked||left} onOpenChange={next=>{if(next||busy)return;if(typed)setAsking(true);else done();}}>
      <DialogContent>
        <form method="post" onSubmit={send} onChange={()=>{decided.current=false;setTyped(true);}} className="grid min-w-0 gap-5">
          <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
          <div className="grid min-w-0 gap-4">{children}<Notice message={error}/></div>
          <DialogFooter><DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancel</Button></DialogClose>
            <Button type="submit" disabled={busy} aria-busy={busy}><PendingLabel busy={busy} label={action} pending={pending}/></Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <Confirm open={asking||(left&&!busy)} onOpenChange={next=>{if(next)return;setAsking(false);if(left&&!decided.current)openForm(form);}} cancel="Keep editing"
      title="Discard what you typed?" description="This form has not been saved." action="Discard" onConfirm={done}/>
  </>;
}
