import * as React from "react"
import { cn } from "../../lib/utils"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-9 w-full min-w-0 border border-input px-3 py-1 text-base transition-[border-color] duration-150 outline-none file:mr-3 file:inline-flex file:h-7 file:cursor-pointer file:rounded-md file:border-0 file:bg-secondary file:px-2.5 file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive max-md:h-11 max-md:[&[type=file]]:py-[7px] md:text-sm",
        className
      )}
      {...props}
    />
  )
}

export { Input }
