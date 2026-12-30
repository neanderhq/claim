import type { ReactNode } from "react"

/** The logo with a quiet heartbeat. For an app that opens, or a whole page that loads. */
export function LogoLoader({ mark, label, size = "default" }: { mark: ReactNode; label: string; size?: "default" | "small" }) {
  return (
    <span role="status">
      <span data-heart="" data-size={size} aria-hidden="true">
        <span data-heart-ring="" /><span data-heart-ring="" />
        <span data-heart-logo="" data-brand-mark="">{mark}</span>
      </span>
      <span className="sr-only">{label}</span>
    </span>
  )
}
