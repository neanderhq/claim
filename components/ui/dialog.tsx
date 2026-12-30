"use client"

import * as React from "react"
import { XIcon } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"
import { cn } from "../../lib/utils"

const Dialog = DialogPrimitive.Root
const DialogTrigger = DialogPrimitive.Trigger
const DialogClose = DialogPrimitive.Close

/** A closed window gives the keyboard back to what opened it. After a menu that is the button of the menu, because the chosen entry is gone. */
function useOpenerFocus() {
  const opener = React.useRef<HTMLElement | null>(null)
  return {
    onOpenAutoFocus() {
      const from = document.activeElement
      const name = from?.closest('[role="menu"]')?.getAttribute("aria-labelledby")
      opener.current = name ? document.getElementById(name) : from instanceof HTMLElement && from !== document.body ? from : null
    },
    onCloseAutoFocus(event: Event) {
      if (!opener.current?.isConnected) return
      event.preventDefault()
      opener.current.focus()
    },
  }
}

/** A window in the middle, or with `drawer` the shared panel at the right. motion.css moves both. */
function DialogContent({ className, children, drawer = false, ...props }: React.ComponentProps<typeof DialogPrimitive.Content> & { drawer?: boolean }) {
  const focus = useOpenerFocus()
  // A press beside a list, menu or calendar that is open in the window closes only that.
  const popup = React.useRef(false)
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay data-slot="dialog-overlay" data-motion="overlay" className="fixed inset-0 z-50 bg-black/50"
        onPointerDownCapture={() => { popup.current = Boolean(document.querySelector('[data-motion="popup"][data-state="open"]')) }} />
      <DialogPrimitive.Content data-slot="dialog-content" data-drawer={drawer ? "" : undefined} data-motion={drawer ? "drawer" : "dialog"}
        className={cn("fixed z-50 border bg-card text-card-foreground shadow-lg outline-none",
          !drawer && "inset-0 m-auto grid h-fit max-h-[calc(100dvh-2rem)] w-full max-w-[min(32rem,calc(100%-2rem))] gap-5 overflow-y-auto p-6", className)} onPointerDownOutside={event => { if (popup.current) event.preventDefault() }} {...focus} {...props}>
        {children}
        <DialogPrimitive.Close data-slot="dialog-close" aria-label="Close"
          className="absolute top-4 right-4 grid size-8 cursor-pointer place-items-center rounded-lg text-muted-foreground transition-colors before:absolute before:-inset-1.5 hover:bg-secondary hover:text-foreground">
          <XIcon aria-hidden="true" className="size-4" />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-1.5 pr-8 text-left", className)} {...props} />
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-footer" className={cn("flex flex-wrap justify-end gap-2", className)} {...props} />
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="dialog-title" className={cn("text-lg leading-7 font-semibold tracking-tight [overflow-wrap:anywhere]", className)} {...props} />
}

function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description data-slot="dialog-description" className={cn("text-sm text-muted-foreground", className)} {...props} />
}

export { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger, useOpenerFocus }
