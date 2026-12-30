import type { CSSProperties } from "react"

// The placeholder for a person without a photo: Neander's own look, the same in every template.
// Copy unchanged. Styles live in standard.css under [data-avatar].

/** Top light, lower edge and matching ink. The last one stands for nobody in particular. */
export const AVATAR_PALETTE = [
  ["#adceff", "#729fdb", "#092f60"],
  ["#c9bdfb", "#998ad7", "#302056"],
  ["#e5b5e6", "#bb80c3", "#471945"],
  ["#f6b2c7", "#d783a0", "#50132e"],
  ["#f8b4ad", "#d67c78", "#521518"],
  ["#f7e4a4", "#f1ad32", "#563300"],
  ["#cbccd1", "#999ca3", "#272a30"],
] as const

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" })
const normalize = (value?: string | null) => (value ?? "").normalize("NFC").trim().replace(/\s+/gu, " ")
const first = (word = "") => segmenter.segment(word.toUpperCase())[Symbol.iterator]().next().value?.segment ?? ""

/** First and last name give two letters, a single name gives one. */
export function avatarInitials(name?: string | null) {
  const words = normalize(name).split(" ").filter(Boolean)
  return words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0])
}

/** The same person keeps the same color everywhere, so pass the id wherever there is one. */
export function avatarStyle(id?: string | null, name?: string | null) {
  const seed = (normalize(id) || normalize(name)).toLowerCase()
  let hash = 0
  for (const character of seed) hash = (Math.imul(hash, 31) + character.codePointAt(0)!) | 0
  const [top, bottom, ink] = AVATAR_PALETTE[seed ? Math.abs(hash) % AVATAR_PALETTE.length : AVATAR_PALETTE.length - 1]
  return { "--avatar-top": top, "--avatar-bottom": bottom, "--avatar-ink": ink } as CSSProperties
}

/** Decoration beside a written name. `tiny` is for selects, chips and cards and has room for one letter. */
export function InitialsAvatar({ id, name, size = "default" }: { id?: string | null; name?: string | null; size?: "default" | "small" | "tiny" }) {
  const initials = avatarInitials(name)
  return (
    <span data-avatar={size} aria-hidden="true" style={avatarStyle(initials ? id : null, name)}>
      {initials ? (size === "tiny" ? first(initials) : initials) : (
        <svg viewBox="0 0 100 100" fill="currentColor"><circle cx="50" cy="38" r="17" /><circle cx="50" cy="100" r="33" /></svg>
      )}
    </span>
  )
}
