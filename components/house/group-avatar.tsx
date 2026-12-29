import { Building2, type LucideIcon } from "lucide-react"
import { avatarStyle } from "./initials-avatar"

// A department, team or everybody at once: a person's round picture with an icon, because initials stand for people.
// Copy unchanged. Styles live in standard.css under [data-avatar].

/** Decoration beside a written name. One icon per kind of group, the same on every page. */
export function GroupAvatar({ id, name, icon: Icon = Building2, size = "default" }: { id?: string | null; name: string; icon?: LucideIcon; size?: "default" | "small" | "tiny" }) {
  return <span data-avatar={size} data-group="" aria-hidden="true" style={avatarStyle(id, name)}><Icon strokeWidth={size === "tiny" ? 2.25 : 2} /></span>
}
