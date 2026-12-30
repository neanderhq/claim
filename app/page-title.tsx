'use client';
import { useEffect } from 'react';
import { pageTitle } from '../lib/page-titles';

/** Keeps the browser tab on this page's title, also when the title of the route arrives later. */
export function PageTitle({page}:{page:string}) {
  useEffect(()=>{
    const wanted=pageTitle(page),apply=()=>{if(document.title!==wanted)document.title=wanted;};
    apply();
    const late=new MutationObserver(apply);
    late.observe(document.head,{childList:true,subtree:true,characterData:true});
    return()=>late.disconnect();
  },[page]);
  return null;
}
