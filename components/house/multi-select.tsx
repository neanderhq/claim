"use client"

import type { ReactNode } from "react"
import { Check, ChevronDown } from "lucide-react"
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui/dropdown-menu"

type Option = { value: string; label: string; /** How it looks: a badge, a person, a colored label. */ show?: ReactNode }

// A short list to tick several of, for filters. It stays open while people tick. Nothing chosen means all.
export function MultiSelect({ name, label, all, many, options, value, onChange, className = "" }: {
  /** Also sends the choice with a plain form. */
  name?: string
  label: string
  /** What it says when closed: "All statuses", the one chosen name, or "2 statuses". */
  all: string
  many: string
  options: readonly Option[]
  value: readonly string[]
  onChange: (value: string[]) => void
  className?: string
}) {
  const chosen = options.filter(option => value.includes(option.value))
  const shown = chosen.length === 0 ? all : chosen.length === 1 ? chosen[0].label : `${chosen.length} ${many}`
  // In the order of the list, so the same choice always gives the same address.
  const change = (changed: string, on: boolean) => onChange(options.map(o => o.value).filter(v => v === changed ? on : value.includes(v)))
  return (
    <>
      {name && chosen.length > 0 && <input type="hidden" name={name} value={chosen.map(option => option.value).join(",")} />}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button type="button" data-slot="select-trigger" data-multi-select="" aria-label={`${label}: ${shown}`} className={className}>
            <span>{chosen.length === 1 ? chosen[0].show ?? shown : shown}</span><ChevronDown aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" aria-label={label} data-multi-list="">
          {options.map(option => {
            const on = value.includes(option.value)
            return (
              <DropdownMenuCheckboxItem key={option.value} checked={on} onSelect={event => event.preventDefault()} onCheckedChange={next => change(option.value, next)}>
                <span data-multi-box="" aria-hidden="true">{on && <Check />}</span>{option.show ?? option.label}
              </DropdownMenuCheckboxItem>
            )
          })}
          {chosen.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={event => { event.preventDefault(); onChange([]) }}>Clear</DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
