'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Camera, ImageUp, LoaderCircle, Trash2 } from 'lucide-react';
import { Tooltip } from 'radix-ui';
import { Button } from '../components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../components/ui/dropdown-menu';
import { PendingLabel } from '../components/house/motion';
import { SettingRow } from '../components/house/setting-row';
import { isPicture, LOGO_BYTES, LOGO_FILE_BYTES, LOGO_SIDE, logoAddress, logoBackground } from '../lib/logo';
import { api, ApiError } from './api-client';

const unreadable='This file can’t be opened as a picture. Choose a PNG, JPEG or WebP file.';

function sheet(width:number,height=width) {
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  const pen=canvas.getContext('2d');
  if(!pen)throw new Error('No canvas');
  pen.imageSmoothingQuality='high';
  return {canvas,pen};
}
/** Draws the chosen picture anew, whole and in the middle of a small square. Nothing else from the file is kept. Returns a data address, or throws what is wrong. */
async function toLogo(file:File):Promise<string> {
  if(file.size>LOGO_FILE_BYTES)throw new Error('This file is larger than 20 MB. Choose a smaller picture.');
  if(!isPicture(new Uint8Array(await file.slice(0,16).arrayBuffer())))throw new Error(unreadable);
  const address=URL.createObjectURL(file);
  try {
    const picture=new Image();
    picture.src=address;
    await picture.decode();
    const {naturalWidth:width,naturalHeight:height}=picture,long=Math.max(width,height);
    if(!long)throw new Error(unreadable);
    const look=sheet(Math.max(1,Math.round(width/long*96)),Math.max(1,Math.round(height/long*96)));
    look.pen.drawImage(picture,0,0,look.canvas.width,look.canvas.height);
    const {data}=look.pen.getImageData(0,0,look.canvas.width,look.canvas.height),behind=logoBackground(data,look.canvas.width);
    // On a background of ours the logo keeps a little distance from its edge.
    const room=behind?.startsWith('#')?.88:1;
    for(const side of [LOGO_SIDE,384,256,128]) {
      const scale=Math.min(1,side*room/long),square=Math.min(side,Math.ceil(long*scale/room)),{canvas,pen}=sheet(square);
      if(behind){pen.fillStyle=behind;pen.fillRect(0,0,square,square);}
      const wide=Math.max(1,width*scale),tall=Math.max(1,height*scale);
      pen.drawImage(picture,(square-wide)/2,(square-tall)/2,wide,tall);
      const drawn=canvas.toDataURL('image/png');
      if((drawn.length-drawn.indexOf(',')-1)*3/4<=LOGO_BYTES)return drawn;
    }
    throw new Error(unreadable);
  } catch {throw new Error(unreadable);}
  finally {URL.revokeObjectURL(address);}
}

const help='Shown in the side panel, on sign-in and invitation pages, in emails and on exported PDFs. PNG, JPEG or WebP, up to 20 MB. A square picture works best.';
function Tile({name,logo,alt,children}:{name:string;logo:string|null;alt:string;children?:ReactNode}) {
  return <span className={`relative grid size-14 flex-none place-items-center overflow-hidden rounded-lg text-lg font-semibold ${logo?'':'border border-(--edge) bg-muted'}`}>
    {/* eslint-disable-next-line @next/next/no-img-element -- served by this app, already at its size */}
    {logo?<img src={logo} alt={alt} className="size-full object-contain"/>:<span aria-hidden="true">{(name.trim()[0]??'').toUpperCase()}</span>}{children}</span>;
}

/** The first row of General. For administrators the logo itself is the button. `saved` runs once the server has the change. */
export function LogoField({name,version,company,admin,saved}:{name:string;version:string|null;company:string;admin:boolean;saved:()=>Promise<void>}) {
  const input=useRef<HTMLInputElement>(null),picture=useRef<HTMLButtonElement>(null),save=useRef<HTMLButtonElement>(null);
  // Save and Cancel come and go, so the focus moves on once the next one is there.
  const next=useRef<typeof picture|null>(null);
  // Focus that comes back by itself shows no hint. It would cover the picture that was just changed.
  const quiet=useRef(false);
  const [picked,setPicked]=useState<string|null>(null),[error,setError]=useState(''),[status,setStatus]=useState(''),[busy,setBusy]=useState<'open'|'save'|'remove'|null>(null);
  const [menu,setMenu]=useState(false),[hint,setHint]=useState(false);
  const current=logoAddress(version);
  useEffect(()=>{
    if(busy||!next.current?.current)return;
    quiet.current=true;
    next.current.current.focus();
    next.current=null;
  },[busy,picked]);
  if(!admin)return <SettingRow id="company-logo" label="Company logo"><Tile name={name} logo={current} alt="Company logo"/></SettingRow>;

  async function open(file:File|undefined) {
    if(!file)return;
    setBusy('open');setError('');setStatus('');setPicked(null);
    try {setPicked(await toLogo(file));next.current=save;}
    catch(problem) {setError((problem as Error).message);next.current=picture;}
    setBusy(null);
  }
  async function send(kind:'save'|'remove') {
    setBusy(kind);setError('');setStatus('');
    try {
      await api('/api/logo',{image:kind==='save'&&picked?picked.slice(picked.indexOf(',')+1):null},company);
      await saved();
      setPicked(null);setStatus(kind==='save'?'Company logo saved.':'Company logo removed.');next.current=picture;
    } catch(problem) {
      setError(problem instanceof ApiError?problem.message:'The server can’t be reached. Check your connection and try again.');
      next.current=kind==='save'?save:picture;
    }
    setBusy(null);
  }
  function drop() {next.current=picture;setPicked(null);setError('');}
  const choose=()=>{if(!busy)input.current?.click();};
  // Only a saved logo leaves a choice. Without one, or while a new one waits for Save, a press opens the files at once.
  const choice=Boolean(current&&!picked),label=current||picked?'Change logo':'Add logo';
  return <SettingRow id="company-logo" label="Company logo" help={help} error={error} status={status}>
    <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-3 max-md:justify-start">
      {picked&&<div className="flex flex-wrap gap-2 max-md:order-1">
        <Button ref={save} type="button" disabled={busy!==null} onClick={()=>void send('save')}><PendingLabel busy={busy==='save'} label="Save logo" pending="Saving…"/></Button>
        <Button type="button" variant="outline" disabled={busy!==null} onClick={drop}>Cancel</Button></div>}
      <DropdownMenu open={menu} onOpenChange={open=>setMenu(open&&choice&&!busy)}>
        <Tooltip.Provider delayDuration={300}><Tooltip.Root open={hint&&!menu&&!busy} onOpenChange={open=>setHint(open&&!quiet.current)}>
          <Tooltip.Trigger asChild><DropdownMenuTrigger asChild
            onPointerDown={event=>{if(!choice)event.preventDefault();}}
            onKeyDown={event=>{if(choice||!['Enter',' ','ArrowDown'].includes(event.key))return;event.preventDefault();if(event.key!=='ArrowDown')choose();}}>
            <button ref={picture} type="button" data-picture-button="logo" data-busy={busy?'':undefined} aria-label={label} aria-describedby="company-logo-help" aria-disabled={busy!==null}
              {...(!choice&&{'aria-haspopup':undefined,'aria-expanded':undefined})}
              onClick={()=>{if(!choice)choose();}} onBlur={()=>{quiet.current=false;}} onPointerLeave={()=>{quiet.current=false;}}>
              <Tile name={name} logo={picked??current} alt=""><span data-picture-layer="" aria-hidden="true">{busy?<LoaderCircle data-loader="spin"/>:<Camera/>}</span></Tile>
              <span data-picture-badge="" aria-hidden="true"><Camera/></span>
            </button></DropdownMenuTrigger></Tooltip.Trigger>
          <Tooltip.Portal><Tooltip.Content data-side-hint="" sideOffset={8} collisionPadding={8}>{label}</Tooltip.Content></Tooltip.Portal>
        </Tooltip.Root></Tooltip.Provider>
        <DropdownMenuContent align="end" onCloseAutoFocus={()=>{quiet.current=true;}}>
          <DropdownMenuItem onSelect={choose}><ImageUp aria-hidden="true"/>Choose another</DropdownMenuItem>
          <DropdownMenuItem destructive onSelect={()=>void send('remove')}><Trash2 aria-hidden="true"/>Remove logo</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" aria-label="Logo file" hidden onChange={event=>{void open(event.target.files?.[0]);event.target.value='';}}/>
    </div>
  </SettingRow>;
}
