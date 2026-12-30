"use client"

import { useRef, useState } from "react"
import { flushSync } from "react-dom"
import { Check, LoaderCircle, Pencil, X } from "lucide-react"
import { SettingRow } from "./setting-row"

// A short text edited where it stands: it keeps its place, size and line breaks. Copy unchanged. Styles live in standard.css.

export function InlineText({ id, label, help, value, maxLength, autoComplete, onSave, onDirty }: {
  id: string; label: string; help?: string; value: string; maxLength: number; autoComplete?: string
  /** Rejects with a message that says what to do. The typed text then stays. */
  onSave: (text: string) => Promise<unknown>
  /** Tells the page about unsaved text, so leaving asks first. */
  onDirty?: (dirty: boolean) => void
}) {
  const [draft, setDraft] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [saved, setSaved] = useState(false)
  const text = useRef<HTMLTextAreaElement>(null), pencil = useRef<HTMLButtonElement>(null)
  const editing = draft !== undefined, changed = editing && draft.trim() !== value, thing = label.toLowerCase()

  function start() {
    flushSync(() => { setSaved(false); setDraft(value) })
    text.current?.focus(); text.current?.select()
  }
  function stop(focus = true) {
    flushSync(() => { setDraft(undefined); setError("") })
    onDirty?.(false)
    if (focus) pencil.current?.focus()
  }
  async function save() {
    if (busy || !editing) return
    if (!draft.trim()) { setError(`Enter a ${thing}.`); text.current?.focus(); return }
    if (!changed) return stop()
    setBusy(true); setError("")
    try { await onSave(draft.trim()); setSaved(true); stop() }
    catch (failure) { setError(failure instanceof Error ? failure.message : "This could not be saved. Try again."); text.current?.focus() }
    finally { setBusy(false) }
  }

  return (
    <SettingRow id={id} label={label} help={help} error={error} status={saved && !editing ? `${label} saved.` : ""}>
      {/* Moving on without a change ends it. Changed text stays open. */}
      <div data-inline-text="" onBlur={event => {
        if (editing && !changed && !busy && document.hasFocus() && !event.currentTarget.contains(event.relatedTarget)) stop(false)
      }}>
        {editing ? (
          <>
            <span data-inline-field="" data-text={draft + "\u200b"} aria-busy={busy}>
              <textarea ref={text} id={id} rows={1} value={draft} maxLength={maxLength} readOnly={busy} autoComplete={autoComplete} enterKeyHint="done"
                aria-labelledby={`${id}-label`} aria-invalid={error ? true : undefined}
                aria-describedby={[help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ") || undefined}
                onChange={event => { const next = event.target.value.replace(/[\r\n]+/g, " "); setError(""); setDraft(next); onDirty?.(next.trim() !== value) }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === "Enter") { event.preventDefault(); void save() }
                  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!busy) stop() }
                }} />
            </span>
            <button type="button" aria-label={`Save ${thing}`} aria-disabled={busy} aria-busy={busy} onClick={() => void save()}>
              {busy ? <LoaderCircle className="animate-spin" /> : <Check />}
            </button>
            <button type="button" aria-label="Cancel" aria-disabled={busy} onClick={() => { if (!busy) stop() }}><X /></button>
          </>
        ) : (
          <>
            <span>{value}</span>
            <button ref={pencil} type="button" aria-label={`Edit ${thing}`} onClick={start}><Pencil /></button>
          </>
        )}
      </div>
    </SettingRow>
  )
}
