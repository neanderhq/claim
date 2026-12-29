'use client';
import Link from 'next/link';
import { useEffect, useRef, type ReactNode, type Ref } from 'react';
import { SlideMark } from '../components/house/motion';

export const settingsSections=[
  ['policy','Company policy'],['categories','Categories'],['cost-centers','Cost centers'],['teams','Teams'],['assignments','Team assignments'],
  ['people','People & permissions'],['invitations','Invitations'],['email','Email delivery'],['storage','Receipt storage'],
] as const;
export type SettingsSection=typeof settingsSections[number][0];

/** The settings pages share one title and one list of sections. Only administrators have more than the policy. */
export function SettingsFrame({current,admin,headingRef,children}:{current:string;admin:boolean;headingRef?:Ref<HTMLHeadingElement>;children:ReactNode}) {
  const sections=useRef<HTMLElement>(null);
  // On a phone the list scrolls sideways, so bring the open section into view.
  useEffect(()=>{
    const list=sections.current,open=list?.querySelector<HTMLElement>('[aria-current]');
    if(list&&open)list.scrollLeft=open.offsetLeft-(list.clientWidth-open.offsetWidth)/2;
  },[current,admin]);
  return <>
    <div data-page-heading=""><div><h1 ref={headingRef} tabIndex={-1} className="outline-none">Company settings</h1><p>{admin?'Policy, people and lists for this company.':'An administrator manages these settings.'}</p></div></div>
    <div className="flex min-w-0 flex-col gap-6 min-[901px]:flex-row min-[901px]:gap-10">
      {admin&&<nav ref={sections} aria-label="Settings" className="claim-sections" data-slide-track=""><SlideMark className=""/>
        {settingsSections.map(([id,label])=><Link key={id} href={id==='policy'?'/settings':`/settings?section=${id}`} aria-current={current===id?'page':undefined}>{label}</Link>)}
        <Link href="/recovery" aria-current={current==='recovery'?'page':undefined}>Backup and restore</Link>
      </nav>}
      <div className="min-w-0 flex-1"><div className="max-w-3xl">{children}</div></div>
    </div>
  </>;
}
