import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  LayoutDashboard, UserRound, SlidersHorizontal, MessageSquareText, ShieldCheck, Settings, LogOut, KeyRound, Mail, CreditCard,
  ChevronsUpDown, Pause, Play,
} from 'lucide-react'
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarInset,
  SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarRail, SidebarTrigger, useSidebar,
} from '@/components/ui/sidebar'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Robot, Wordmark } from '@/components/brand'
import { getJSON, post, SignedOut } from '@/lib/api'
import type { Me } from '@/lib/types'
import { LoadFailed, PageSkeleton } from '@/components/page'
import { Assistant } from '@/components/assistant'
import { ThemeMenu } from '@/components/theme-menu'
import { useEffect, useState } from 'react'

const NAV = [
  { to: '/app', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/app/profile', label: 'Profile & CV', icon: UserRound },
  { to: '/app/preferences', label: 'Job preferences', icon: SlidersHorizontal },
  { to: '/app/answers', label: 'Questions', icon: MessageSquareText, badge: true },
]
export const SETTINGS = [
  { to: '/app/account', label: 'Account', icon: UserRound },
  { to: '/app/keys', label: 'AI keys', icon: KeyRound },
  { to: '/app/email', label: 'Email & alerts', icon: Mail },
  { to: '/app/billing', label: 'Plan & billing', icon: CreditCard },
]
const TITLES: Record<string, string> = Object.fromEntries([...NAV, ...SETTINGS, { to: '/admin', label: 'Admin' }].map((n) => [n.to, n.label]))

// The tagline under the name types itself out (55 ms a letter, blinking caret while typing,
// as in the expoplanner side rail) each time the side panel opens.
function Typewriter({ text }: { text: string }) {
  const { state, openMobile, isMobile } = useSidebar()
  const open = isMobile ? openMobile : state === 'expanded'
  const [displayed, setDisplayed] = useState('')
  const [done, setDone] = useState(false)
  useEffect(() => {
    setDisplayed('')
    setDone(false)
    if (!open) return
    let i = 0
    const id = setInterval(() => {
      i++
      setDisplayed(text.slice(0, i))
      if (i >= text.length) { clearInterval(id); setDone(true) }
    }, 55)
    return () => clearInterval(id)
  }, [text, open])
  return <>{displayed}{!done && <span className="caret-blink">|</span>}</>
}

export function useMe() {
  return useQuery({ queryKey: ['me'], queryFn: () => getJSON<Me>('/api/me') })
}

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?'
}

function signOut() {
  fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }).finally(() => { window.location.href = '/' })
}

function UserMenu({ me }: { me: Me }) {
  const { isMobile } = useSidebar()
  const navigate = useNavigate()
  const name = me.user.name || me.user.email
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent">
              <Avatar className="size-8 rounded-lg">
                {me.user.photo && <AvatarImage src={me.user.photo} alt="" />}
                <AvatarFallback className="rounded-lg bg-primary/20 text-xs font-semibold text-sidebar-accent-foreground">{initials(name)}</AvatarFallback>
              </Avatar>
              <span className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium text-sidebar-accent-foreground">{name}</span>
                <span className="truncate text-xs opacity-70">{me.user.email}</span>
              </span>
              <ChevronsUpDown className="ml-auto size-4 opacity-60" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-56 rounded-lg" side={isMobile ? 'bottom' : 'right'} align="end" sideOffset={6}>
            <DropdownMenuLabel className="font-normal">
              <div className="text-sm font-medium">{name}</div>
              <div className="text-xs text-muted-foreground">{me.plan.text}</div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {SETTINGS.map((s) => (
                <DropdownMenuItem key={s.to} onSelect={() => navigate(s.to)}><s.icon /> {s.label}</DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={signOut}><LogOut /> Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

function AppSidebar({ me }: { me: Me }) {
  const { pathname } = useLocation()
  const inSettings = SETTINGS.some((s) => pathname.startsWith(s.to))
  return (
    <Sidebar collapsible="icon" variant="sidebar">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild className="hover:bg-transparent">
              <Link to="/app" className="h-auto py-1.5">
                <Robot size={32} className="-ml-0.5" />
                <span className="flex min-w-0 flex-col justify-center">
                  <Wordmark className="leading-tight text-sidebar-accent-foreground [&>span]:text-sidebar-primary" />
                  <span className="mt-0.5 h-[15px] text-[11px] font-medium tracking-wide whitespace-nowrap text-sidebar-accent-foreground/85 italic">
                    <Typewriter text={me.tagline || 'Your CV. More opportunities.'} />
                  </span>
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Menu</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {NAV.map((n) => (
                <SidebarMenuItem key={n.to}>
                  <SidebarMenuButton asChild tooltip={n.label} isActive={n.end ? pathname === n.to : pathname.startsWith(n.to)}>
                    <NavLink to={n.to} end={n.end}><n.icon /><span>{n.label}</span></NavLink>
                  </SidebarMenuButton>
                  {n.badge && me.waiting > 0 && <SidebarMenuBadge className="rounded-full bg-primary text-primary-foreground">{me.waiting}</SidebarMenuBadge>}
                </SidebarMenuItem>
              ))}
              {me.admin && (
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Admin" isActive={pathname.startsWith('/admin')}>
                    <NavLink to="/admin"><ShieldCheck /><span>Admin</span></NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup className="mt-auto">
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild tooltip="Settings" isActive={inSettings}>
                  <NavLink to="/app/account"><Settings /><span>Settings</span></NavLink>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter><UserMenu me={me} /></SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}


// The digital clock, as in the expoplanner dashboard: hours:minutes:seconds in the user's own
// time, monospaced and widely spaced. Display only; limits and dates use the server's clock.
function DigitalClock() {
  const [time, setTime] = useState('')
  useEffect(() => {
    function tick() {
      const now = new Date()
      const hh = String(now.getHours()).padStart(2, '0')
      const mm = String(now.getMinutes()).padStart(2, '0')
      const ss = String(now.getSeconds()).padStart(2, '0')
      setTime(`${hh}:${mm}:${ss}`)
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [])
  if (!time) return null
  return <span className="hidden font-mono text-sm font-semibold tracking-widest text-foreground tabular-nums sm:block" aria-label="Current time">{time}</span>
}

export function ApplyingToggle({ me }: { me: Me }) {
  const qc = useQueryClient()
  const paused = me.user.status === 'paused'
  const toggle = async () => {
    const r = await post(paused ? '/api/resume' : '/api/pause')
    if (r.ok) { qc.invalidateQueries({ queryKey: ['me'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }) }
  }
  return (
    <Button variant={paused ? 'default' : 'outline'} size="sm" onClick={toggle} className="gap-2">
      {paused ? <Play className="size-4" /> : (
        <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" /><span className="relative inline-flex size-2 rounded-full bg-success" /></span>
      )}
      {paused ? 'Resume applying' : 'Applying'}
      {!paused && <Pause className="size-3.5 opacity-60" />}
    </Button>
  )
}

export function AppShell() {
  const { data: me, error, refetch } = useMe()
  const [ask, setAsk] = useState(false)
  const { pathname } = useLocation()
  if (!me && error instanceof SignedOut) return null  // on the way to the login page (main.tsx)
  if (!me && error) return <div className="mx-auto max-w-xl p-8"><LoadFailed retry={() => refetch()} /></div>
  if (!me) return <div className="p-8"><PageSkeleton /></div>
  const title = TITLES[pathname] || (pathname.startsWith('/admin') ? 'Admin' : '')
  return (
    <SidebarProvider>
      <AppSidebar me={me} />
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b bg-background/80 px-4 backdrop-blur-md">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" />
          <span className="text-sm font-medium">{title}</span>
          <div className="ml-auto flex items-center gap-2">
            <DigitalClock />
            <ApplyingToggle me={me} />
            <ThemeMenu />
          </div>
        </header>
        <Outlet context={me} />
      </SidebarInset>
      <Assistant mode="app" open={ask} onOpenChange={setAsk} />
    </SidebarProvider>
  )
}
