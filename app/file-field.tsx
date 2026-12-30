'use client';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { Camera, FileText, RotateCw, Upload, X } from 'lucide-react';
import { Button } from '../components/ui/button';
import { cn } from '../lib/utils';

export const fileSize=(size:number)=>size<1000?`${size} bytes`:size<1000000?`${Math.round(size/1000)} KB`:`${Number((size/1000000).toFixed(1))} MB`;
const allowed=(file:File,accept:string)=>accept.split(',').some(kind=>kind.startsWith('.')?file.name.toLowerCase().endsWith(kind):file.type===kind);
export type Sending={file:File;percent:number;error?:string};

/** One file: a button, a place to drop it, then its name with a way to take it back. With `sending`, the field shows that upload. */
export function FileField({label,hint,kinds,accept,name,required,disabled,maxBytes,camera=false,anywhere=false,sending,choose,cancel,retry}:{
  label:string;hint:string;kinds:string;accept:string;name?:string;required?:boolean;disabled?:boolean;maxBytes?:number;camera?:boolean;anywhere?:boolean;
  sending?:Sending|null;choose?:(file:File|null)=>void;cancel?:()=>void;retry?:()=>void;
}) {
  const id=useId(),input=useRef<HTMLInputElement>(null),photo=useRef<HTMLInputElement>(null),area=useRef<HTMLDivElement>(null);
  const [kept,setKept]=useState<File|null>(null),[over,setOver]=useState(false),[wrong,setWrong]=useState('');
  const file=sending?.file??kept,problem=sending?.error||wrong,moving=Boolean(sending&&!sending.error);
  function take(next?:File|null) {
    if(!next||disabled||moving)return;
    const refused=!allowed(next,accept)?`${next.name} is not ${kinds}.`:maxBytes&&next.size>maxBytes?`${next.name} is ${fileSize(next.size)}. The limit is ${fileSize(maxBytes)}.`:'';
    if(refused){setWrong(refused);if(input.current)input.current.value='';setKept(null);choose?.(null);return;}
    setWrong('');
    // A dropped file goes into the field that the form sends.
    if(input.current&&input.current.files?.[0]!==next){const list=new DataTransfer();list.items.add(next);input.current.files=list.files;}
    if(!cancel)setKept(next);
    choose?.(next);
  }
  function remove() {
    setWrong('');setKept(null);
    if(input.current)input.current.value='';
    if(cancel)cancel();else choose?.(null);
    requestAnimationFrame(()=>area.current?.querySelector('button')?.focus());
  }
  useDrop(area,anywhere,setOver,take);
  return <div className="grid min-w-0 gap-2"><span id={id} className="text-sm font-medium">{label}</span>
    <div ref={area} role="group" aria-labelledby={id} aria-describedby={`${id}-hint`} data-file-field="" className={cn('relative min-w-0 rounded-lg border transition-colors duration-150',cancel&&'grid min-h-[78px] grid-cols-1 content-center',file?'bg-card':'border-dashed',over&&'border-primary bg-(--nav-active)')}>
      <input ref={input} type="file" name={name} accept={accept} required={required} disabled={disabled} aria-label={label} tabIndex={-1} className="sr-only" onChange={event=>take(event.target.files?.[0])}/>
      {camera&&<input ref={photo} type="file" accept="image/jpeg,image/png" capture="environment" aria-label="Take a photo" tabIndex={-1} className="sr-only" onChange={event=>{take(event.target.files?.[0]);event.target.value='';}}/>}
      {file?<div className="flex items-center gap-3 p-3"><span data-row-icon=""><FileText aria-hidden="true"/></span>
        <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]"><span className={cn('block font-medium',sending&&'truncate')} title={file.name}>{file.name}</span>
          <span className="block text-xs text-muted-foreground tabular-nums">{fileSize(file.size)}{moving&&(sending!.percent<100?` · Uploading ${sending!.percent}%`:' · Saving…')}</span>
          {/* A stopped upload keeps the bar's place, so the row stays still. */}
          {sending&&<span role="progressbar" aria-label={`Uploading ${file.name}`} aria-valuenow={sending.percent} aria-valuemin={0} aria-valuemax={100} data-progress-track="" className={cn('mt-2 block h-2 overflow-hidden rounded-full bg-secondary',!moving&&'invisible')}><span data-progress-fill="neutral" className="block h-full rounded-full transition-[width] duration-150" style={{width:`${sending.percent}%`}}/></span>}</span>
        {sending?.error&&retry&&<Button type="button" size="sm" variant="outline" onClick={retry}><RotateCw aria-hidden="true"/><span className="max-[359px]:sr-only">Try again</span></Button>}
        <Button type="button" variant="ghost" size="icon-sm" aria-label={moving?`Stop uploading ${file.name}`:`Remove ${file.name}`} disabled={disabled} onClick={remove}><X aria-hidden="true"/></Button></div>
        :<div className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3 max-[359px]:gap-x-2 max-[359px]:[&_button]:px-2.5 max-[359px]:[&_svg]:hidden"><Button type="button" variant="outline" disabled={disabled} aria-describedby={`${id}-hint`} onClick={()=>input.current?.click()}><Upload aria-hidden="true"/>Choose a file</Button>
          {camera&&<Button type="button" variant="outline" className="md:hidden" disabled={disabled} onClick={()=>photo.current?.click()}><Camera aria-hidden="true"/>Take a photo</Button>}
          <span className="text-sm text-muted-foreground max-md:hidden">or drop it here</span></div>}
    </div>
    {problem&&<p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{problem}</p>}
    <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>
  </div>;
}

/** Files dropped on the field, or with `anywhere` dropped or pasted anywhere in the window. */
function useDrop(area:RefObject<HTMLElement|null>,anywhere:boolean,setOver:(over:boolean)=>void,take:(file?:File|null)=>void) {
  const latest=useRef(take);
  useEffect(()=>{latest.current=take;});
  useEffect(()=>{
    const target:HTMLElement|Window|null=anywhere?window:area.current;
    if(!target)return;
    const carries=(event:DragEvent)=>event.dataTransfer?.types.includes('Files');
    const enter=(event:Event)=>{if(carries(event as DragEvent)){event.preventDefault();setOver(true);}};
    const leave=(event:Event)=>{const to=(event as DragEvent).relatedTarget as Node|null;if(!to||!(anywhere||area.current?.contains(to)))setOver(false);};
    const drop=(event:Event)=>{if(!carries(event as DragEvent))return;event.preventDefault();setOver(false);latest.current((event as DragEvent).dataTransfer?.files[0]);};
    const paste=(event:Event)=>{const file=(event as ClipboardEvent).clipboardData?.files[0];if(file){event.preventDefault();latest.current(file);}};
    target.addEventListener('dragover',enter);target.addEventListener('dragleave',leave);target.addEventListener('drop',drop);
    if(anywhere)target.addEventListener('paste',paste);
    return()=>{target.removeEventListener('dragover',enter);target.removeEventListener('dragleave',leave);target.removeEventListener('drop',drop);target.removeEventListener('paste',paste);};
  },[area,anywhere,setOver]);
}
