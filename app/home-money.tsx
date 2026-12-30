import { CircleCheck, FilePenLine, Hourglass, MessageSquareWarning, type LucideIcon } from 'lucide-react';
import { PanelHeading } from '../components/house/app-shell';
import { Shimmer } from '../components/house/motion';
import { Card } from '../components/ui/card';
import type { Amount, Step } from '../lib/home-totals';
import { AppLink } from './link';
import { money } from './parts';

// The same meaning and color as the status badges.
const looks:Record<string,[LucideIcon,string]>={changes:[MessageSquareWarning,'critical'],drafts:[FilePenLine,'draft'],review:[Hourglass,'warning'],approved:[CircleCheck,'healthy']};
const sum=({minor,currency,incomplete}:Amount)=><>{money(minor.toString(),currency)}{incomplete&&' so far'}</>;
const row='grid list-none grid-cols-2 gap-4 p-0 @min-[832px]:grid-cols-4';

/** One card for each step of a report: how many, and how much money. The whole card opens those reports. */
export function StepCards({currency,steps}:{currency:string;steps:Step[]}) {
  return <section aria-label="Reports by status" className="@container"><ul className={`m-0 ${row}`}>{steps.map(({key,label,states,count,amounts:[first,...others]})=>{
    const [Icon,tone]=looks[key];
    return <li key={key} className="min-w-0"><AppLink href={`/claims?status=${states.join(',')}`} data-step-card="" className="flex h-full flex-col rounded-[14px] border border-(--edge) bg-card p-4 no-underline! sm:p-5">
      <span className="flex min-h-8 items-start justify-between gap-2 text-sm @max-[336px]:flex-col-reverse @max-[336px]:gap-1 text-muted-foreground"><span className="min-w-0 pt-1.5 leading-5">{label}</span><Icon size={32} data-widget-icon="" data-tile="" data-step-tone={tone} aria-hidden="true" className="flex-none"/></span>
      <span className={`mt-2 text-2xl leading-8 font-semibold tracking-tight tabular-nums ${count?'':'text-muted-foreground'}`}>{count.toLocaleString('en')}<small className="text-xs font-normal tracking-normal text-muted-foreground"> {count===1?'report':'reports'}</small></span>
      <span className={`mt-1 text-sm leading-5 tabular-nums [overflow-wrap:anywhere] ${count?'font-medium':'text-muted-foreground'}`}>{first?sum(first):money('0',currency)}</span>
      {others.length>0&&<span className="text-xs leading-5 text-muted-foreground tabular-nums [overflow-wrap:anywhere]">+ {others.length===1?sum(others[0]):`${others.length} more currencies`}</span>}
    </AppLink></li>;})}</ul></section>;
}

/** How the money of one currency is spread over the steps. It adds up to the amounts on the cards. */
export function MoneySplit({currency,steps}:{currency:string;steps:Step[]}) {
  const parts=steps.flatMap(({key,label,amounts})=>amounts.filter(amount=>amount.currency===currency).map(amount=>({key,label,amount}))),filled=parts.filter(part=>part.amount.minor>0n);
  if(filled.length<2)return null;
  const total=filled.reduce((all,part)=>all+part.amount.minor,0n),open=parts.some(part=>part.amount.incomplete),more=steps.some(step=>step.amounts.some(amount=>amount.currency!==currency));
  const notes=[more&&`Only reports in ${currency}.`,open&&'Some expenses have no amount yet.'].filter(Boolean).join(' ');
  return <Card><PanelHeading title="Where the money is" description={notes||undefined} value={sum({minor:total,currency,count:0,incomplete:open})} note="in these reports"/>
    <div className="px-6 pb-5"><div aria-hidden="true" data-progress-track="" data-split-bar="" className="flex h-2 gap-0.5">{filled.map(({key,amount})=><span key={key} data-progress-fill={looks[key][1]} style={{flexGrow:Math.max(Number(amount.minor*10000n/total),1)}}/>)}</div>
      <ul className="m-0 mt-4 flex list-none flex-wrap gap-x-8 gap-y-2 p-0 text-sm">{filled.map(({key,label,amount})=><li key={key} className="flex min-w-0 items-baseline gap-2"><span aria-hidden="true" data-progress-fill={looks[key][1]} className="size-2 flex-none self-center rounded-full"/>
        <span className="min-w-0"><span className="text-muted-foreground">{label}</span> <span className="font-medium tabular-nums [overflow-wrap:anywhere]">{sum(amount)}</span></span></li>)}</ul></div></Card>;
}

/** The place of the cards and the table while the numbers are on their way. */
export function HomeShape() {
  return <div className="grid gap-4"><div className="@container"><div className={row}>{[0,1,2,3].map(item=><Shimmer key={item} className="h-[138px] rounded-[14px]"/>)}</div></div><Shimmer className="h-72 rounded-[14px]"/></div>;
}
