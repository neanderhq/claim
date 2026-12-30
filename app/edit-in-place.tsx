'use client';
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Check, Pencil, X } from 'lucide-react';
import { Button } from '../components/ui/button';

function stored(key:string) {try {return sessionStorage.getItem(key);}catch {return null;}}
function store(key:string,value:string|null) {try {if(value===null)sessionStorage.removeItem(key);else sessionStorage.setItem(key,value);}catch {/* Editing works without browser storage. */}}
function Pair({busy,cancel}:{busy:boolean;cancel:()=>void}) {
  return <span className="flex flex-none gap-1"><Button type="submit" variant="ghost" size="icon-sm" aria-label="Save" disabled={busy}><Check aria-hidden="true"/></Button>
    <Button type="button" variant="ghost" size="icon-sm" aria-label="Cancel" disabled={busy} onClick={cancel}><X aria-hidden="true"/></Button></span>;
}
function useEditing(editor:string,start=false) {
  const [editing,setEditing]=useState(start),area=useRef<HTMLDivElement>(null),was=useRef(start);
  // The focus goes into the value, and back to the pencil.
  useLayoutEffect(()=>{
    if(editing===was.current)return;
    was.current=editing;
    const target=area.current?.querySelector<HTMLElement>(editing?editor:'[data-edit]');
    target?.focus();
    if(target instanceof HTMLInputElement)target.select();
  },[editing,editor]);
  return {editing,setEditing,area};
}
const PencilButton=({label,busy,edit}:{label:string;busy:boolean;edit:()=>void})=>
  <Button type="button" data-edit="" variant="ghost" size="icon-sm" className="-my-1 text-muted-foreground" aria-label={label} disabled={busy} onClick={edit}><Pencil aria-hidden="true"/></Button>;

/** The page title, changed where it stands. Typed text waits in this tab until it is saved or cancelled, and shows again when the page comes back. */
export function EditTitle({title,name,maxLength,storageKey,busy,save}:{title:string;name:string;maxLength:number;storageKey:string;busy:boolean;save:(value:string)=>Promise<string>}) {
  const [kept]=useState(()=>stored(storageKey)),{editing,setEditing,area}=useEditing('input',kept!==null&&kept.trim()!==title),[text,setText]=useState(kept??title),[error,setError]=useState('');
  function edit() {setText(stored(storageKey)??title);setError('');setEditing(true);}
  function close() {store(storageKey,null);setEditing(false);}
  async function submit(event:FormEvent) {
    event.preventDefault();
    if(busy)return;
    const value=text.trim();
    if(!value){setError('Enter a title.');return;}
    if(value===title){close();return;}
    const problem=await save(value);
    if(problem)setError(problem);else close();
  }
  return <div ref={area} className="min-w-0"><h1 className={editing?'sr-only':'inline'}>{title}</h1>
    {editing?<form method="post" onSubmit={submit} className="flex max-w-full items-center gap-1">
        <input value={text} aria-label={name} maxLength={maxLength} readOnly={busy} aria-invalid={Boolean(error)||undefined} aria-describedby={error?'title-problem':undefined}
          className="-my-px -ml-[9px] h-[34px] w-[34rem] max-w-full min-w-0 rounded-lg border border-input bg-card px-2 text-2xl font-semibold tracking-[-.025em] outline-none"
          onChange={event=>{setText(event.target.value);store(storageKey,event.target.value);}} onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();close();}}}
          onBlur={event=>{if(!area.current?.contains(event.relatedTarget)&&text.trim()===title)close();}}/>
        <Pair busy={busy} cancel={close}/></form>
      :<span className="ml-1 inline-block align-[1px]"><PencilButton label={`Edit ${name.toLowerCase()}`} busy={busy} edit={edit}/></span>}
    {error&&<p id="title-problem" role="alert" className="text-destructive!">{error}</p>}</div>;
}

/** One value in a list of details. `children` is its field; the form is sent under that field's own name. */
export function EditValue({value,label,busy,save,children}:{value:ReactNode;label:string;busy:boolean;save:(form:FormData)=>Promise<boolean>;children:ReactNode}) {
  const {editing,setEditing,area}=useEditing('button');
  return <div ref={area}>{editing?<form method="post" className="-my-2 flex items-center gap-1" onKeyDown={event=>{if(event.key==='Escape'&&!event.defaultPrevented)setEditing(false);}}
      onSubmit={event=>{event.preventDefault();void save(new FormData(event.currentTarget)).then(saved=>{if(saved)setEditing(false);});}}><div className="min-w-0 flex-1">{children}</div><Pair busy={busy} cancel={()=>setEditing(false)}/></form>
    :<span className="flex min-h-5 items-center gap-1">{value}<PencilButton label={label} busy={busy} edit={()=>setEditing(true)}/></span>}</div>;
}
