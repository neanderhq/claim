"use client"

import { useState, type ComponentProps } from "react"
import { Eye, EyeOff } from "lucide-react"
import { Input } from "@/components/ui/input"

// A password, access code or secret inside the app: in a dialog, a settings form or a card.
// Account screens use PasswordField from auth.tsx. Copy unchanged. Styles live in standard.css.
// It starts hidden on each visit and keeps the typed value and the cursor when it switches.
export function SecretInput({ what = "password", ...input }: Omit<ComponentProps<typeof Input>, "type"> & { what?: string }) {
  const [shown, setShown] = useState(false)
  const Icon = shown ? EyeOff : Eye
  return (
    <div data-secret="">
      <Input {...input} type={shown ? "text" : "password"} autoCapitalize="none" spellCheck={false} />
      <button type="button" aria-controls={input.id} aria-label={`${shown ? "Hide" : "Show"} ${what}`} disabled={input.disabled} onClick={() => setShown(!shown)}><Icon aria-hidden="true" /></button>
    </div>
  )
}
