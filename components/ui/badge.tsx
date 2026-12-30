import type { ReactNode } from "react"

export type Tone = "neutral" | "info" | "success" | "warning" | "critical"

/** A state: a small dot and its word on a soft tint. The colors come from actions-and-data.css. */
export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span data-slot="badge" data-status-badge={tone} className="inline-flex h-6 w-fit shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />{children}
    </span>
  )
}
