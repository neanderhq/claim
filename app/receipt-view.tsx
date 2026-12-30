'use client';
import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Shimmer } from '../components/house/motion';
import { cn } from '../lib/utils';
import type { Receipt } from './claims-api';

const shown=['image/jpeg','image/png','application/pdf'];

/** The receipt itself. The server checks access for each file, and it is kept in this window only while it is open. */
export function ReceiptView({receipt,company,className}:{receipt:Receipt;company:string;className?:string}) {
  const [file,setFile]=useState<{id:string;url?:string;error?:string}|null>(null),[round,setRound]=useState(0);
  const {id,mime,filename}=receipt;
  useEffect(()=>{
    const stop=new AbortController();
    let url='';
    fetch(`/api/receipts/${id}`,{headers:{'x-claim-company':company},signal:stop.signal}).then(async response=>{
      if(!response.ok)throw new Error((await response.json()).error);
      if(!shown.includes(mime))throw new Error('This kind of file cannot be shown here. Download it instead.');
      const bytes=await response.arrayBuffer();
      if(stop.signal.aborted)return;
      url=URL.createObjectURL(new Blob([bytes],{type:mime}));
      setFile({id,url});
    }).catch(error=>{if(!stop.signal.aborted)setFile({id,error:error instanceof TypeError?'The receipt could not be loaded. Check your connection.':(error as Error).message});});
    return()=>{stop.abort();if(url)URL.revokeObjectURL(url);};
  },[id,mime,company,round]);
  const ready=file?.id===id?file:null;
  return <figure className={cn('m-0 flex min-h-0 min-w-0 flex-col gap-2',className)}>
    <figcaption className="flex min-w-0 flex-none items-center justify-between gap-2 text-sm"><span className="truncate font-medium" title={filename}>{filename}</span>
      {ready?.url&&<Button asChild size="sm" variant="ghost"><a href={ready.url} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true"/>Open in a new tab</a></Button>}</figcaption>
    {ready?.error?<div role="alert" className="grid justify-items-start gap-3 rounded-lg border p-4 text-sm"><p>{ready.error}</p><Button type="button" size="sm" variant="outline" onClick={()=>{setFile(null);setRound(value=>value+1);}}>Try again</Button></div>
      :!ready?<div role="status" aria-label={`Loading ${filename}…`} className="min-h-64 flex-1"><Shimmer className="size-full min-h-64 rounded-lg"/></div>
      :mime==='application/pdf'?<iframe src={ready.url} title={`Receipt ${filename}`} className="min-h-[60dvh] w-full flex-1 rounded-lg border bg-white"/>
      // A photo from this browser's memory; there is nothing for an image service to make smaller.
      // eslint-disable-next-line @next/next/no-img-element
      :<div className="flex min-h-0 flex-1 overflow-auto rounded-lg border bg-muted p-2"><img src={ready.url} alt={`Receipt ${filename}`} className="m-auto h-auto max-w-full shrink-0"/></div>}
  </figure>;
}
