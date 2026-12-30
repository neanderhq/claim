"use client"

// The house shell: one sidebar, header, collapse and phone menu for every template.
// Copy unchanged. The app passes its own names, icons, links and sign-out, never its own layout.
// Styles live in standard.css and the gliding highlight in motion.tsx.
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentType, type ElementType, type MouseEvent, type ReactElement, type ReactNode } from "react"
import { Avatar, Dialog, DropdownMenu, Tooltip } from "radix-ui"
import { ChevronsUpDown, CircleUserRound, LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, Search, Settings, Sun, X } from "lucide-react"
import { avatarInitials, avatarStyle } from "./initials-avatar"
import { SlideMark } from "./motion"
import { themeKey } from "./theme"

type Icon = ComponentType<{ "aria-hidden"?: boolean | "true" }>
export type Destination = { href: string; label: string; icon: Icon; count?: number }
export type ShellProps = {
  /** The product, at the foot of the panel. `mark` is its icon, or an image that already has its circle.
   *  An app without workspaces shows it at the top instead. */
  brand: { name: string; href: string; mark: ReactNode }
  /** Whose place this is, at the top of the panel. `logo` is the address of their picture; without one the first letter stands in.
   *  `menu` is the app's own DropdownMenuContent, for apps where people switch workspace. */
  workspace?: { name: string; logo?: string | null; menu?: ReactNode }
  /** Opens the app's own search, for apps that have one over all pages. It answers to Ctrl or Command K as well. */
  search?: () => void
  groups: { caption: string; items: Destination[] }[]
  /** Settings and other set-up pages. They stay at the bottom under "Manage". */
  manage?: Destination[]
  /** The signed-in person: name and role in the row, email address and theme in its menu, the same in every app.
   *  Leave `name` out when the app stores only an email address. `id` keeps their avatar's color the same as on the pages.
   *  `page` is the person's own page: password, emails and everything else that is theirs and not the workspace's. */
  account?: { page?: { href: string; label: string }; id?: string; name?: string; role: string; email: string; image?: string; signOut: () => void; signingOut?: boolean }
  /** The destination to highlight. Pass the clicked address while a page is loading, so the highlight answers at once. */
  current: string
  crumbs: { label: string; href?: string }[]
  /** Icon links at the right end of the header. */
  headerEnd?: ReactNode
  /** The router's link, or a button for an app whose pages have no address. */
  link?: ElementType
  onNavigate?: Follow
  children: ReactNode
}

// The collapsed state outlives the page. The server and the first client render agree on "open".
const preference = "sidebar-collapsed"
const listeners = new Set<() => void>()
let collapsed: boolean | undefined
const railStore = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
  read() {
    if (collapsed === undefined) try { collapsed = localStorage.getItem(preference) === "true" } catch { collapsed = false }
    return collapsed
  },
  write(next: boolean) {
    collapsed = next
    try { localStorage.setItem(preference, String(next)) } catch { /* Storage may be off. Keep it for this visit. */ }
    listeners.forEach(listener => listener())
  },
}

const isDark = () => document.documentElement.classList.contains("dark")
// The class on <html> is the truth. theme.ts sets it before the first paint and from other tabs.
const onTheme = (listener: () => void) => {
  const watch = new MutationObserver(listener)
  watch.observe(document.documentElement, { attributeFilter: ["class"] })
  return () => watch.disconnect()
}

/** Light or dark, remembered on this device. AppShell shows it in the user menu, the only place for it. */
export function ThemeItem() {
  const dark = useSyncExternalStore(onTheme, isDark, () => false)
  const change = (event: Event) => {
    event.preventDefault() // The menu stays open, so the result is seen and can be undone.
    const next = !isDark()
    const apply = () => { document.documentElement.classList.toggle("dark", next) }
    try { localStorage.setItem(themeKey, next ? "dark" : "light") } catch { /* Keep it for this visit. */ }
    // The whole page fades together where the browser can do it.
    if (typeof document.startViewTransition !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) apply()
    else document.startViewTransition(apply)
  }
  return (
    <DropdownMenu.Item data-ui="theme-switch" onSelect={change}>
      {dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}<span>{dark ? "Light theme" : "Dark theme"}</span>
    </DropdownMenu.Item>
  )
}

type Follow = (event: MouseEvent, href: string) => void
/** Calls `run` only when the click changes this page. A new tab or window leaves it as it is. */
const follow = (href: string, run?: Follow) => (event: MouseEvent) => {
  if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) run?.(event, href)
}
const words = (text: string, split: RegExp) => text.split(split).filter(Boolean)
// Without a stored name, the part before the @ stands in: "nora.reed@example.test" reads "Nora Reed".
const personName = ({ name, email }: { name?: string; email: string }) =>
  name?.trim() || words(email.split("@")[0], /[._-]+/).map(word => word[0].toUpperCase() + word.slice(1)).join(" ") || email

function Hint({ label, show = true, children }: { label: string; show?: boolean; children: ReactElement }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      {show && <Tooltip.Portal><Tooltip.Content data-side-hint="" side="right" sideOffset={12}>{label}</Tooltip.Content></Tooltip.Portal>}
    </Tooltip.Root>
  )
}

function WithMenu({ menu, children }: { menu?: ReactNode; children: ReactElement }) {
  return menu ? <DropdownMenu.Root modal={false}><DropdownMenu.Trigger asChild>{children}</DropdownMenu.Trigger>{menu}</DropdownMenu.Root> : children
}

// The number is decoration for people who see it; the label carries it for everyone else.
function Count({ value }: { value: number }) {
  return <span data-count-badge="" aria-hidden="true">{value > 99 ? "99+" : value}</span>
}

function Sidebar({ rail = false, drawer = false, toggle, close, ...shell }: ShellProps & { rail?: boolean; drawer?: boolean; toggle?: () => void; close?: () => void }) {
  const { brand, workspace, search, groups, manage = [], account, current, onNavigate } = shell
  const person = account ? personName(account) : ""
  const Link = shell.link ?? "a"
  const go: Follow = (event, href) => { close?.(); onNavigate?.(event, href) }
  const list = (items: Destination[]) => items.map(({ href, label, icon: Glyph, count }) => (
    <Hint key={href} show={rail} label={count === undefined ? label : `${label} · ${count}`}>
      <Link href={href} data-ui="destination" onClick={follow(href, go)} aria-current={href === current ? "page" : undefined}
        aria-label={count === undefined ? label : `${label} ${count}`}>
        <Glyph aria-hidden="true" /><span data-nav-label="">{label}</span>{count !== undefined && <Count value={count} />}
      </Link>
    </Hint>
  ))
  const toggleLabel = rail ? "Expand sidebar" : "Collapse sidebar"
  const mark = workspace
    ? <span data-ui="home-mark" data-tile="" data-letter={workspace.logo ? undefined : (workspace.name.trim()[0] ?? "").toUpperCase()} aria-hidden="true">{workspace.logo && <img src={workspace.logo} alt="" />}</span>
    : <span data-ui="brand-mark" aria-hidden="true">{brand.mark}</span>
  const home = workspace
    ? <>{mark}<span data-ui="home-name" title={workspace.name}>{workspace.name}</span>{workspace.menu && <ChevronsUpDown aria-hidden="true" />}</>
    : <>{mark}<span data-ui="brand-name" data-app-wordmark="">{brand.name}</span></>
  const away = { "aria-hidden": rail || undefined, inert: rail, tabIndex: rail ? -1 : undefined }
  return (
    <aside id={drawer ? undefined : "app-sidebar"} aria-label={drawer ? "Workspace menu" : "Workspace sidebar"} data-app-sidebar="" data-ui="sidebar" data-rail={rail} data-slide-track="">
      <SlideMark className="" />
      <div data-side-head="">
        {workspace?.menu
          ? <WithMenu menu={workspace.menu}><button type="button" data-side-home="" aria-label={`Switch workspace, now ${workspace.name}`} {...away}>{home}</button></WithMenu>
          : <Link href={brand.href} data-side-home="" onClick={follow(brand.href, go)} aria-label={workspace?.name ?? brand.name} {...away}>{home}</Link>}
        {toggle && (
          <Hint label={toggleLabel}>
            <button type="button" data-ui="rail-toggle" aria-label={toggleLabel} aria-expanded={!rail} aria-controls="app-sidebar" onClick={toggle}>
              {mark}
              <PanelLeftOpen data-expand="" aria-hidden="true" /><PanelLeftClose data-collapse="" aria-hidden="true" />
            </button>
          </Hint>
        )}
      </div>
      {search && (
        <Hint show={rail} label="Search">
          <button type="button" data-side-search="" aria-label="Search" aria-keyshortcuts="Meta+K Control+K" onClick={() => { close?.(); search() }}>
            <Search aria-hidden="true" /><span data-nav-label="">Search</span><kbd aria-hidden="true">⌘</kbd><kbd aria-hidden="true">K</kbd>
          </button>
        </Hint>
      )}
      <nav aria-label="Main navigation">
        {groups.map(group => (
          <div key={group.caption} data-side-group="">
            <p data-side-caption="" aria-hidden={rail || undefined}>{group.caption}</p>
            <div data-nav-group="">{list(group.items)}</div>
          </div>
        ))}
      </nav>
      <div data-side-foot="">
        {manage.length > 0 && <nav aria-label="Manage"><p data-side-caption="" aria-hidden={rail || undefined}>Manage</p><div data-nav-group="">{list(manage)}</div></nav>}
        <div data-side-base="">
        {account && (
          <div data-side-account="" data-ui="account">
            <DropdownMenu.Root modal={false}>
              <Hint label={person} show={rail}><DropdownMenu.Trigger asChild>
                <button type="button" data-side-person="" data-ui="user-menu">
                  <Avatar.Root data-ui="avatar" data-avatar="" aria-hidden="true" style={avatarStyle(account.id, person)}>{account.image && <Avatar.Image src={account.image} alt="" />}<Avatar.Fallback>{avatarInitials(person)}</Avatar.Fallback></Avatar.Root>
                  <span data-identity=""><span className="sr-only">User menu for </span><span data-account-name="" title={person}>{person}</span><span data-account-role="">{account.role}</span></span>
                  <ChevronsUpDown aria-hidden="true" />
                </button>
              </DropdownMenu.Trigger></Hint>
              <DropdownMenu.Portal>
                <DropdownMenu.Content data-side-menu="" data-motion="popup" side={rail ? "right" : "top"} align={rail ? "end" : "start"} sideOffset={rail ? 20 : 8} collisionPadding={8}>
                  <DropdownMenu.Label data-account-email="" title={account.email}>{account.email}</DropdownMenu.Label>
                  <DropdownMenu.Separator />
                  {account.page && <DropdownMenu.Item asChild><Link href={account.page.href} data-ui="account-page" onClick={follow(account.page.href, go)}><CircleUserRound aria-hidden="true" /><span>{account.page.label}</span></Link></DropdownMenu.Item>}
                  <ThemeItem />
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item data-ui="sign-out" disabled={account.signingOut} onSelect={() => { close?.(); account.signOut() }}><LogOut aria-hidden="true" /><span>Sign out</span></DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        )}
        {workspace && <div data-side-brand=""><span data-ui="brand-mark" aria-hidden="true">{brand.mark}</span><span data-ui="brand-name" data-app-wordmark="">{brand.name}</span></div>}
        </div>
      </div>
    </aside>
  )
}

export function AppShell(props: ShellProps) {
  const { crumbs, headerEnd, children } = props
  const Link = props.link ?? "a"
  const rail = useSyncExternalStore(railStore.subscribe, railStore.read, () => false)
  // Only a click on the toggle moves the panel. Loading and resizing put it in place at once.
  const [ready, setReady] = useState(false)
  const [open, setOpen] = useState(false)
  // A press beside an open menu of the drawer closes only that menu.
  const popup = useRef(false)
  useEffect(() => {
    const desktop = matchMedia("(min-width: 901px)")
    const leave = () => { setReady(false); if (desktop.matches) setOpen(false) }
    desktop.addEventListener("change", leave)
    return () => desktop.removeEventListener("change", leave)
  }, [])
  const toggle = () => { setReady(true); railStore.write(!rail) }
  return (
    <Tooltip.Provider delayDuration={150} disableHoverableContent>
      <div data-app-shell="" data-collapsed={rail} data-ready={ready}>
        <Sidebar {...props} rail={rail} toggle={toggle} />
        <div data-app-main="">
          <header data-ui="shell-header">
            <Dialog.Root open={open} onOpenChange={setOpen}>
              <Dialog.Trigger asChild><button type="button" data-side-icon="" data-ui="menu-button" aria-label="Open menu"><Menu aria-hidden="true" /></button></Dialog.Trigger>
              <Dialog.Portal>
                <Dialog.Overlay data-side-overlay="" onPointerDownCapture={() => { popup.current = Boolean(document.querySelector('[data-motion="popup"][data-state="open"]')) }} />
                <Dialog.Content data-side-drawer="" data-ui="drawer" aria-describedby={undefined}
                  onPointerDownOutside={event => { if (popup.current) event.preventDefault() }}
                  onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement).focus() }}>
                  <Dialog.Title className="sr-only">Workspace menu</Dialog.Title>
                  <Sidebar {...props} drawer close={() => setOpen(false)} />
                  <Dialog.Close asChild><button type="button" data-side-icon="" data-side-close="" aria-label="Close menu"><X aria-hidden="true" /></button></Dialog.Close>
                </Dialog.Content>
              </Dialog.Portal>
            </Dialog.Root>
            <nav data-ui="breadcrumbs" aria-label="Breadcrumb">
              <ol>{crumbs.map((crumb, index) => {
                const last = index === crumbs.length - 1
                return <li key={index}>{crumb.href && !last
                  ? <Link href={crumb.href} onClick={follow(crumb.href, props.onNavigate)}>{crumb.label}</Link>
                  : <span aria-current={last ? "page" : undefined}>{crumb.label}</span>}</li>
              })}</ol>
            </nav>
            {headerEnd}
          </header>
          <main data-app-content="" data-ui="app-content">{children}</main>
        </div>
      </div>
    </Tooltip.Provider>
  )
}

/** The gear at the right end of the header, for apps with a settings page. */
export function HeaderSettings({ href, link: Link = "a", onNavigate }: { href: string; link?: ElementType; onNavigate?: Follow }) {
  return <Link href={href} onClick={follow(href, onNavigate)} data-side-icon="" aria-label="Settings"><Settings aria-hidden="true" /></Link>
}

/** Page title, its status and one line about the page on the left, its actions on the right. */
export function PageHeading({ title, status, description, children }: { title: string; status?: ReactNode; description?: ReactNode; children?: ReactNode }) {
  return (
    <div data-page-heading="">
      <div>{status ? <div data-title-row=""><h1>{title}</h1>{status}</div> : <h1>{title}</h1>}{description && <p>{description}</p>}</div>
      {children && <div data-heading-actions="">{children}</div>}
    </div>
  )
}

/** The title bar of a card or a section. Its number, or its controls, sit at the right end. */
export function PanelHeading({ id, title, description, value, note, children }: { id?: string; title: ReactNode; description?: ReactNode; value?: ReactNode; note?: ReactNode; children?: ReactNode }) {
  return (
    <div data-panel-head="">
      <div><h2 id={id} data-panel-title="">{title}</h2>{description && <p>{description}</p>}</div>
      {value !== undefined && <div data-panel-value=""><strong>{value}</strong>{note && <span>{note}</span>}</div>}
      {children && <div data-heading-actions="">{children}</div>}
    </div>
  )
}
