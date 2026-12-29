'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, type ComponentProps } from 'react';
import { warmPage } from './preload';

const here=(href:string)=>new URL(href,window.location.origin).pathname===window.location.pathname;
/** Another view of the open page: the address changes and nothing is asked of the server for the page itself. */
export function show(href:string) {
  if(window.location.pathname+window.location.search===href)return;
  window.history.pushState(null,'',href);
  window.scrollTo(0,0);
}
export function useGo() {
  const router=useRouter();
  return useCallback((href:string)=>{if(here(href))show(href);else router.push(href);},[router]);
}
/** Loads a page's data after the pointer rests on its link, or as soon as the keyboard reaches it. */
export function useWarm(href:string) {
  const timer=useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  return {
    onPointerEnter:()=>{timer.current=setTimeout(()=>warmPage(href),80);},
    onPointerLeave:()=>clearTimeout(timer.current),
    onFocus:()=>warmPage(href),
  };
}
/** The link for every move inside the app. */
export function AppLink({href,...props}:Omit<ComponentProps<typeof Link>,'href'>&{href:string}) {
  const ahead=useWarm(href);
  return <Link href={href} {...ahead} {...props} onNavigate={event=>{if(here(href)){event.preventDefault();show(href);}}}/>;
}
