'use client';
import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import { CircleCheck, Inbox, X, type LucideIcon } from 'lucide-react';
import { AlertDialog } from 'radix-ui';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import type { Tone } from '../components/ui/badge';
import { SlideMark } from '../components/house/motion';
import { amountMinor, decimalAmount, exponent } from '../lib/expense-money';
import { cn } from '../lib/utils';

const day=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
const moment=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
/** A calendar day, such as an expense date. It has no time zone. */
export const formatDay=(value?:string|null)=>value?day.format(new Date(value.slice(0,10)+'T00:00:00Z')):'—';
/** A moment in time, in the reader's own time zone. */
export const formatTime=(value:string)=>moment.format(new Date(value));

const states:Record<string,[string,Tone]>={
  draft:['Draft','neutral'],submitted:['Submitted','info'],manager_review:['Manager review','info'],finance_review:['Finance review','info'],
  changes_requested:['Changes requested','warning'],approved:['Approved','success'],exported:['Exported','success'],archived:['Archived','neutral'],
};
export const reportStates=Object.keys(states);
export function stateLabel(state:string){return states[state]?.[0]??state.replaceAll('_',' ').replace(/^\w/,letter=>letter.toUpperCase());}
export const stateTone=(state:string):Tone=>states[state]?.[1]??'neutral';
export const roleLabel=(role:string)=>role.charAt(0).toUpperCase()+role.slice(1);

/** A message inside the page or a dialog. The text is the only content, so it can be read on its own. */
export function Notice({message,id,className}:{message:string;id?:string;className?:string}) {
  return message?<p id={id} role="status" aria-live="polite" data-content-enter="" className={cn('m-0 rounded-lg bg-muted px-3 py-2 text-sm [overflow-wrap:anywhere]',className)}>{message}</p>:null;
}

/** The result of an action, over the page so nothing moves. Inside a drawer it sits above the drawer's buttons. */
export function Toast({message,id,good=false,close}:{message:string;id:string;good?:boolean;close:()=>void}) {
  return <div data-content-enter="" className="fixed right-4 bottom-4 z-40 flex max-w-[min(26rem,calc(100vw-2rem))] items-center gap-2 rounded-xl border bg-popover py-2 pr-2 pl-4 text-sm text-popover-foreground shadow-lg max-sm:top-16 max-sm:bottom-auto in-data-[drawer]:static in-data-[drawer]:mx-6 in-data-[drawer]:my-3 in-data-[drawer]:max-w-none in-data-[drawer]:flex-none in-data-[drawer]:shadow-none">
    {good&&<CircleCheck aria-hidden="true" data-widget-icon="complete" className="size-4 shrink-0"/>}
    <p id={id} role="status" aria-live="polite" className="min-w-0 flex-1 [overflow-wrap:anywhere]">{message}</p>
    <Button type="button" variant="ghost" size="icon-sm" aria-label="Dismiss message" onClick={close}><X aria-hidden="true"/></Button>
  </div>;
}

/** A label above its control. The label wraps the control, so a press on either reaches it. */
export function Field({label,hint,className,children}:{label:string;hint?:string;className?:string;children:ReactNode}) {
  return <div className={cn('min-w-0',className)}><label className="claim-field">{label}{children}</label>{hint&&<p className="mt-1.5 text-xs text-muted-foreground">{hint}</p>}</div>;
}
export function TextField({label,hint,className,...props}:ComponentProps<typeof Input>&{label:string;hint?:string}) {
  return <Field label={label} hint={hint} className={className}><Input {...props}/></Field>;
}

/** What a person types as money, such as 25.00 or 25,00, in the smallest unit of its currency. It throws what is wrong. */
export const typedMinor=(value:unknown,currency:string)=>amountMinor(String(value).trim().replace(',','.'),currency).toString();
export function MoneyField({minor,currency,label,...props}:Omit<ComponentProps<typeof TextField>,'defaultValue'>&{minor:string|null;currency:string}) {
  return <TextField label={`${label} (${currency})`} inputMode="decimal" maxLength={20} placeholder={decimalAmount(10n**BigInt(exponent(currency))*25n,currency)} defaultValue={minor===null?'':decimalAmount(minor,currency)} {...props}/>;
}

export type Choice={value:string;label:string};
/** The choice "none" of a list. A list cannot hold an empty value, so read it with `chosen`. */
export const none='none';
export const chosen=(value:unknown)=>value===none?'':value;
export const currencies=Intl.supportedValuesOf('currency').map(value=>({value,label:value}));
/** One choice from a list. It sends its value with the form under `name`. */
export function SelectField({label,hint,className,options,placeholder,...props}:{label:string;hint?:string;className?:string;options:Choice[];placeholder?:string;name?:string;defaultValue?:string;value?:string;onValueChange?:(value:string)=>void;required?:boolean}) {
  const id=useId();
  return <div className={cn('grid min-w-0 gap-2',className)}><label htmlFor={id} className="text-sm font-medium">{label}</label>
    <Select {...props}><SelectTrigger id={id}><SelectValue placeholder={placeholder}/></SelectTrigger>
      <SelectContent>{options.map(option=><SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select>
    {hint&&<p className="text-xs text-muted-foreground">{hint}</p>}</div>;
}
export function CheckField({label,...props}:ComponentProps<'input'>&{label:string}) {
  return <label className="flex min-h-9 w-fit cursor-pointer items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-4 shrink-0" {...props}/>{label}</label>;
}

/** Two or three views of the same list. The surface glides to the pressed one. */
export function Segments({label,value,items,onChange}:{label:string;value:string;items:{value:string;label:string;count?:number}[];onChange:(value:string)=>void}) {
  return <div role="group" aria-label={label} data-slide-track="" className="inline-flex h-9 w-fit max-w-full items-center rounded-lg bg-muted p-0.5 max-md:h-11">
    <SlideMark className="rounded-md bg-card shadow-sm dark:bg-[#3a3a3a]"/>
    {items.map(item=><button key={item.value} type="button" aria-pressed={value===item.value} onClick={()=>onChange(item.value)}
      className="inline-flex h-full cursor-pointer items-center rounded-md px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground aria-pressed:text-foreground">
      {item.label}{Boolean(item.count)&&<><span className="sr-only">, {item.count}</span><span data-count-badge="" aria-hidden="true">{item.count!>99?'99+':item.count}</span></>}</button>)}
  </div>;
}

export function EmptyState({icon:Icon=Inbox,title,children,action,compact=false}:{icon?:LucideIcon;title:string;children?:ReactNode;action?:ReactNode;compact?:boolean}) {
  return <div data-empty-state="" data-content-enter="" className={cn('flex flex-col items-center gap-3 px-6 text-center',compact?'py-8':'py-14')}>
    <span aria-hidden="true" className="grid size-10 place-items-center rounded-full bg-(--nav-active) text-primary dark:text-[#93c5fd]"><Icon className="size-5"/></span>
    <div className="grid gap-1"><p data-empty-title="" className="m-0 text-base font-semibold">{title}</p>{children&&<p className="m-0 max-w-md text-sm text-muted-foreground">{children}</p>}</div>
    {action}
  </div>;
}

/** Asks before something that cannot be taken back. Cancel has the focus. */
export function Confirm({trigger,open,onOpenChange,title,description,action,cancel='Cancel',onConfirm}:{trigger?:ReactNode;open?:boolean;onOpenChange?:(open:boolean)=>void;title:string;description:string;action:string;cancel?:string;onConfirm:()=>void}) {
  return <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
    {trigger&&<AlertDialog.Trigger asChild>{trigger}</AlertDialog.Trigger>}
    <AlertDialog.Portal>
      <AlertDialog.Overlay data-motion="overlay" className="fixed inset-0 z-50 bg-black/50"/>
      <AlertDialog.Content data-slot="alert-dialog-content" data-motion="dialog" className="fixed inset-0 z-50 m-auto grid h-fit max-h-[calc(100dvh-2rem)] w-full max-w-[min(28rem,calc(100%-2rem))] gap-5 overflow-y-auto border bg-card p-6 text-card-foreground shadow-lg outline-none">
        <div className="grid gap-1.5"><AlertDialog.Title className="text-lg leading-7 font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</AlertDialog.Title>
          <AlertDialog.Description className="text-sm text-muted-foreground">{description}</AlertDialog.Description></div>
        <div className="flex flex-wrap justify-end gap-2">
          <AlertDialog.Cancel asChild><Button type="button" variant="outline">{cancel}</Button></AlertDialog.Cancel>
          <AlertDialog.Action asChild><Button type="button" variant="destructive" onClick={onConfirm}>{action}</Button></AlertDialog.Action>
        </div>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>;
}

/** Keeps what an overlay shows while it closes, so it never empties before it is gone. */
export function useLast<T>(value:T|null) {
  const [last,setLast]=useState(value);
  if(value!==null&&value!==last)setLast(value);
  return value??last;
}
