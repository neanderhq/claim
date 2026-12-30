"use client"

import * as React from "react"
import { Popover as Primitive } from "radix-ui"
import { cn } from "../../lib/utils"

const Popover = Primitive.Root
const PopoverTrigger = Primitive.Trigger

function PopoverContent({ className, sideOffset = 6, ...props }: React.ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content data-slot="popover-content" data-motion="popup" sideOffset={sideOffset} collisionPadding={12}
        className={cn("z-50 w-80 max-w-[calc(100vw-1.5rem)] origin-(--radix-popover-content-transform-origin) rounded-[10px] border bg-popover p-4 text-popover-foreground shadow-lg outline-none", className)} {...props} />
    </Primitive.Portal>
  )
}

export { Popover, PopoverTrigger, PopoverContent }
