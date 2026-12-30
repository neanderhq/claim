'use client';
import { useEffect, useRef, type ReactNode, type Ref } from 'react';
import { ChartPie, CircleUserRound, Database, KeyRound, Mail, MonitorSmartphone, Settings2, SunMoon, Tags, Users, UsersRound, type LucideIcon } from 'lucide-react';
import { SlideMark } from '../components/house/motion';
import { AppLink } from './link';

type Entry=readonly [id:string,label:string,icon:LucideIcon];
const you=[['profile','Profile',CircleUserRound],['password','Password',KeyRound],['devices','Devices',MonitorSmartphone],['appearance','Appearance',SunMoon]] as const satisfies readonly Entry[];
const company=[
  ['general','General',Settings2],['people','People',Users],['teams','Teams',UsersRound],['categories','Categories',Tags],
  ['cost-centers','Cost centers',ChartPie],['email','Email delivery',Mail],['storage','Storage & backup',Database],
] as const satisfies readonly Entry[];
const entries=[...you,...company];
export type SettingsSection=typeof entries[number][0];
// Pages that became part of another one keep their address.
const moved:Record<string,SettingsSection>={policy:'general',assignments:'teams',invitations:'people',recovery:'storage'};

/** Your own pages are for everyone. A company adds General, and its administrators see the rest. */
export function settingsSection(asked:string,member:boolean,admin:boolean):SettingsSection {
  const id=moved[asked]??asked,open=[...you,...(admin?company:member?company.slice(0,1):[])];
  return open.find(entry=>entry[0]===id)?.[0]??'profile';
}
export const settingsLabel=(id:SettingsSection)=>entries.find(entry=>entry[0]===id)![1];
export const settingsOrder=(id:SettingsSection)=>entries.findIndex(entry=>entry[0]===id);
export const settingsHref=(id:SettingsSection)=>`/settings?section=${id}`;

/** One title and one menu for every settings page. */
export function SettingsFrame({current,member,admin,headingRef,children}:{current:SettingsSection;member:boolean;admin:boolean;headingRef?:Ref<HTMLHeadingElement>;children:ReactNode}) {
  const sections=useRef<HTMLElement>(null);
  // Up to 1100 px the list stands above the page and scrolls sideways, so bring the open section into view.
  useEffect(()=>{
    const list=sections.current,open=list?.querySelector<HTMLElement>('[aria-current]');
    if(list&&open)list.scrollLeft=open.offsetLeft-(list.clientWidth-open.offsetWidth)/2;
  },[current,admin]);
  const groups=[{name:'You',items:you as readonly Entry[]},...(member?[{name:'Workspace',items:(admin?company:company.slice(0,1)) as readonly Entry[]}]:[])];
  return <>
    <div data-page-heading=""><div><h1 ref={headingRef} tabIndex={-1} className="outline-none">Settings</h1><p>{admin?'Your account, and how this company works.':'Your account and your company.'}</p></div></div>
    <div className="flex min-w-0 flex-col gap-6 min-[1101px]:flex-row min-[1101px]:gap-10">
      <nav ref={sections} aria-label="Settings" className="claim-sections" data-stick="" data-slide-track=""><SlideMark className=""/>
        {groups.map(group=><div key={group.name} role="group" aria-label={group.name}><p aria-hidden="true">{group.name}</p>
          {group.items.map(([id,label,Icon])=><AppLink key={id} href={settingsHref(id as SettingsSection)} aria-current={current===id?'page':undefined}><Icon aria-hidden="true"/>{label}</AppLink>)}</div>)}
      </nav>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  </>;
}

/** One part of a settings page: its name, one line about it, and the button that adds to it. */
export function SettingsPart({title,description,action,children}:{title:string;description?:string;action?:ReactNode;children:ReactNode}) {
  return <section aria-label={title} className="[&+section]:mt-8">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3"><div className="min-w-0 flex-[1_1_16rem]"><h2 className="m-0 text-lg leading-7 font-semibold">{title}</h2>{description&&<p className="m-0 text-sm text-muted-foreground">{description}</p>}</div>{action}</div>
    {children}
  </section>;
}
