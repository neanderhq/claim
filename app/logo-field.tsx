'use client';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/button';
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
function Tile({name,logo,alt}:{name:string;logo:string|null;alt:string}) {
  return <span className={`grid size-14 flex-none place-items-center overflow-hidden rounded-lg text-lg font-semibold ${logo?'':'border border-(--edge) bg-muted'}`}>
    {/* eslint-disable-next-line @next/next/no-img-element -- served by this app, already at its size */}
    {logo?<img src={logo} alt={alt} className="size-full object-contain"/>:<span aria-hidden="true">{(name.trim()[0]??'').toUpperCase()}</span>}</span>;
}

/** The first row of General. Only administrators get the buttons. `saved` runs once the server has the change. */
export function LogoField({name,version,company,admin,saved}:{name:string;version:string|null;company:string;admin:boolean;saved:()=>Promise<void>}) {
  const input=useRef<HTMLInputElement>(null),choose=useRef<HTMLButtonElement>(null),save=useRef<HTMLButtonElement>(null);
  // The buttons trade places, so the focus moves on once the next one is there.
  const next=useRef<typeof choose|null>(null);
  const [picked,setPicked]=useState<string|null>(null),[error,setError]=useState(''),[status,setStatus]=useState(''),[busy,setBusy]=useState<'open'|'save'|'remove'|null>(null);
  const current=logoAddress(version);
  useEffect(()=>{
    if(busy||!next.current?.current)return;
    next.current.current.focus();
    next.current=null;
  },[busy,picked]);
  if(!admin)return <SettingRow id="company-logo" label="Company logo"><Tile name={name} logo={current} alt="Company logo"/></SettingRow>;

  async function open(file:File|undefined) {
    if(!file)return;
    setBusy('open');setError('');setStatus('');setPicked(null);
    try {setPicked(await toLogo(file));next.current=save;}
    catch(problem) {setError((problem as Error).message);next.current=choose;}
    setBusy(null);
  }
  async function send(kind:'save'|'remove') {
    setBusy(kind);setError('');setStatus('');
    try {
      await api('/api/logo',{image:kind==='save'&&picked?picked.slice(picked.indexOf(',')+1):null},company);
      await saved();
      setPicked(null);setStatus(kind==='save'?'Company logo saved.':'Company logo removed.');next.current=choose;
    } catch(problem) {setError(problem instanceof ApiError?problem.message:'The server can’t be reached. Check your connection and try again.');}
    setBusy(null);
  }
  function drop() {next.current=choose;setPicked(null);setError('');}
  // Every picture on show can be removed: a saved one on the server, a new one that is not saved yet just here.
  return <SettingRow id="company-logo" label="Company logo" help={help} error={error} status={status}>
    <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-3 max-md:justify-start">
      <Tile name={name} logo={picked??current} alt={picked?'Preview of the new logo':'Current logo'}/>
      <div className="flex flex-wrap gap-2">{picked
        ?<><Button ref={save} type="button" disabled={busy!==null} onClick={()=>void send('save')}><PendingLabel busy={busy==='save'} label="Save logo" pending="Saving…"/></Button>
          {current&&<Button type="button" variant="outline" disabled={busy!==null} onClick={drop}>Cancel</Button>}</>
        :<Button ref={choose} type="button" variant="outline" disabled={busy!==null} onClick={()=>input.current?.click()}><PendingLabel busy={busy==='open'} label={current?'Replace':'Upload logo'} pending="Opening…"/></Button>}
        {(picked||current)&&<Button type="button" variant="ghost" disabled={busy!==null} onClick={()=>current?void send('remove'):drop()}><PendingLabel busy={busy==='remove'} label="Remove" pending="Removing…"/></Button>}</div>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" aria-label="Logo file" tabIndex={-1} className="sr-only" onChange={event=>{void open(event.target.files?.[0]);event.target.value='';}}/>
    </div>
  </SettingRow>;
}
