"use client"

import * as React from "react"
import { DropdownMenu as Menu } from "radix-ui"
import { cn } from "../../lib/utils"

const DropdownMenu = (props: React.ComponentProps<typeof Menu.Root>) => <Menu.Root modal={false} {...props} />
const DropdownMenuTrigger = Menu.Trigger
const DropdownMenuRadioGroup = Menu.RadioGroup

function DropdownMenuContent({ className, sideOffset = 6, ...props }: React.ComponentProps<typeof Menu.Content>) {
  return (
    <Menu.Portal>
      <Menu.Content data-slot="dropdown-menu-content" data-motion="popup" sideOffset={sideOffset} collisionPadding={8}
        className={cn("z-[60] max-h-(--radix-dropdown-menu-content-available-height) min-w-44 origin-(--radix-dropdown-menu-content-transform-origin) overflow-y-auto rounded-[10px] border bg-popover p-1 text-popover-foreground shadow-lg", className)} {...props} />
    </Menu.Portal>
  )
}

const row = "flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-secondary max-md:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"

function DropdownMenuItem({ className, destructive, ...props }: React.ComponentProps<typeof Menu.Item> & { destructive?: boolean }) {
  return <Menu.Item data-slot="dropdown-menu-item" className={cn(row, destructive && "text-destructive [&_svg]:text-destructive", className)} {...props} />
}

function DropdownMenuRadioItem({ className, ...props }: React.ComponentProps<typeof Menu.RadioItem>) {
  return <Menu.RadioItem data-slot="dropdown-menu-radio-item" className={cn(row, className)} {...props} />
}

function DropdownMenuCheckboxItem({ className, ...props }: React.ComponentProps<typeof Menu.CheckboxItem>) {
  return <Menu.CheckboxItem data-slot="dropdown-menu-checkbox-item" className={cn(row, className)} {...props} />
}

function DropdownMenuSeparator({ className, ...props }: React.ComponentProps<typeof Menu.Separator>) {
  return <Menu.Separator className={cn("-mx-1 my-1 h-px bg-border", className)} {...props} />
}

export { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator }
export const DropdownMenuItemIndicator = Menu.ItemIndicator
