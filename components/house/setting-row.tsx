import type { FormEvent, ReactNode } from "react"

// One setting per row over the full width of its panel. Copy unchanged. Styles live in standard.css.

/** The settings of one page: one panel, a thin line between the rows. With `onSubmit` they are saved together, by the button in `foot`, which also says how it went. `inset` when it already sits in a panel, under a title. */
export function SettingRows({ onSubmit, foot, inset, children }: { onSubmit?: (event: FormEvent<HTMLFormElement>) => void; foot?: ReactNode; inset?: boolean; children: ReactNode }) {
  const panel = { "data-panel": inset ? undefined : "", "data-setting-rows": "" }
  const rows = <>{children}{foot && <div data-setting-foot="">{foot}</div>}</>
  return onSubmit ? <form {...panel} onSubmit={onSubmit}>{rows}</form> : <div {...panel}>{rows}</div>
}

/** The name with its help and what went wrong at the left, the value or control at the right edge. */
export function SettingRow({ id, label, help, error, status, control, children }: {
  id: string; label: string; help?: ReactNode; error?: string
  /** Read out when it was saved, such as "Name saved." Empty until then. */
  status?: string
  /** "field" is one input or dropdown with this id, which the name belongs to. "switch" is too, and keeps its place at the right on a phone. "wide" stands below the name. */
  control?: "field" | "switch" | "wide"
  children: ReactNode
}) {
  const single = control === "switch" || control === "field"
  return (
    <div data-setting-row={control === "field" ? "" : control ?? ""} role={single ? undefined : "group"} aria-labelledby={single ? undefined : `${id}-label`}>
      <div>
        {single ? <label id={`${id}-label`} htmlFor={id}>{label}</label> : <span id={`${id}-label`}>{label}</span>}
        {help && <p id={`${id}-help`}>{help}</p>}
        {status !== undefined && <span role="status" className="sr-only">{status}</span>}
      </div>
      <div data-setting-value="">{children}</div>
      {/* A line of its own, so the control stays where it was. */}
      {error && <p id={`${id}-error`} role="alert">{error}</p>}
    </div>
  )
}
