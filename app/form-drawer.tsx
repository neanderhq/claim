'use client';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '../components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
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

/** A short form in the shared drawer. Problems are said in the drawer; a saved form closes it. Typed text is never lost without asking. */
export function FormDrawer({form,title,description,action,pending='Saving…',submit,children}:{form:string;title:string;description:string;action:string;pending?:string;submit:(data:Record<string,FormDataEntryValue>)=>Promise<string>;children:ReactNode}) {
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
      <DialogContent drawer className="min-[641px]:w-[min(calc(100vw-24px),480px)]!">
        <form method="post" onSubmit={send} onChange={()=>{decided.current=false;setTyped(true);}} className="flex min-h-0 flex-1 flex-col">
          <header className="flex-none border-b border-(--edge) px-6 py-4 pr-14"><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></header>
          <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto overscroll-contain px-6 py-5">{children}<Notice message={error}/></div>
          <footer className="flex flex-none flex-wrap justify-end gap-2 border-t border-(--edge) px-6 py-4"><DialogClose asChild><Button type="button" variant="outline" disabled={busy}>Cancel</Button></DialogClose>
            <Button type="submit" disabled={busy} aria-busy={busy}><PendingLabel busy={busy} label={action} pending={pending}/></Button></footer>
        </form>
      </DialogContent>
    </Dialog>
    <Confirm open={asking||(left&&!busy)} onOpenChange={next=>{if(next)return;setAsking(false);if(left&&!decided.current)openForm(form);}} cancel="Keep editing"
      title="Discard what you typed?" description="This form has not been saved." action="Discard" onConfirm={done}/>
  </>;
}
