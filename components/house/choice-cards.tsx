import { useId, type ComponentType } from "react"
import { Check } from "lucide-react"

export type Choice = { value: string; label: string; note?: string; icon: ComponentType<{ "aria-hidden"?: boolean }> }

/** Two to four short choices that matter on their own. A longer list stays a list or a Select. */
export function ChoiceCards({ legend, options, value, onChange, disabled }: {
  legend: string; options: Choice[]; value: string; onChange: (value: string) => void; disabled?: boolean
}) {
  const name = useId()
  return (
    <fieldset data-choice-cards="" disabled={disabled}>
      <legend className="sr-only">{legend}</legend>
      {options.map(({ value: own, label, note, icon: Icon }) => (
        <label key={own} data-choice-card="">
          <Icon aria-hidden />
          <strong>{label}</strong>
          {note && <span>{note}</span>}
          <Check data-choice-check="" aria-hidden />
          <input type="radio" name={name} value={own} checked={own === value} onChange={() => onChange(own)} />
        </label>
      ))}
    </fieldset>
  )
}
