'use client';
import { useId, useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Calendar } from '../components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { formatDay } from './parts';

/** Changes a form field from code the way typing does, so the form hears about it. */
export function setField(input:HTMLInputElement,value:string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);
  input.dispatchEvent(new Event('input',{bubbles:true}));
}
function today() {const now=new Date();return new Date(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate()));}

/** An optional calendar day, as YYYY-MM-DD. With `name` it is sent with its form. `bare` keeps its label for screen readers. */
export function DateField({label,hint,name,bare=false,value,defaultValue='',min,max,onChange}:{label:string;hint?:string;name?:string;bare?:boolean;value?:string;defaultValue?:string;min?:string;max?:string;onChange?:(day:string)=>void}) {
  const id=useId(),input=useRef<HTMLInputElement>(null);
  const [own,setOwn]=useState(defaultValue),[open,setOpen]=useState(false);
  const day=value??own,selected=day?new Date(day+'T00:00:00Z'):undefined;
  function pick(next:string) {if(input.current)setField(input.current,next);setOpen(false);}
  return <div className={bare?'min-w-0':'grid min-w-0 gap-2'}><span id={id} className={bare?'sr-only':'text-sm font-medium'}>{label}</span>
    <input ref={input} type="text" name={name} value={day} onChange={event=>{setOwn(event.target.value);onChange?.(event.target.value);}} tabIndex={-1} aria-hidden="true" data-date-value="" className="hidden"/>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><button type="button" data-slot="select-trigger" data-date-field={name??''} aria-labelledby={`${id} ${id}-day`}
        className="flex h-9 w-full min-w-0 cursor-pointer items-center justify-between gap-2 border border-input bg-card px-3 text-left text-sm font-normal transition-[border-color,background-color] duration-150 outline-none max-md:h-11 max-md:text-base">
        <span id={`${id}-day`} className={day?'truncate':'truncate text-muted-foreground'}>{day?formatDay(day):'Choose a day'}</span>{!bare&&<CalendarDays aria-hidden="true" className="size-4 shrink-0 text-muted-foreground"/>}</button></PopoverTrigger>
      <PopoverContent align="start" aria-label={label} className="max-h-(--radix-popover-content-available-height) w-auto overflow-auto p-0"
        onOpenAutoFocus={event=>{
          // Start on the chosen day, or on the day the calendar offers.
          const calendar=event.currentTarget as HTMLElement;
          const target=calendar.querySelector<HTMLElement>('[aria-selected=true] button:not(:disabled)')??calendar.querySelector<HTMLElement>('td button[tabindex="0"]:not(:disabled)');
          if(target){event.preventDefault();target.focus();}
        }}>
        <Calendar mode="single" required timeZone="UTC" today={today()} defaultMonth={selected??today()} selected={selected}
          disabled={date=>{const value=date.toISOString().slice(0,10);return Boolean((min&&value<min)||(max&&value>max));}} onSelect={date=>pick(date.toISOString().slice(0,10))}/>
        {day&&<div className="border-t border-(--edge) p-2"><Button type="button" variant="ghost" size="sm" className="w-full" onClick={()=>pick('')}>Clear</Button></div>}
      </PopoverContent>
    </Popover>
    {hint&&<p className="text-xs text-muted-foreground">{hint}</p>}</div>;
}
