"use client"

import * as React from "react"
import { Check, ChevronDown } from "lucide-react"
import { Select as Primitive } from "radix-ui"
import { cn } from "../../lib/utils"

const Select = Primitive.Root
const SelectValue = Primitive.Value

function SelectTrigger({ className, children, ...props }: React.ComponentProps<typeof Primitive.Trigger>) {
  return (
    <Primitive.Trigger data-slot="select-trigger"
      className={cn("flex h-9 w-full min-w-0 cursor-pointer items-center justify-between gap-2 border border-input bg-card px-3 text-left text-sm font-normal transition-[border-color,background-color] duration-150 outline-none disabled:cursor-not-allowed disabled:opacity-50 data-placeholder:text-muted-foreground max-md:h-11 max-md:text-base [&>span]:truncate", className)} {...props}>
      {children}
      <Primitive.Icon asChild><ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={2} /></Primitive.Icon>
    </Primitive.Trigger>
  )
}

function SelectContent({ className, children, ...props }: React.ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content data-slot="select-content" data-motion="popup" position="popper" sideOffset={4} collisionPadding={8}
        className={cn("z-[60] max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) origin-(--radix-select-content-transform-origin) overflow-hidden rounded-[10px] border bg-popover text-popover-foreground shadow-lg", className)} {...props}>
        <Primitive.Viewport className="p-1">{children}</Primitive.Viewport>
      </Primitive.Content>
    </Primitive.Portal>
  )
}

function SelectItem({ className, children, ...props }: React.ComponentProps<typeof Primitive.Item>) {
  return (
    <Primitive.Item data-slot="select-item" className={cn("relative flex min-h-9 cursor-pointer items-center rounded-md py-1.5 pr-8 pl-2 text-sm outline-none select-none data-disabled:opacity-50 data-highlighted:bg-secondary max-md:min-h-11", className)} {...props}>
      <Primitive.ItemText>{children}</Primitive.ItemText>
      <Primitive.ItemIndicator className="absolute right-2"><Check aria-hidden="true" className="size-4" /></Primitive.ItemIndicator>
    </Primitive.Item>
  )
}

export { Select, SelectValue, SelectTrigger, SelectContent, SelectItem }
