import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AnimatePresence, motion, useMotionValueEvent, useReducedMotion, useScroll } from 'motion/react'
import {
  ArrowRight, ArrowUpRight, Briefcase, CalendarDays, ChevronDown, Circle, CircleCheck, CircleDot, FileText, Gauge, Globe, Hand, Inbox,
  KeyRound, LayoutDashboard, ListChecks, LoaderCircle, Lock, Mail, MailCheck, MessageSquareText, Paperclip, PenLine, Search, Send,
  ShieldCheck, SlidersHorizontal, Sparkles, UserRound, Check, Pause, Play, Plus, TrendingUp, Volume2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Brand, Robot, Wordmark } from '@/components/brand'
import { Assistant } from '@/components/assistant'
import { ThemeMenu } from '@/components/theme-menu'
import { Menu as MenuIcon, X } from 'lucide-react'
import { getJSON } from '@/lib/api'
import type { Me } from '@/lib/types'
import { cn } from '@/lib/utils'

type Plan = { id: string; name: string; price: string; priceQuarter: string; local: string; perDay: number; perMonth: number; highlights: string[]; lead?: string | null; save?: number }
type Public = { appName: string; tagline: string; contact: string; currency: string; plans: Plan[]; trial?: { days: number; applications: number; auto?: number; self?: number }; everyPlan?: string[] }

const EASE = [0.2, 0.7, 0.2, 1] as const
const YEAR = new Date().getFullYear()

// ------------------------------------------------------------------ small pieces

function Reveal({ children, className, delay = 0, y = 18 }: { children: ReactNode; className?: string; delay?: number; y?: number }) {
  return (
    <motion.div className={className} initial={{ opacity: 0, y }} whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '-80px' }} transition={{ duration: 0.6, delay, ease: EASE }}>
      {children}
    </motion.div>
  )
}

function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('inline-flex items-center gap-2 rounded-full border border-primary/20 bg-primary/[0.06] px-3 py-1 text-[13px] font-semibold tracking-wide text-primary', className)}>
      <span className="size-1.5 rounded-full bg-primary shadow-[0_0_0_3px_oklch(0.55_0.23_267/0.18)]" />{children}
    </div>
  )
}

function SectionTitle({ eyebrow, title, intro, center }: { eyebrow: string; title: ReactNode; intro?: ReactNode; center?: boolean }) {
  return (
    <Reveal className={cn('max-w-2xl', center && 'mx-auto text-center')}>
      <Eyebrow className={center ? 'justify-center' : ''}>{eyebrow}</Eyebrow>
      <h2 className="mt-4 font-heading text-[2rem] leading-[1.05] font-bold tracking-[-0.03em] text-balance sm:text-5xl">{title}</h2>
      {intro && <p className="mt-4 text-lg text-pretty text-muted-foreground">{intro}</p>}
    </Reveal>
  )
}

function ExampleTag({ children = 'Example data', className }: { children?: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full border border-dashed bg-background/80 px-2.5 py-0.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase backdrop-blur', className)}>
      {children}
    </span>
  )
}

function hue(name: string) {
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360
  return h
}
function Avatar({ name, className }: { name: string; className?: string }) {
  const h = hue(name)
  return (
    <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg text-xs font-bold', className)}
      style={{ background: `oklch(0.94 0.05 ${h})`, color: `oklch(0.42 0.13 ${h})` }}>
      {name[0]}
    </span>
  )
}

const TONE: Record<string, string> = {
  submitted: 'bg-success/12 text-success border-success/25',
  interview: 'bg-primary/12 text-primary border-primary/25',
  yourself: 'bg-warning/15 text-[oklch(0.55_0.13_65)] dark:text-warning border-warning/30',
  answers: 'bg-warning/15 text-[oklch(0.55_0.13_65)] dark:text-warning border-warning/30',
}

function Grid({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cn('pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,var(--border)_1px,transparent_1px),linear-gradient(to_bottom,var(--border)_1px,transparent_1px)] bg-[size:56px_56px]', className)} />
  )
}


// ------------------------------------------------------------------ header

const NAV = [['Features', 'features'], ['How it works', 'how'], ['Why JobBot', 'honest'], ['Pricing', 'pricing'], ['FAQ', 'faq']]

function toTop(e: React.MouseEvent) {
  if (window.location.pathname === '/') {
    e.preventDefault()
    window.history.replaceState(null, '', '/')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
}

// The section in view, for the nav's sliding underline.
function useActiveSection() {
  const [active, setActive] = useState('')
  useEffect(() => {
    const els = NAV.map(([, id]) => document.getElementById(id)).filter(Boolean) as HTMLElement[]
    const io = new IntersectionObserver((entries) => {
      const seen = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
      if (seen[0]) setActive(seen[0].target.id)
    }, { rootMargin: '-35% 0px -55% 0px' })
    els.forEach((el) => io.observe(el))
    const top = () => { if (window.scrollY < 200) setActive('') }
    window.addEventListener('scroll', top, { passive: true })
    return () => { io.disconnect(); window.removeEventListener('scroll', top) }
  }, [])
  return active
}

// Centred links between the logo and the buttons; once scrolled, the bar becomes a
// rounded frosted strip floating just below the top ("floating island").
// The signed-in visitor (null when signed out). Signed-in visitors see the site as usual,
// with their account in the header, and every "start" button takes them into the app.
const MeCtx = createContext<Me | null>(null)

// A link to sign-in; for someone already signed in it goes where sign-in would have sent them.
function StartLink({ to, ...rest }: React.ComponentProps<typeof Link> & { to: string }) {
  const me = useContext(MeCtx)
  let dest = to
  if (me) {
    const back = new URLSearchParams(to.split('?')[1] || '').get('returnTo')
    dest = back && back.startsWith('/') && !back.startsWith('//') ? back : '/app'
  }
  return <Link to={dest} {...rest} />
}

function Header() {
  const me = useContext(MeCtx)
  const { scrollY } = useScroll()
  const [scrolled, setScrolled] = useState(false)
  const [menu, setMenu] = useState(false)
  const active = useActiveSection()
  useMotionValueEvent(scrollY, 'change', (v) => setScrolled(v > 8))
  useEffect(() => { document.body.style.overflow = menu ? 'hidden' : ''; return () => { document.body.style.overflow = '' } }, [menu])
  const floating = scrolled && !menu
  return (
    <header className={cn('sticky top-0 z-50 transition-[padding] duration-300', floating && 'px-3 pt-2')}>
      <div className={cn('mx-auto transition-all duration-300',
        floating ? 'max-w-5xl rounded-full border border-border/80 bg-background/75 shadow-[0_10px_30px_-12px_oklch(0.25_0.06_268/0.35)] backdrop-blur-xl backdrop-saturate-150'
          : cn('max-w-none border-b', scrolled || menu ? 'border-border/70 bg-background/80 backdrop-blur-xl backdrop-saturate-150' : 'border-transparent'))}>
        <div className={cn('mx-auto grid items-center gap-4 transition-all duration-300 grid-cols-[1fr_auto] lg:grid-cols-[1fr_auto_1fr]',
          floating ? 'h-14 max-w-5xl px-3 pl-4' : 'h-16 max-w-6xl px-4 sm:px-6')}>
          <Link to="/" onClick={(e) => { setMenu(false); toTop(e) }} aria-label="JobBot — back to the top" className="justify-self-start"><Brand tagline={false} /></Link>
          <nav className="hidden items-center gap-7 lg:flex" aria-label="Sections">
            {NAV.map(([label, id]) => (
              <a key={id} href={`#${id}`} className={cn('relative text-[14.5px] font-medium transition-colors', floating ? 'py-4' : 'py-5',
                active === id ? 'text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                {label}
                {active === id && <motion.span layoutId="nav-underline" className={cn('absolute inset-x-0 h-0.5 rounded-full bg-primary', floating ? 'bottom-2' : '-bottom-px')} transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
              </a>
            ))}
          </nav>
          <div className="flex items-center justify-self-end gap-1.5 sm:gap-3">
            <ThemeMenu />
            {me ? (<>
              {/* Phones show the photo/initial, wider screens add "Signed in as …". */}
              <span className="inline-flex items-center gap-2 text-[13.5px] text-muted-foreground" title={`Signed in as ${me.user.email}`} aria-label={`Signed in as ${me.user.email}`}>
                {me.user.photo
                  ? <img src={me.user.photo} alt="" className="size-6 rounded-full object-cover" />
                  : <span className="grid size-6 place-items-center rounded-full bg-primary/12 text-[11px] font-semibold text-primary">{(me.user.name || me.user.email)[0].toUpperCase()}</span>}
                <span className="hidden max-w-44 truncate md:inline">Signed in as <span className="font-medium text-foreground">{me.user.name?.split(' ')[0] || me.user.email}</span></span>
              </span>
              <Button asChild className="h-9 rounded-full px-3.5 text-[14px] sm:px-4"><Link to="/app"><span className="sm:hidden">Dashboard</span><span className="hidden sm:inline">Open dashboard</span> <ArrowRight className="hidden min-[380px]:block" /></Link></Button>
            </>) : (<>
              <Link to="/login" className="hidden px-2 text-[14.5px] font-medium text-muted-foreground transition-colors hover:text-foreground sm:inline">Sign in</Link>
              <Button asChild className="h-9 rounded-full px-4 text-[14px]"><Link to="/login">Get started <ArrowRight /></Link></Button>
            </>)}
            <Button variant="ghost" size="icon" className="lg:hidden" aria-label={menu ? 'Close menu' : 'Open menu'} aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
              {menu ? <X /> : <MenuIcon />}
            </Button>
          </div>
        </div>
        <AnimatePresence>
          {menu && (
            <motion.nav initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.22 }}
              className="overflow-hidden border-t lg:hidden" aria-label="Sections">
              <div className="mx-auto flex max-w-6xl flex-col px-4 py-3 sm:px-6">
                {NAV.map(([label, id]) => (
                  <a key={id} href={`#${id}`} onClick={() => setMenu(false)} className="flex items-center justify-between border-b py-3.5 text-base font-medium last:border-0">
                    {label}<ArrowRight className="size-4 text-muted-foreground" />
                  </a>
                ))}
                {me
                  ? <p className="mt-3 truncate text-center text-sm text-muted-foreground">Signed in as <span className="font-medium text-foreground">{me.user.email}</span></p>
                  : <Button variant="outline" asChild className="mt-3 h-11 rounded-full sm:hidden"><Link to="/login">Sign in</Link></Button>}
              </div>
            </motion.nav>
          )}
        </AnimatePresence>
      </div>
    </header>
  )
}

// ------------------------------------------------------------------ hero + product showcase

const RUN = [
  { icon: Search, text: 'Found “Senior Data Analyst” at Lumen Analytics' },
  { icon: Gauge, text: 'Checked it against your CV: strong fit' },
  { icon: FileText, text: 'Tailored your CV: keyword match 48% → 79%' },
  { icon: PenLine, text: 'Wrote a cover letter for it' },
  { icon: ListChecks, text: 'Filled 14 form fields from your CV' },
  { icon: Send, text: 'Application submitted' },
]
const SAYS = ['Finding jobs that fit…', 'Tailoring your CV…', 'Filling in the form…', 'Applying for you…']

function useRunStep() {
  const reduce = useReducedMotion()
  const [step, setStep] = useState(reduce ? RUN.length : 0)
  useEffect(() => {
    if (reduce) return
    const t = setInterval(() => setStep((s) => (s >= RUN.length + 3 ? 0 : s + 1)), 1150)
    return () => clearInterval(t)
  }, [reduce])
  return step
}

const ROWS = [
  { title: 'Senior Data Analyst', company: 'Lumen Analytics', where: 'Dublin · Hybrid', status: 'Submitted', cat: 'submitted', when: 'just now', match: [48, 79] },
  { title: 'Analytics Manager', company: 'Brightside Health', where: 'Remote · Ireland', status: 'Interview', cat: 'interview', when: '2 h ago', match: [52, 84] },
  { title: 'Business Intelligence Lead', company: 'Northwind Logistics', where: 'Manchester · Hybrid', status: 'Submitted', cat: 'submitted', when: '5 h ago', match: [44, 76] },
  { title: 'Senior Data Scientist', company: 'Harbor & Pine', where: 'London', status: 'Apply yourself', cat: 'yourself', when: 'yesterday' },
  { title: 'Product Analytics Lead', company: 'Fernhill Software', where: 'Remote · UK', status: 'Question for you', cat: 'answers', when: 'yesterday' },
]

function MockKpi({ icon: Icon, label, value, of, foot }: { icon: React.ElementType; label: string; value: number; of?: number; foot: string }) {
  return (
    <div className="rounded-xl border bg-gradient-to-t from-primary/[0.05] to-card p-3 dark:from-primary/10">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Icon className="size-3.5" />{label}</div>
      <div className="mt-1 font-heading text-xl font-bold tabular-nums tracking-tight">
        {value}{of !== undefined && <span className="text-xs font-medium text-muted-foreground"> / {of}</span>}
      </div>
      {of !== undefined ? <Progress value={(100 * value) / of} className="mt-2 h-1" /> : <div className="mt-2 h-1" />}
      <div className="mt-1.5 truncate text-[11px] text-muted-foreground">{foot}</div>
    </div>
  )
}

function RunLog({ step }: { step: number }) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" /><span className="relative inline-flex size-2 rounded-full bg-success" /></span>
          Working now
        </div>
        <span className="text-[11px] text-muted-foreground">1 of 6 today</span>
      </div>
      <ol className="mt-3 space-y-2.5">
        {RUN.map((r, i) => {
          const done = i < step, now = i === step
          return (
            <li key={r.text} className={cn('flex items-start gap-2.5 text-[13px] transition-colors duration-300', done ? 'text-foreground' : now ? 'text-foreground' : 'text-muted-foreground/60')}>
              <span className="mt-px grid size-4 place-items-center">
                {done ? <CircleCheck className="size-4 text-success" /> : now ? <LoaderCircle className="size-4 animate-spin text-primary" /> : <Circle className="size-3.5" />}
              </span>
              <span className={cn(now && 'font-medium')}>{r.text}</span>
            </li>
          )
        })}
      </ol>
      <div className="mt-4 grid grid-cols-2 gap-2">
        {['Tailored CV.pdf', 'Cover letter.pdf'].map((f, i) => (
          <div key={f} className={cn('flex items-center gap-1.5 truncate rounded-md border px-2 py-1.5 text-[11px] transition-opacity duration-500', step > 2 + i ? 'opacity-100' : 'opacity-30')}>
            <Paperclip className="size-3 shrink-0 text-muted-foreground" />{f}
          </div>
        ))}
      </div>
    </div>
  )
}

function ProductShot() {
  const step = useRunStep()
  const sent = step >= RUN.length
  const nav = [[LayoutDashboard, 'Dashboard'], [UserRound, 'Profile & CV'], [SlidersHorizontal, 'Job preferences'], [MessageSquareText, 'Questions']] as const
  return (
    <div className="relative">
      {/* the robot sits on the window's edge, saying what it's doing */}
      <motion.div className="absolute -top-[58px] right-4 z-10 flex items-end gap-2 sm:right-10" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.9, duration: 0.5 }}>
        <div className="relative mb-6 hidden h-8 min-w-44 overflow-hidden rounded-full border bg-card px-3 text-xs font-medium shadow-sm sm:block">
          <AnimatePresence mode="wait">
            <motion.span key={Math.floor(step / 3) % SAYS.length} className="absolute inset-0 grid place-items-center"
              initial={{ y: 12, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -12, opacity: 0 }} transition={{ duration: 0.25 }}>
              {SAYS[Math.floor(step / 3) % SAYS.length]}
            </motion.span>
          </AnimatePresence>
        </div>
        <motion.div className="will-change-transform" animate={{ y: [0, -5, 0] }} transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut' }}>
          <Robot size={76} className="drop-shadow-[0_14px_18px_oklch(0.55_0.23_267/0.35)]" />
        </motion.div>
      </motion.div>

      <div className="overflow-hidden rounded-2xl border bg-background shadow-[0_40px_80px_-40px_oklch(0.25_0.08_268/0.55)] ring-1 ring-black/[0.03] dark:shadow-[0_40px_80px_-30px_oklch(0_0_0/0.8)] dark:ring-white/[0.04]">
        {/* window bar */}
        <div className="flex h-10 items-center gap-3 border-b bg-muted/50 px-4">
          <div className="flex gap-1.5">{[0, 1, 2].map((i) => <span key={i} className="size-2.5 rounded-full bg-foreground/15" />)}</div>
          <div className="mx-auto hidden h-6 w-64 items-center justify-center gap-1.5 rounded-md bg-background/80 text-[11px] text-muted-foreground sm:flex"><Lock className="size-3" />Your JobBot dashboard</div>
          <ExampleTag className="ml-auto sm:ml-0" />
        </div>
        <div className="grid md:grid-cols-[188px_1fr]">
          {/* side rail, like the real app */}
          <aside className="hidden flex-col gap-1 bg-sidebar p-3 text-sidebar-foreground md:flex">
            <div className="mb-3 flex items-center gap-2 px-1.5 pt-1"><Robot size={24} /><Wordmark className="text-base text-sidebar-accent-foreground [&>span]:text-[oklch(0.75_0.14_265)]" /></div>
            {nav.map(([Icon, l], i) => (
              <div key={l} className={cn('flex items-center gap-2 rounded-md px-2 py-1.5 text-xs', i === 0 && 'bg-sidebar-accent text-sidebar-accent-foreground')}>
                <Icon className="size-3.5" />{l}
                {i === 3 && <span className="ml-auto rounded-full bg-sidebar-primary px-1.5 text-[10px] text-white">1</span>}
              </div>
            ))}
          </aside>
          <div className="min-w-0 space-y-4 p-3 sm:p-5">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <div className="text-[11px] text-muted-foreground">Tuesday</div>
                <div className="font-heading text-lg font-bold tracking-tight sm:text-xl">Good morning, Alex</div>
              </div>
              <Badge variant="outline" className="gap-1.5"><span className="size-1.5 rounded-full bg-success" />Applying</Badge>
            </div>
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
              <MockKpi icon={Send} label="Sent today" value={sent ? 6 : 5} of={10} foot={sent ? '4 more today' : '5 more today'} />
              <MockKpi icon={CalendarDays} label="This month" value={sent ? 112 : 111} of={300} foot="Across 3 countries" />
              <MockKpi icon={Briefcase} label="In your queue" value={48} foot="Matched to your CV" />
              <MockKpi icon={Inbox} label="Employer replies" value={5} foot="2 about interviews" />
            </div>
            <div className="grid gap-4 lg:grid-cols-[1fr_260px]">
              <div className="overflow-hidden rounded-xl border">
                <div className="flex items-center justify-between border-b bg-muted/40 px-3 py-2 text-[11px] font-medium text-muted-foreground">
                  <span>Applications</span><span className="hidden sm:inline">When</span>
                </div>
                <ul className="divide-y">
                  {ROWS.map((r, i) => {
                    const fresh = i === 0
                    return (
                      <li key={r.title} className="flex items-center gap-3 px-3 py-2.5">
                        <Avatar name={r.company} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] font-medium">{r.title}</div>
                          <div className="truncate text-[11px] text-muted-foreground">{r.company} · {r.where}</div>
                          {r.match && (!fresh || sent) && (
                            <div className="mt-0.5 flex items-center gap-1 text-[10.5px] text-muted-foreground tabular-nums">
                              <TrendingUp className="size-3" />Keyword match {r.match[0]}% → <span className="font-medium text-success">{r.match[1]}%</span>
                            </div>
                          )}
                        </div>
                        {fresh && !sent ? (
                          <Badge variant="outline" className="gap-1 bg-muted text-muted-foreground"><LoaderCircle className="animate-spin" />Applying</Badge>
                        ) : (
                          <Badge variant="outline" className={cn('gap-1', TONE[r.cat])}>
                            {r.cat === 'interview' ? <Sparkles /> : r.cat === 'yourself' ? <Hand /> : r.cat === 'answers' ? <MessageSquareText /> : <CircleDot />}
                            <span className="max-[420px]:hidden">{r.status}</span>
                          </Badge>
                        )}
                        <span className="hidden w-16 shrink-0 text-right text-[11px] text-muted-foreground sm:block">{r.when}</span>
                      </li>
                    )
                  })}
                </ul>
              </div>
              <RunLog step={step} />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

// The product video (public/video, a 720p web copy of marketing/customer-promo/jobbot-promo.mp4).
// It starts muted and looping, as browsers only autoplay silent video; one tap restarts it with sound.
function PromoVideo() {
  const ref = useRef<HTMLVideoElement>(null)
  const reduce = useReducedMotion()
  const [withSound, setWithSound] = useState(false)
  const playWithSound = () => {
    const v = ref.current
    if (!v) return
    v.currentTime = 0
    v.muted = false
    v.loop = false
    setWithSound(true)
    void v.play()
  }
  return (
    <div className="relative overflow-hidden rounded-2xl border bg-card shadow-2xl shadow-primary/15 ring-1 ring-foreground/5">
      <video ref={ref} className="block aspect-video w-full bg-muted" src="/video/jobbot-promo.mp4" poster="/video/jobbot-promo-poster.jpg"
        autoPlay={!reduce} muted loop playsInline preload={reduce ? 'none' : 'auto'} controls={withSound}
        aria-label="JobBot product video: from your CV to sent applications, with sample data" />
      {!withSound && (
        <button type="button" onClick={playWithSound}
          className="group absolute inset-0 flex items-start justify-end p-3 sm:p-5">
          <span className="inline-flex items-center gap-2 rounded-full bg-background/95 px-3.5 py-2 text-xs sm:px-5 sm:py-2.5 sm:text-sm font-medium text-foreground shadow-lg backdrop-blur transition-transform group-hover:scale-105">
            {reduce ? <Play className="size-4 text-primary" /> : <Volume2 className="size-4 text-primary" />}
            {reduce ? 'Play the video' : 'Watch with sound'} <span className="text-muted-foreground">· 1:34</span>
          </span>
        </button>
      )}
    </div>
  )
}

function Hero() {
  return (
    <section className="relative overflow-hidden pb-16 sm:pb-24">
      <Grid className="opacity-60 [mask-image:radial-gradient(ellipse_70%_55%_at_50%_0%,black,transparent)]" />
      <div aria-hidden className="pointer-events-none absolute top-[38rem] left-1/2 h-[28rem] w-[min(64rem,90vw)] -translate-x-1/2 rounded-full bg-primary/15 blur-[110px] dark:bg-primary/20" />
      <div className="relative mx-auto max-w-6xl px-4 pt-14 sm:px-6 sm:pt-24">
        <div className="mx-auto max-w-3xl text-center">
          <motion.a href="#how" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}
            className="group inline-flex items-center gap-2 rounded-full border bg-card/80 py-1 pr-3 pl-1 text-sm shadow-xs backdrop-blur transition-colors hover:border-primary/40">
            <span className="rounded-full bg-foreground px-2 py-0.5 text-xs font-medium text-background">Every field</span>
            <span className="text-muted-foreground">Every country. One CV.</span>
            <ArrowRight className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
          </motion.a>
          <motion.h1 initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.05, ease: EASE }}
            className="mt-7 font-heading text-[2.75rem] leading-[0.98] font-bold tracking-[-0.045em] text-balance sm:text-7xl lg:text-[5.25rem]">
            You do the interviews.{' '}
            <span className="bg-gradient-to-r from-primary via-[oklch(0.58_0.22_285)] to-chart-2 bg-clip-text text-transparent">JobBot does the applying.</span>
          </motion.h1>
          <motion.p initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.15, ease: EASE }}
            className="mx-auto mt-6 max-w-2xl text-lg text-pretty text-muted-foreground sm:text-xl">
            It reads your CV, finds jobs that genuinely fit, writes a tailored CV and cover letter for each one, keyword-matched
            for the employer’s applicant-tracking system (ATS), then fills in the application and sends it. Every working day,
            while you get on with life.
          </motion.p>
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.25, ease: EASE }}
            className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Button asChild className="h-12 w-full rounded-full px-7 text-base shadow-lg shadow-primary/30 sm:w-auto">
              <StartLink to="/login">Start your free trial <ArrowRight className="size-4" /></StartLink>
            </Button>
            <Button variant="outline" asChild className="h-12 w-full rounded-full px-7 text-base sm:w-auto">
              <a href="#video"><Play className="size-4" />Watch the video <span className="text-muted-foreground">1:34</span></a>
            </Button>
          </motion.div>
          <motion.ul initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.45 }}
            className="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm text-muted-foreground">
            {['10 free applications', 'Never invents an answer', 'Pause any time'].map((t) => (
              <li key={t} className="flex items-center gap-1.5"><Check className="size-4 text-success" />{t}</li>
            ))}
          </motion.ul>
        </div>
        <motion.div className="mx-auto mt-14 max-w-4xl scroll-mt-24 sm:mt-16" id="video"
          initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, delay: 0.3, ease: EASE }}>
          <PromoVideo />
        </motion.div>
        <motion.div className="mx-auto mt-24 max-w-5xl [perspective:1600px] sm:mt-28"
          initial={{ opacity: 0, y: 48, rotateX: 10 }} animate={{ opacity: 1, y: 0, rotateX: 0 }} transition={{ duration: 1, delay: 0.35, ease: EASE }}>
          <ProductShot />
        </motion.div>
      </div>
    </section>
  )
}

function Facts() {
  const facts = [
    ['16,000+', 'employer career pages searched'],
    ['Every field', 'from warehouses to hospitals to software'],
    ['1 per job', 'tailored CV and cover letter, ATS keyword-matched'],
    ['0', 'made-up answers, ever'],
  ]
  return (
    <section className="border-y bg-card/50">
      <div className="mx-auto grid max-w-6xl grid-cols-2 px-4 sm:px-6 lg:grid-cols-4">
        {facts.map(([b, t], i) => (
          <Reveal key={b} delay={i * 0.06} className={cn('px-2 py-8 sm:px-6', i % 2 === 1 && 'border-l', i >= 2 && 'max-lg:border-t', i === 2 && 'lg:border-l')}>
            <div className="bg-gradient-to-br from-foreground to-primary bg-clip-text font-heading text-3xl font-bold tracking-tight text-transparent sm:text-4xl">{b}</div>
            <div className="mt-1 text-sm text-muted-foreground">{t}</div>
          </Reveal>
        ))}
      </div>
    </section>
  )
}

// ------------------------------------------------------------------ how it works

function Chip({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('inline-flex items-center gap-1 rounded-full border bg-background px-2.5 py-1 text-xs', className)}>{children}</span>
}

function StepOne() {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 rounded-lg border bg-background p-2.5">
        <span className="grid size-8 place-items-center rounded-md bg-muted"><FileText className="size-4 text-muted-foreground" /></span>
        <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">Alex_Morgan_CV.pdf</div><div className="text-[11px] text-muted-foreground">Read · 6 years’ experience found</div></div>
        <CircleCheck className="size-4 text-success" />
      </div>
      <div className="space-y-2 text-xs">
        <div className="flex flex-wrap gap-1.5"><Chip><Globe className="size-3" />Ireland</Chip><Chip><Globe className="size-3" />United Kingdom</Chip><Chip>Remote or hybrid</Chip></div>
        <div className="flex flex-wrap gap-1.5"><Chip className="border-primary/30 bg-primary/5 text-primary">Senior Data Analyst</Chip><Chip className="border-primary/30 bg-primary/5 text-primary">Analytics Manager</Chip></div>
        <div className="flex flex-wrap gap-1.5"><Chip className="text-muted-foreground line-through">Gambling</Chip></div>
      </div>
    </div>
  )
}

function StepTwo() {
  const jobs = [['Senior Data Analyst', 'Fernhill Software', 92], ['Analytics Manager', 'Northwind Logistics', 84], ['Business Intelligence Lead', 'Kestrel Group', 71]] as const
  return (
    <ul className="space-y-2">
      {jobs.map(([t, c, s], i) => (
        <li key={t} className="rounded-lg border bg-background p-2.5">
          <div className="flex items-center gap-2.5">
            <Avatar name={c} className="size-7 text-[11px]" />
            <div className="min-w-0 flex-1"><div className="truncate text-[13px] font-medium">{t}</div><div className="truncate text-[11px] text-muted-foreground">{c}</div></div>
            <span className="text-xs font-semibold tabular-nums">{s}%</span>
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
            <motion.div className="h-full rounded-full bg-primary" initial={{ width: 0 }} whileInView={{ width: `${s}%` }} viewport={{ once: true }} transition={{ duration: 1, delay: 0.2 + i * 0.15, ease: EASE }} />
          </div>
        </li>
      ))}
    </ul>
  )
}

function StepThree() {
  const fields = [['Full name', 'from your CV'], ['Right to work in Ireland', 'from your CV'], ['Notice period', 'your answer'], ['CV', 'tailored · match 79%'], ['Cover letter', 'written for this job']]
  return (
    <div className="rounded-lg border bg-background p-3">
      <ul className="space-y-2">
        {fields.map(([f, s], i) => (
          <motion.li key={f} className="flex items-center gap-2 text-[13px]" initial={{ opacity: 0, x: -6 }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true }} transition={{ delay: 0.15 + i * 0.12 }}>
            <Check className="size-3.5 text-success" /><span className="font-medium">{f}</span><span className="ml-auto text-[11px] text-muted-foreground">{s}</span>
          </motion.li>
        ))}
      </ul>
      <div className="mt-3 flex items-center justify-center gap-1.5 rounded-md bg-success/12 py-1.5 text-xs font-medium text-success"><Send className="size-3.5" />Submitted</div>
    </div>
  )
}

function HowItWorks() {
  const steps = [
    { n: '01', title: 'Upload your CV and say what you want', text: 'Countries, remote or on-site, job titles — or just the companies you care about. JobBot suggests titles from your CV. About ten minutes, once.', art: <StepOne /> },
    { n: '02', title: 'It finds the jobs that fit', text: 'Employers’ own career pages, checked every day. Each posting is read and weighed against your experience and right to work.', art: <StepTwo /> },
    { n: '03', title: 'It applies, properly', text: 'A CV rewritten in each job’s own words for applicant-tracking (ATS) keyword checks, a cover letter for that company, the form filled in and submitted. Anything only you can answer comes to you — once.', art: <StepThree /> },
  ]
  return (
    <section id="how" className="scroll-mt-16 py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionTitle eyebrow="How it works" title="From your CV to sent applications, on autopilot"
          intro="Set it up once. After that it works through each working day, spaced out in the hours of each job’s country." />
        <div className="relative mt-16 grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div aria-hidden className="absolute top-[30px] right-[16%] left-[16%] hidden border-t border-dashed lg:block" />
          {steps.map((s, i) => (
            <Reveal key={s.n} delay={i * 0.1} className="relative flex min-w-0 flex-col rounded-2xl border bg-card p-6">
              <div className="flex items-center gap-3">
                <span className="grid size-9 place-items-center rounded-full border bg-background font-heading text-sm font-bold tabular-nums">{s.n}</span>
              </div>
              <h3 className="mt-5 font-heading text-xl font-bold tracking-tight">{s.title}</h3>
              <p className="mt-2 text-[15px] text-muted-foreground">{s.text}</p>
              <div className="mt-6 flex-1 rounded-xl bg-muted/50 p-3">{s.art}</div>
            </Reveal>
          ))}
        </div>
        <Reveal className="mt-4 text-right"><ExampleTag>Illustrations use example data</ExampleTag></Reveal>
      </div>
    </section>
  )
}

// ------------------------------------------------------------------ it asks, it never guesses

function Bubble({ from, children }: { from: 'bot' | 'you'; children: ReactNode }) {
  const bot = from === 'bot'
  return (
    <motion.div variants={{ hidden: { opacity: 0, y: 10, scale: 0.98 }, show: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.4, ease: EASE } } }}
      className={cn('flex max-w-[92%] items-end gap-2.5', !bot && 'flex-row-reverse self-end')}>
      {bot ? <Robot size={30} className="mb-0.5" /> : <span className="mb-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-foreground text-xs font-semibold text-background">A</span>}
      <div className={cn('rounded-2xl px-4 py-2.5 text-[14.5px] leading-relaxed',
        bot ? 'rounded-bl-md border bg-card' : 'rounded-br-md bg-primary text-primary-foreground')}>{children}</div>
    </motion.div>
  )
}

function AsksSection() {
  return (
    <section id="honest" className="relative scroll-mt-16 overflow-hidden border-y bg-muted/40 py-24 sm:py-32">
      <div className="mx-auto grid max-w-6xl items-center gap-14 px-4 sm:px-6 lg:grid-cols-[0.9fr_1.1fr]">
        <div>
          <SectionTitle eyebrow="Honest by design" title={<>It asks.<br />It never guesses.</>}
            intro="Many auto-apply tools fill the gaps with made-up answers. JobBot works like a careful assistant: when a form asks something your CV doesn’t say, it asks you once — and remembers." />
          <Reveal delay={0.1}>
            <ul className="mt-8 space-y-4">
              {[
                ['Answers come only from your CV and from you', 'Nothing is invented to get through a form.'],
                ['Asked once, reused everywhere', 'Your answer goes on every later form that asks the same thing.'],
                ['Every application on the record', 'Each one is listed with the CV and cover letter that went with it, and its keyword match.'],
              ].map(([t, d]) => (
                <li key={t} className="flex gap-3">
                  <CircleCheck className="mt-0.5 size-5 shrink-0 text-success" />
                  <div><div className="font-medium">{t}</div><div className="text-sm text-muted-foreground">{d}</div></div>
                </li>
              ))}
            </ul>
          </Reveal>
        </div>
        <Reveal delay={0.1}>
          <div className="relative rounded-3xl border bg-background p-4 shadow-[0_30px_60px_-34px_oklch(0.25_0.08_268/0.45)] sm:p-6">
            <div className="mb-4 flex items-center justify-between border-b pb-3">
              <div className="flex items-center gap-2 text-sm font-semibold"><MessageSquareText className="size-4 text-muted-foreground" />Questions</div>
              <ExampleTag>Example conversation</ExampleTag>
            </div>
            <motion.div className="flex flex-col gap-3" initial="hidden" whileInView="show" viewport={{ once: true, margin: '-120px' }}
              variants={{ show: { transition: { staggerChildren: 0.55 } } }}>
              <Bubble from="you">Senior data and analytics roles, remote or hybrid, Ireland or the UK. Nothing in gambling.</Bubble>
              <Bubble from="bot">Got it. <b>38 jobs</b> fit your CV — I’m applying to the best 6 today, each with its own CV and cover letter.</Bubble>
              <Bubble from="bot">
                Brightside Health asks: <i>“What is your notice period?”</i> Your CV doesn’t say — what should I tell them?
                <span className="mt-2.5 flex flex-wrap gap-1.5">
                  {['2 weeks', '1 month', '3 months'].map((c) => (
                    <span key={c} className={cn('rounded-full border px-2.5 py-0.5 text-xs font-medium', c === '1 month' ? 'border-primary bg-primary/10 text-primary' : 'text-muted-foreground')}>{c}</span>
                  ))}
                </span>
              </Bubble>
              <Bubble from="you">One month.</Bubble>
              <Bubble from="bot">Saved, and the application is sent. I’ll use that answer on every form that asks the same.</Bubble>
              <motion.div variants={{ hidden: { opacity: 0 }, show: { opacity: 1 } }}
                className="mt-2 flex items-center gap-3 rounded-xl border border-dashed p-3 text-sm">
                <MailCheck className="size-4 shrink-0 text-success" />
                <span className="min-w-0 flex-1"><span className="font-medium">Notice period</span><span className="text-muted-foreground"> → “1 month”</span></span>
                <Badge variant="secondary" className="shrink-0">Reused on 4 forms</Badge>
              </motion.div>
            </motion.div>
          </div>
        </Reveal>
      </div>
    </section>
  )
}

// ------------------------------------------------------------------ features

const FIELDS = ['Healthcare', 'Retail', 'Logistics', 'Hospitality', 'Public sector', 'Software', 'Finance', 'Education', 'Engineering', 'Customer service', 'Construction', 'Marketing', 'Science', 'Admin']
const COUNTRIES = ['Ireland', 'United Kingdom', 'Germany', 'Netherlands', 'Canada', 'United States', 'Australia', 'India', 'Spain', 'Singapore', 'France', 'UAE']

function Marquee({ items, reverse }: { items: string[]; reverse?: boolean }) {
  const reduce = useReducedMotion()
  return (
    <div className="flex overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_12%,black_88%,transparent)]">
      <motion.div className="flex shrink-0 gap-2 pr-2" animate={reduce ? undefined : { x: reverse ? ['-50%', '0%'] : ['0%', '-50%'] }}
        transition={{ duration: 40, repeat: Infinity, ease: 'linear' }}>
        {[...items, ...items].map((t, i) => <Chip key={i} className="py-1.5 text-sm whitespace-nowrap">{t}</Chip>)}
      </motion.div>
    </div>
  )
}

// A soft light follows the pointer across the card (CSS variables, no re-render).
const follow = (e: React.MouseEvent<HTMLElement>) => {
  const r = e.currentTarget.getBoundingClientRect()
  e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`)
  e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`)
}

function Feature({ title, icon: Icon, text, children, className }: { title: string; icon: React.ElementType; text: string; children?: ReactNode; className?: string }) {
  return (
    <Reveal className={cn('min-w-0', className)}>
      <motion.div whileHover={{ y: -3 }} transition={{ duration: 0.2 }} onMouseMove={follow}
        className="group relative flex h-full flex-col overflow-hidden rounded-2xl border bg-card transition-[border-color,box-shadow] hover:border-primary/30 hover:shadow-[0_24px_48px_-30px_oklch(0.4_0.15_268/0.55)]">
        <div aria-hidden className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100 [background:radial-gradient(420px_circle_at_var(--mx)_var(--my),oklch(0.55_0.23_267/0.09),transparent_60%)]" />
        <div aria-hidden className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-primary/40 to-transparent opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
        <div className="relative p-6 pb-0">
          <h3 className="flex items-center gap-2.5 font-heading text-lg font-bold tracking-tight">
            <span className="grid size-8 place-items-center rounded-lg bg-primary/10 ring-1 ring-primary/15"><Icon className="size-4 text-primary" /></span>{title}</h3>
          <p className="mt-2 text-[15px] text-muted-foreground">{text}</p>
        </div>
        <div className="relative mt-auto p-6 pt-6">{children}</div>
      </motion.div>
    </Reveal>
  )
}

function Features() {
  return (
    <section id="features" className="scroll-mt-16 py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionTitle eyebrow="Why JobBot" title="Built to get real applications through" />
        <div className="mt-14 grid grid-cols-1 gap-4 md:grid-cols-6">
          <Feature className="md:col-span-4" icon={Globe} title="Every field, worldwide"
            text="Healthcare, retail, logistics, hospitality, the public sector, tech — straight from employers’ own career pages in the countries you choose.">
            <div className="-mx-6 space-y-2"><Marquee items={FIELDS} /><Marquee items={COUNTRIES} reverse /></div>
          </Feature>
          <Feature className="md:col-span-2" icon={FileText} title="Tailored for each job, ATS-ready" text="Your CV rewritten in each posting’s own words, so applicant-tracking (ATS) keyword searches find you — using only what is true. You see the keyword match before and after.">
            <div className="space-y-1.5 rounded-lg border bg-background p-3">
              <div className="h-2 w-2/5 rounded bg-foreground/70" />
              <div className="h-1.5 w-full rounded bg-muted" />
              <div className="flex gap-1"><div className="h-1.5 w-1/3 rounded bg-primary/50" /><div className="h-1.5 flex-1 rounded bg-muted" /></div>
              <div className="h-1.5 w-5/6 rounded bg-muted" />
              <div className="flex gap-1"><div className="h-1.5 w-1/4 rounded bg-muted" /><div className="h-1.5 w-1/3 rounded bg-primary/50" /><div className="h-1.5 flex-1 rounded bg-muted" /></div>
              <div className="pt-1 text-[11px] text-muted-foreground">Highlighted: matched to the posting</div>
              <div className="flex items-center justify-between border-t pt-2 text-[11px] tabular-nums">
                <span className="flex items-center gap-1 text-muted-foreground"><TrendingUp className="size-3" />Keyword match</span>
                <span><span className="text-muted-foreground">48% → </span><span className="font-semibold text-success">79%</span></span>
              </div>
            </div>
          </Feature>
          <Feature className="md:col-span-2" icon={Mail} title="Your inbox, working for you" text="Connect Gmail and it reads the security codes job sites email you, and enters them itself. On Pro and Max it also spots employers’ replies and sends you a weekly summary.">
            <ul className="divide-y rounded-lg border bg-background text-[12.5px]">
              {[['Your verification code', 'Entered for you', KeyRound], ['Interview invitation', 'Spotted', Sparkles], ['Your week with JobBot', 'Summary', CalendarDays]].map(([s, t, I]) => {
                const Icon = I as React.ElementType
                return <li key={s as string} className="flex items-center gap-2 px-3 py-2"><Icon className="size-3.5 text-muted-foreground" /><span className="truncate">{s as string}</span><span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{t as string}</span></li>
              })}
            </ul>
          </Feature>
          <Feature className="md:col-span-2" icon={Hand} title="Nothing slips through" text="Jobs behind a CAPTCHA or an account go to “Apply yourself”, with your tailored CV and cover letter ready.">
            <div className="rounded-lg border bg-background p-3">
              <div className="flex items-center gap-2.5"><Avatar name="Harbor & Pine" className="size-7 text-[11px]" /><div className="min-w-0 flex-1"><div className="truncate text-[13px] font-medium">Senior Data Scientist</div><div className="text-[11px] text-muted-foreground">Harbor & Pine</div></div>
                <Badge variant="outline" className={TONE.yourself}>CAPTCHA</Badge></div>
              <div className="mt-2.5 grid grid-cols-2 gap-1.5 text-[11px]">
                <span className="flex items-center justify-center gap-1 rounded-md border py-1"><Paperclip className="size-3" />CV ready</span>
                <span className="flex items-center justify-center gap-1 rounded-md border py-1"><Paperclip className="size-3" />Letter ready</span>
              </div>
            </div>
          </Feature>
          <Feature className="md:col-span-2" icon={SlidersHorizontal} title="You stay in control" text="Pause any time, choose how many applications go out a day, rule out companies you’d never work for, and see every application with its documents.">
            <div className="space-y-2.5 rounded-lg border bg-background p-3 text-[13px]">
              <label className="flex items-center justify-between"><span>Applying</span><Switch defaultChecked aria-label="Example switch" /></label>
              <div className="flex items-center justify-between"><span>Applications a day</span><span className="rounded-md border px-2 py-0.5 text-xs font-semibold tabular-nums">6</span></div>
              <div className="flex items-center justify-between gap-2"><span>Never apply to</span><Chip className="text-muted-foreground line-through">Current employer</Chip></div>
            </div>
          </Feature>
        </div>
      </div>
    </section>
  )
}

// ------------------------------------------------------------------ pricing

const COLS: Record<number, string> = { 1: 'md:max-w-md md:mx-auto', 2: 'md:grid-cols-2 md:max-w-3xl md:mx-auto', 3: 'md:grid-cols-3', 4: 'md:grid-cols-2 lg:grid-cols-4' }

function Pricing({ data, loading }: { data?: Public; loading: boolean }) {
  const plans = data?.plans || []
  const best = Math.floor(plans.length / 2)
  const hasLocal = data && data.currency && data.currency !== 'USD' && plans.some((p) => p.local)
  return (
    <section id="pricing" className="scroll-mt-16 border-y bg-muted/40 py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionTitle center eyebrow="Pricing" title="Simple monthly plans"
          intro={<>Start free: {data?.trial?.applications ?? 10} applications within {data?.trial?.days ?? 3} days. Prices in US dollars{hasLocal ? `; the ≈ amounts are in your own currency (${data!.currency})` : ''}.</>} />

        <Reveal className="mx-auto mt-12 flex max-w-3xl flex-col items-center gap-4 rounded-2xl border border-dashed bg-background/60 p-4 text-center sm:flex-row sm:text-left">
          <Robot size={44} />
          <div className="flex-1">
            <div className="font-medium">Try {data?.trial?.applications ?? 10} applications free, within {data?.trial?.days ?? 3} days</div>
            <div className="text-sm text-muted-foreground">{data?.trial?.auto ?? 5} sent for you automatically, plus {data?.trial?.self ?? 5} with your tailored CV and cover letter ready for you to send yourself — with email alerts and reply spotting on all of them. Choose a plan only if you want to carry on.</div>
          </div>
          <Button asChild variant="outline" className="h-10 rounded-full px-5"><StartLink to="/login">Start free</StartLink></Button>
        </Reveal>

        <div className={cn('mt-8 grid gap-5', COLS[Math.min(4, Math.max(1, plans.length || 3))])}>
          {loading && !plans.length
            ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-[430px] rounded-2xl" />)
            : plans.map((p, i) => {
              const pop = i === best && plans.length > 1
              return (
                <Reveal key={p.id} delay={i * 0.08} className={cn(pop && 'md:-my-3')}>
                  <div className={cn('relative flex h-full flex-col rounded-2xl border bg-card p-7',
                    pop && 'border-primary/50 shadow-[0_30px_60px_-30px_oklch(0.55_0.23_267/0.55)] ring-1 ring-primary/40 md:py-10')}>
                    <div className="flex items-center justify-between">
                      <h3 className="font-heading text-lg font-bold">{p.name}</h3>
                      {pop && <Badge className="rounded-full">Most popular</Badge>}
                    </div>
                    <div className="mt-5 flex items-baseline gap-1">
                      <span className="font-heading text-5xl font-bold tracking-[-0.04em]">{p.price}</span>
                      <span className="text-muted-foreground">/month</span>
                    </div>
                    <div className="mt-1.5 min-h-5 text-sm text-muted-foreground">
                      {[p.local && `${p.local} a month`, p.priceQuarter && `or ${p.priceQuarter} for 3 months, paid once`].filter(Boolean).join(' · ')}
                      {!!p.save && <Badge variant="secondary" className="ml-1.5 rounded-full bg-success/12 align-middle text-success">Save {p.save}%</Badge>}
                    </div>
                    <ul className="mt-7 space-y-3 text-[15px]">
                      {p.lead && <li><span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-sm font-semibold text-primary ring-1 ring-primary/20"><Plus className="size-3.5" strokeWidth={3} />{p.lead}</span></li>}
                      {(p.highlights || []).map((f) => (
                        <li key={f} className="flex gap-2.5"><Check className={cn('mt-0.5 size-4 shrink-0', pop ? 'text-primary' : 'text-success')} />{f}</li>
                      ))}
                    </ul>
                    <Button asChild variant={pop ? 'default' : 'outline'} className={cn('mt-8 h-11 w-full rounded-full text-[15px]', pop && 'shadow-md shadow-primary/30')}>
                      <StartLink to={`/login?returnTo=${encodeURIComponent(`/app/billing?plan=${p.id}`)}`}>Buy now</StartLink>
                    </Button>
                  </div>
                </Reveal>
              )
            })}
        </div>

        {!!data?.everyPlan?.length && (
          <Reveal className="mx-auto mt-10 max-w-4xl rounded-2xl border bg-card/60 p-6">
            <div className="text-sm font-semibold">Every plan includes</div>
            <ul className="mt-3 grid gap-x-8 gap-y-2 text-sm text-muted-foreground sm:grid-cols-2">
              {data.everyPlan.map((t) => <li key={t} className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0 text-success" />{t}</li>)}
            </ul>
          </Reveal>
        )}

        <Reveal className="mt-14 grid gap-6 border-t pt-10 sm:grid-cols-2 lg:grid-cols-4">
          {[
            [Lock, 'Encrypted keys', 'Your AI key and Gmail access are encrypted with AES-256. Your data is never sold.'],
            [ShieldCheck, 'Easy sign-in', 'Google, or a one-time code sent to your email. No password to remember.'],
            [Pause, 'Cancel or pause any time', 'Nothing renews automatically. 3-month plans are one payment. Pause with one click.'],
            [KeyRound, 'Your own free AI key', 'Bring a free NVIDIA key — the setup walks you through it in two minutes.'],
          ].map(([I, t, d]) => {
            const Icon = I as React.ElementType
            return (
              <div key={t as string}>
                <div className="flex items-center gap-2 font-medium"><Icon className="size-4 text-muted-foreground" />{t as string}</div>
                <p className="mt-1.5 text-sm text-muted-foreground">{d as string}</p>
              </div>
            )
          })}
        </Reveal>
      </div>
    </section>
  )
}

// ------------------------------------------------------------------ FAQ

const FAQ: [string, string][] = [
  ['Will it apply to jobs I don’t want?', 'It only applies to jobs that match your CV, titles, countries and work setting. You can also limit it to particular companies, and pause it any time.'],
  ['Does it make things up to get through forms?', 'Never. Answers come from your CV and the answers you give. Anything else is left for you on the Questions page — and reused once you answer.'],
  ['Will my CV get past ATS (applicant tracking systems)?', 'Most employers keep applications in an ATS, and recruiters search it by keywords. JobBot rewrites your CV in each job’s own words and shows the keyword match before and after — for example 48% → 79%. It only uses skills you really have (from your CV, your portfolio or skills you add), so how high a score can go depends on your experience. Skills a job asks for that your CV doesn’t show are listed: add the ones you have and every later CV can use them. On Pro and Max, a skills report shows which ones employers ask for most. No tool can honestly promise to “beat” an ATS; JobBot makes sure the skills you have are easy to find.'],
  ['Which fields and countries does it cover?', 'Every field — from warehouses and hospitals to offices and software — across roughly 16,000 employers’ own career pages. You choose the countries and whether you want remote, hybrid or on-site work.'],
  ['What happens to jobs it can’t send by itself?', 'If a form asks something only you can answer (your notice period, say), the job waits on your Questions page; answer once and the next run sends it for you, and your answer is reused on later forms. If a site needs a person — a CAPTCHA, creating an account, a job system JobBot can’t use — the job goes to your “Apply yourself” list with its tailored CV and cover letter ready, so applying by hand takes a couple of minutes. How many your plan prepares each month is shown on its card; they don’t use up your automatic applications.'],
  ['Why do I need my own AI key?', 'It keeps the price low and your usage private. NVIDIA’s key is free and takes about two minutes; the dashboard walks you through it. It is stored encrypted with AES-256.'],
  ['What does it do with my Gmail?', 'Only what you turn on: reading the security codes job sites email while it applies, putting its own alerts in your inbox, and (if you choose) spotting employers’ replies and sending a weekly summary. Nothing else is read or kept.'],
  ['What happens after the free trial?', 'The trial gives you 10 applications within 3 days of signing up: 5 sent for you automatically, plus 5 prepared for you to send yourself where a site needs a person. After that, pick a plan to keep going — or simply stop; nothing is charged automatically.'],
  ['How do I pay?', 'By bank transfer in euros, from any country, at the day’s exchange rate — the exact amount is shown when you choose a plan. Add the receipt in Plan & billing and your plan starts once the payment is confirmed, usually within a day.'],
  ['Can I cancel?', 'Yes. Nothing renews automatically: a plan simply ends after its month (or 3 months) unless you pay again. Pause any time, or delete your account and everything in it from your settings.'],
]

function FaqItem({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="border-b">
      <CollapsibleTrigger className="flex w-full items-center justify-between gap-4 py-5 text-left font-medium transition-colors hover:text-primary">
        {q}
        <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-300', open && 'rotate-180')} />
      </CollapsibleTrigger>
      <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down">
        <p className="pb-5 text-pretty text-muted-foreground">{a}</p>
      </CollapsibleContent>
    </Collapsible>
  )
}

function Faq({ contact }: { contact?: string }) {
  return (
    <section id="faq" className="scroll-mt-16 py-24 sm:py-32">
      <div className="mx-auto grid max-w-6xl gap-12 px-4 sm:px-6 lg:grid-cols-[0.8fr_1.2fr]">
        <div>
          <SectionTitle eyebrow="FAQ" title="Questions people ask" />
          {contact && (
            <Reveal delay={0.1}>
              <p className="mt-5 text-muted-foreground">Something else? <a href={`mailto:${contact}`} className="font-medium text-foreground underline decoration-primary/40 underline-offset-4 hover:decoration-primary">Email us</a> — a person replies.</p>
            </Reveal>
          )}
        </div>
        <Reveal delay={0.05} className="border-t">
          {FAQ.map(([q, a]) => <FaqItem key={q} q={q} a={a} />)}
        </Reveal>
      </div>
    </section>
  )
}

// ------------------------------------------------------------------ closing call + footer

// Moves only with transform (GPU), so it stays smooth; the glow and shadow are separate layers.
function FloatingRobot() {
  const reduce = useReducedMotion()
  const loop = { duration: 3.6, repeat: Infinity, ease: 'easeInOut' } as const
  return (
    <div className="relative mx-auto grid size-32 place-items-center">
      <div aria-hidden className="absolute inset-2 rounded-full bg-[oklch(0.65_0.2_265/0.35)] blur-2xl" />
      <motion.div aria-hidden className="absolute bottom-1 h-3 w-16 rounded-[50%] bg-black/35 blur-[6px]"
        animate={reduce ? undefined : { scaleX: [1, 0.8, 1], opacity: [0.55, 0.35, 0.55] }} transition={loop} />
      <motion.div className="relative will-change-transform" animate={reduce ? undefined : { y: [0, -8, 0] }} transition={loop}>
        <Robot size={96} />
      </motion.div>
    </div>
  )
}

function FinalCta() {
  return (
    <section className="px-4 pb-24 sm:px-6">
      <Reveal className="relative mx-auto max-w-6xl overflow-hidden rounded-3xl bg-[linear-gradient(135deg,oklch(0.24_0.1_268),oklch(0.33_0.17_272)_55%,oklch(0.36_0.16_295))] px-6 py-16 text-center text-white sm:py-20">
        <div className="pointer-events-none absolute -top-48 left-1/2 size-[560px] -translate-x-1/2 rounded-full bg-[oklch(0.62_0.2_265/0.45)] blur-3xl" />
        <div className="pointer-events-none absolute -right-32 -bottom-56 size-[460px] rounded-full bg-[oklch(0.65_0.2_305/0.35)] blur-3xl" />
        <Grid className="opacity-[0.3] [--border:oklch(1_0_0/0.1)] [mask-image:radial-gradient(ellipse_60%_70%_at_50%_100%,black,transparent)]" />
        <div className="relative">
          <FloatingRobot />
          <h2 className="mx-auto mt-6 max-w-2xl font-heading text-3xl leading-tight font-bold tracking-[-0.03em] text-balance sm:text-5xl">
            Let the applications go out while you prepare for interviews
          </h2>
          <ul className="mx-auto mt-6 flex max-w-xl flex-wrap justify-center gap-x-6 gap-y-2 text-[15px] text-white/85">
            {['10 free applications', 'No card needed', 'Ready in about ten minutes'].map((t) => (
              <li key={t} className="flex items-center gap-1.5"><CircleCheck className="size-4 text-[oklch(0.82_0.14_160)]" />{t}</li>
            ))}
          </ul>
          <div className="mt-9 flex flex-wrap justify-center gap-3">
            <Button asChild className="h-12 rounded-full bg-white px-7 text-base text-[oklch(0.25_0.1_270)] shadow-lg shadow-black/20 hover:bg-white/90">
              <StartLink to="/login">Start your free trial <ArrowRight className="size-4" /></StartLink>
            </Button>
            <Button asChild variant="outline" className="h-12 rounded-full border-white/30 bg-white/5 px-7 text-base text-white hover:bg-white/10 hover:text-white">
              <a href="#pricing">See the plans</a>
            </Button>
          </div>
        </div>
      </Reveal>
    </section>
  )
}

// The builder's card in the footer, from the product video's closing frame.
const BUILDER_LINKS = [
  { label: 'Email', href: 'mailto:hksahni0@gmail.com', color: '#ea4335',
    path: 'M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z' },
  { label: 'LinkedIn', href: 'https://www.linkedin.com/in/prateek-sahni-meng', color: '#0a66c2',
    path: 'M20.45 20.45h-3.55v-5.57c0-1.33-.03-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.36V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28ZM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13ZM7.12 20.45H3.56V9h3.56v11.45Z' },
  { label: 'GitHub', href: 'https://github.com/hksahni0-ux', color: '#181717',
    path: 'M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57v-2c-3.34.73-4.04-1.6-4.04-1.6-.55-1.39-1.34-1.76-1.34-1.76-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.8 1.3 3.49 1 .1-.78.42-1.31.76-1.6-2.67-.31-5.47-1.34-5.47-5.94 0-1.31.47-2.39 1.24-3.23-.13-.3-.54-1.53.11-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.65 1.65.24 2.87.12 3.18.77.84 1.23 1.92 1.23 3.23 0 4.61-2.8 5.63-5.48 5.92.43.37.82 1.1.82 2.22v3.29c0 .32.21.69.82.57A12 12 0 0 0 12 .3Z' },
  { label: 'Instagram', href: 'https://www.instagram.com/prateek_lee', color: '#e1306c',
    path: 'M12 2.2c3.2 0 3.58.01 4.85.07 1.17.05 1.8.25 2.23.41.56.22.96.48 1.38.9.42.42.68.82.9 1.38.16.42.36 1.06.41 2.23.06 1.27.07 1.65.07 4.85s-.01 3.58-.07 4.85c-.05 1.17-.25 1.8-.41 2.23-.22.56-.48.96-.9 1.38-.42.42-.82.68-1.38.9-.42.16-1.06.36-2.23.41-1.27.06-1.65.07-4.85.07s-3.58-.01-4.85-.07c-1.17-.05-1.8-.25-2.23-.41a3.7 3.7 0 0 1-1.38-.9 3.7 3.7 0 0 1-.9-1.38c-.16-.42-.36-1.06-.41-2.23C2.21 15.58 2.2 15.2 2.2 12s.01-3.58.07-4.85c.05-1.17.25-1.8.41-2.23.22-.56.48-.96.9-1.38.42-.42.82-.68 1.38-.9.42-.16 1.06-.36 2.23-.41C8.42 2.21 8.8 2.2 12 2.2Zm0 4.66a5.14 5.14 0 1 0 0 10.28 5.14 5.14 0 0 0 0-10.28Zm0 8.48a3.34 3.34 0 1 1 0-6.68 3.34 3.34 0 0 1 0 6.68Zm5.34-9.89a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Z' },
  { label: 'X (Twitter)', href: 'https://x.com/prateek_lee', color: '#000000',
    path: 'M18.9 1.15h3.68l-8.04 9.19L24 22.85h-7.41l-5.8-7.58-6.64 7.58H.47l8.6-9.83L0 1.15h7.59l5.24 6.93 6.07-6.93Zm-1.29 19.5h2.04L6.49 3.24H4.3l13.31 17.41Z' },
] as const
const CALENDLY = 'https://calendly.com/prateeksahni/catchup'
const BUILDER_SITE = 'https://prateeksahni.pages.dev'

function BuilderCard() {
  return (
    <div className="lg:justify-self-center">
      <div className="text-sm font-medium">Designed &amp; built by</div>
      <div className="mt-4 flex items-start gap-6">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <img src="/builder/prateek.jpg" alt="Prateek Sahni" width={44} height={44} loading="lazy"
              className="size-11 shrink-0 rounded-full object-cover ring-1 ring-border" />
            <div className="min-w-0 text-sm">
              <div className="font-medium">Prateek Sahni<span className="font-normal text-muted-foreground">, MEng</span></div>
              <div className="text-muted-foreground">AI Software Builder</div>
            </div>
          </div>
          <p className="mt-3 text-sm text-muted-foreground italic">“Asking why. Building what’s useful.”</p>
          <div className="mt-4 flex items-center gap-4">
            {BUILDER_LINKS.map((l) => (
              <a key={l.label} href={l.href} target={l.href.startsWith('http') ? '_blank' : undefined} rel="noopener noreferrer"
                aria-label={l.label} title={l.label} className="text-muted-foreground transition-colors hover:text-foreground">
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className="size-4"><path d={l.path} /></svg>
              </a>
            ))}
            <a href={BUILDER_SITE} target="_blank" rel="noopener noreferrer" aria-label="Website" title="prateeksahni.pages.dev"
              className="text-muted-foreground transition-colors hover:text-foreground"><Globe className="size-4" /></a>
          </div>
          <Button variant="outline" asChild className="mt-5 h-9 rounded-full px-4 text-[14px]">
            <a href={CALENDLY} target="_blank" rel="noopener noreferrer"><CalendarDays />Book a live demo</a>
          </Button>
        </div>
        <a href={BUILDER_SITE} target="_blank" rel="noopener noreferrer" aria-label="Visit prateeksahni.pages.dev"
          className="hidden shrink-0 flex-col items-center gap-2 text-[11px] text-muted-foreground transition-colors hover:text-foreground sm:flex">
          <img src="/builder/qr-site.png" alt="QR code for prateeksahni.pages.dev" width={84} height={84} loading="lazy"
            className="size-[84px] rounded-lg border bg-white p-1.5 [image-rendering:pixelated]" />
          Scan to visit
        </a>
      </div>
    </div>
  )
}

function FooterAccountLink() {
  const me = useContext(MeCtx)
  return <Link to={me ? '/app' : '/login'} className="block text-muted-foreground hover:text-foreground">{me ? 'Your dashboard' : 'Sign in'}</Link>
}

function Footer({ contact }: { contact?: string }) {
  return (
    <footer className="border-t">
      <div className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-12 sm:px-6 lg:grid lg:grid-cols-[minmax(0,15rem)_1fr_auto] lg:items-start lg:gap-12">
        <div className="max-w-xs">
          <Link to="/" onClick={toTop} aria-label="JobBot — back to the top"><Brand /></Link>
          <p className="mt-4 text-sm text-muted-foreground">Finds jobs that fit your CV, tailors your documents and applies for you — honestly.</p>
        </div>
        <BuilderCard />
        <div className="grid grid-cols-2 gap-10 text-sm sm:gap-16">
          <div className="space-y-3">
            <div className="font-medium">Product</div>
            <a href="#how" className="block text-muted-foreground hover:text-foreground">How it works</a>
            <a href="#pricing" className="block text-muted-foreground hover:text-foreground">Pricing</a>
            <a href="#faq" className="block text-muted-foreground hover:text-foreground">FAQ</a>
            <FooterAccountLink />
          </div>
          <div className="space-y-3">
            <div className="font-medium">Company</div>
            <a href="/terms" className="block text-muted-foreground hover:text-foreground">Terms</a>
            <a href="/privacy" className="block text-muted-foreground hover:text-foreground">Privacy</a>
            {contact && <a href={`mailto:${contact}`} className="flex items-center gap-1 text-muted-foreground hover:text-foreground">Contact <ArrowUpRight className="size-3" /></a>}
          </div>
        </div>
      </div>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 border-t px-4 py-6 text-xs text-muted-foreground sm:px-6">
        <span>© {YEAR} JobBot. Your CV. More opportunities.</span>
      </div>
    </footer>
  )
}

// ------------------------------------------------------------------ page

// After a refresh, land where the visitor was. The browser can't do it: this page
// loads after the first paint, and prices arrive later still, so the page is too
// short when the browser tries. Keep the position per tab and scroll back once the
// page is tall enough, unless the visitor scrolls first.
const SCROLL_KEY = 'landing-scroll'
function useKeepScrollOnReload() {
  useEffect(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    let saved = NaN
    try { saved = Number(sessionStorage.getItem(SCROLL_KEY)) } catch { /* storage blocked */ }
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual'
    let raf = 0
    let stop = false
    const cancel = () => { stop = true }
    if (nav?.type === 'reload' && saved > 0) {
      const until = performance.now() + 4000
      const step = () => {
        if (stop) return
        const max = document.documentElement.scrollHeight - window.innerHeight
        window.scrollTo(0, Math.min(saved, max))
        if (max < saved && performance.now() < until) raf = requestAnimationFrame(step)
      }
      window.addEventListener('wheel', cancel, { once: true, passive: true })
      window.addEventListener('touchstart', cancel, { once: true, passive: true })
      window.addEventListener('keydown', cancel, { once: true })
      step()
    }
    let t = 0
    const save = () => { try { sessionStorage.setItem(SCROLL_KEY, String(Math.round(window.scrollY))) } catch { /* storage blocked */ } }
    const onScroll = () => { clearTimeout(t); t = window.setTimeout(save, 150) }
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('pagehide', save)
    return () => {
      cancelAnimationFrame(raf); clearTimeout(t); save()
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('pagehide', save)
      window.removeEventListener('wheel', cancel)
      window.removeEventListener('touchstart', cancel)
      window.removeEventListener('keydown', cancel)
      if ('scrollRestoration' in history) history.scrollRestoration = 'auto'
    }
  }, [])
}

export default function Landing() {
  const me = useQuery({ queryKey: ['me'], queryFn: () => getJSON<Me>('/api/me'), retry: false })
  const pub = useQuery({ queryKey: ['public'], queryFn: () => getJSON<Public>('/api/public'), staleTime: 5 * 60_000 })
  const [ask, setAsk] = useState(false)
  useEffect(() => { document.title = 'JobBot — Job applications, done for you' }, [])
  useKeepScrollOnReload()
  return (
    <MeCtx.Provider value={me.data ?? null}>
    <div className="min-h-svh overflow-x-clip bg-background text-foreground antialiased">
      <Header />
      <main>
        <Hero />
        <Facts />
        <HowItWorks />
        <AsksSection />
        <Features />
        <Pricing data={pub.data} loading={pub.isLoading} />
        <Faq contact={pub.data?.contact} />
        <FinalCta />
      </main>
      <Footer contact={pub.data?.contact} />
      <Assistant mode="public" open={ask} onOpenChange={setAsk} />
    </div>
    </MeCtx.Provider>
  )
}
