'use client';
import { useLayoutEffect, useRef } from 'react';
import { LogoLoader } from '../components/house/loader';
import { AppLoader } from '../components/house/motion';
import { BrandMark } from './brand';

// One wait can pass from the app to a page, and from a page to its own data. The next loader then goes on where the last one stopped.
let last:{gone:number;start:CSSNumberish|null;app:boolean}|null=null;
function useOneWait(app:boolean) {
  const box=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const element=box.current!,running=element.getAnimations({subtree:true}),before=last&&performance.now()-last.gone<100?last:null;
    if(before)for(const animation of running)animation.startTime=before.start;
    // The logo of the app that opens stays in the middle of the window until the first page is there.
    const opening=app||Boolean(before?.app);
    if(opening)element.dataset.opening='';
    return()=>{last={gone:performance.now(),start:running[0]?.startTime??null,app:opening};};
  },[app]);
  return box;
}

/** The app opens. */
export function OpeningLoader() {
  return <div ref={useOneWait(true)} className="contents"><AppLoader mark={<BrandMark size={48}/>} label="Loading your workspace…"/></div>;
}
/** A whole page is on its way, or one page of the settings with `inside`. The side panel and header stay. */
export function PageLoader({label,inside=false}:{label:string;inside?:boolean}) {
  return <div ref={useOneWait(false)} data-page-loader={inside?'inside':''}><LogoLoader mark={<BrandMark size={48}/>} label={label}/></div>;
}
