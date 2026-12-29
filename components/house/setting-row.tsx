import type { ReactNode } from "react"

// One setting per row over the full width of its panel. Copy unchanged. Styles live in standard.css.

/** The settings of one page: one panel, a thin line between the rows. */
export function SettingRows({ children }: { children: ReactNode }) {
  return <div data-panel="" data-setting-rows="">{children}</div>
}

/** The name with its help and what went wrong at the left, the value or control at the right edge. */
export function SettingRow({ id, label, help, error, status, control, children }: {
  id: string; label: string; help?: ReactNode; error?: string
  /** Read out when it was saved, such as "Name saved." */
  status?: string
  /** "switch" keeps its place at the right on a phone, and the name switches it. "wide" stands below the name. */
  control?: "switch" | "wide"
  children: ReactNode
}) {
  const single = control === "switch"
  return (
    <div data-setting-row={control ?? ""} role={single ? undefined : "group"} aria-labelledby={single ? undefined : `${id}-label`}>
      <div>
        {single ? <label id={`${id}-label`} htmlFor={id}>{label}</label> : <span id={`${id}-label`}>{label}</span>}
        {help && <p id={`${id}-help`}>{help}</p>}
        <span role="status" className="sr-only">{status}</span>
      </div>
      <div data-setting-value="">{children}</div>
      {/* A line of its own, so the control stays where it was. */}
      {error && <p id={`${id}-error`} role="alert">{error}</p>}
    </div>
  )
}
