import { useEffect, useMemo, useState } from 'react'
import { Link, useOutletContext, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { animate } from 'motion/react'
import { Area, AreaChart, CartesianGrid, XAxis } from 'recharts'
import {
  ArrowUpRight, CalendarDays, ListFilter, Loader2, CheckCircle2, Download, ExternalLink, FileText, Hand, Inbox, MailOpen, MessageSquareText, Search,
  Send, Sparkles, TriangleAlert, TrendingUp, Plus, Check, Clock, ListChecks, Briefcase, CircleDot, X, Lock, LayoutDashboard,
} from 'lucide-react'
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Checkbox } from '@/components/ui/checkbox'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import { Page, PageHeader, PageSkeleton, Rise, Stagger, LoadFailed } from '@/components/page'
import { Robot } from '@/components/brand'
import { ago, fmtDate, getJSON, post } from '@/lib/api'
import type { Me } from '@/lib/types'
import { cn } from '@/lib/utils'

type Row = {
  id: string; at: string; cat: string; label: string; tag: string; company: string; title: string; location: string; url: string; applyUrl: string
  hasCv: boolean; hasLetter: boolean; info: string; fit: number | null; sentAt: string | null; match: { before: number; after: number; missing: string[] } | null; response: string | null; responseAt: string | null; responseSubject: string; followUp: number
}
type Dash = {
  first: string; status: string; botNote: string; ready: boolean
  now: { company: string; title: string; startedAt: string } | null; nextRun: string
  plan: { text: string; active: boolean; perDay: number; perMonth: number }
  stats: { today: number; month: number; total: number; queued: number; waiting: number; starter_done: number; replies: number }
  activity: { day: string; sent: number; other: number }[]
  steps: { done: boolean; label: string; href: string; hint: string }[]
  gaps: { locked: boolean; jobs: number; top: { skill: string; n: number }[] }
  facets: { total: number; status: Facet[]; workMode: Facet[]; role: Facet[]; country: Facet[] }
  filter: { st: string[]; wm: string[]; c: string[]; rt: string[]; q: string; from: string; to: string; v: '' | View; o: Order; page: number }; more: boolean; rows: Row[]; selfCap?: number | null; selfUsed?: number; selfPeriod?: 'trial' | 'month'
}

// Status colours: one quiet tint per kind of outcome.
const TONE: Record<string, string> = {
  submitted: 'bg-success/12 text-success border-success/25',
  by_you: 'bg-success/12 text-success border-success/25',
  interview: 'bg-primary/12 text-primary border-primary/25',
  declined: 'bg-destructive/10 text-destructive border-destructive/25',
  yourself: 'bg-warning/15 text-[oklch(0.55_0.13_65)] dark:text-warning border-warning/30',
  answers: 'bg-warning/15 text-[oklch(0.55_0.13_65)] dark:text-warning border-warning/30',
  answered: 'bg-primary/12 text-primary border-primary/25',
  retrying: 'bg-muted text-muted-foreground border-border',
  other: 'bg-muted text-muted-foreground border-border',
}

function CountUp({ value }: { value: number }) {
  const [n, setN] = useState(0)
  useEffect(() => {
    const c = animate(0, value, { duration: 0.8, ease: 'easeOut', onUpdate: (v) => setN(Math.round(v)) })
    return () => c.stop()
  }, [value])
  return <>{n.toLocaleString()}</>
}

function hue(name: string) {
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360
  return h
}
export function CompanyAvatar({ name, className }: { name: string; className?: string }) {
  const h = hue(name || '?')
  return (
    <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg text-sm font-bold', className)}
      style={{ background: `oklch(0.94 0.05 ${h})`, color: `oklch(0.42 0.13 ${h})` }}>
      {(name || '?').trim()[0]?.toUpperCase()}
    </span>
  )
}

const chartConfig = {
  sent: { label: 'Submitted', color: 'var(--chart-1)' },
  other: { label: 'Other attempts', color: 'var(--chart-3)' },
} satisfies ChartConfig

function ActivityChart({ activity }: { activity: Dash['activity'] }) {
  const [range, setRange] = useState('14')
  const data = useMemo(() => {
    const by = Object.fromEntries(activity.map((a) => [a.day, a]))
    const n = Number(range)
    return [...Array(n)].map((_, i) => {
      const d = new Date(Date.now() - (n - 1 - i) * 86400000).toISOString().slice(0, 10)
      return { day: d, sent: by[d]?.sent || 0, other: by[d]?.other || 0 }
    })
  }, [activity, range])
  const total = data.reduce((t, d) => t + d.sent, 0)
  return (
    <Card className="@container/card">
      <CardHeader className="max-sm:has-data-[slot=card-action]:grid-cols-1">
        <CardTitle>Activity</CardTitle>
        <CardDescription>{total} application{total === 1 ? '' : 's'} submitted in the last {range} days</CardDescription>
        <CardAction className="max-sm:col-start-1 max-sm:row-start-3 max-sm:mt-2 max-sm:justify-self-start">
          <ToggleGroup type="single" value={range} onValueChange={(v) => v && setRange(v)} variant="outline" size="sm">
            <ToggleGroupItem value="7">7 days</ToggleGroupItem>
            <ToggleGroupItem value="14">14 days</ToggleGroupItem>
            <ToggleGroupItem value="30">30 days</ToggleGroupItem>
          </ToggleGroup>
        </CardAction>
      </CardHeader>
      <CardContent className="px-2 pt-2 sm:px-6">
        <ChartContainer config={chartConfig} className="aspect-auto h-[240px] w-full">
          <AreaChart data={data} margin={{ left: 4, right: 4 }}>
            <defs>
              <linearGradient id="fillSent" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="var(--color-sent)" stopOpacity={0.45} />
                <stop offset="95%" stopColor="var(--color-sent)" stopOpacity={0.02} />
              </linearGradient>
              <linearGradient id="fillOther" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="var(--color-other)" stopOpacity={0.3} />
                <stop offset="95%" stopColor="var(--color-other)" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} strokeDasharray="3 4" />
            <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24}
              tickFormatter={(v) => new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} />
            <ChartTooltip cursor={false} content={<ChartTooltipContent indicator="dot"
              labelFormatter={(v) => new Date(v).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} />} />
            <Area dataKey="other" type="monotone" fill="url(#fillOther)" stroke="var(--color-other)" strokeWidth={2} stackId="a" />
            <Area dataKey="sent" type="monotone" fill="url(#fillSent)" stroke="var(--color-sent)" strokeWidth={2.5} stackId="a" />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  )
}

function Kpi({ label, value, of, icon: Icon, badge, foot, sub, onOpen }: {
  label: string; value: number; of?: number; icon: React.ElementType; badge?: React.ReactNode; foot: React.ReactNode; sub?: React.ReactNode
  onOpen?: () => void
}) {
  // the whole card opens the list of jobs behind the number (links inside it still work on their own)
  const open = onOpen && value > 0 ? onOpen : undefined
  return (
    <Card className={cn('@container/card relative overflow-hidden', open && 'cursor-pointer transition-colors hover:border-primary/40')}
      role={open ? 'button' : undefined} tabIndex={open ? 0 : undefined} aria-label={open ? `Show the jobs: ${label}` : undefined}
      onClick={open && ((e) => { if (!(e.target as HTMLElement).closest('a')) open() })}
      onKeyDown={open && ((e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open() } })}>
      <CardHeader>
        <CardDescription className="flex items-center gap-2.5">
          <span className="jb-kpi-icon grid size-8 shrink-0 place-items-center rounded-lg"><Icon className="size-4" /></span>{label}
        </CardDescription>
        <CardTitle className="font-heading text-3xl font-bold tabular-nums tracking-tight">
          <CountUp value={value} />{of !== undefined && <span className="text-base font-medium text-muted-foreground"> / {of}</span>}
        </CardTitle>
        {badge && <CardAction>{badge}</CardAction>}
      </CardHeader>
      <CardFooter className="flex-1 flex-col items-start justify-start gap-1.5 text-sm">
        {of !== undefined && <Progress value={Math.min(100, (100 * value) / Math.max(1, of))} className="jb-meter mb-1 h-1.5" />}
        <div className="font-medium">{foot}</div>
        {sub && <div className="text-muted-foreground">{sub}</div>}
        {open && <div className="text-xs text-muted-foreground">Click to see them below</div>}
      </CardFooter>
    </Card>
  )
}

type View = 'today' | 'month' | 'queue' | 'replies'
const VIEW_LABEL: Record<View, string> = { today: 'Sent today', month: 'Sent this month', queue: 'In your queue', replies: 'Employer replies' }
type Order = 'recent' | 'oldest' | 'company' | 'status'

type Facet = { id: string; label: string; n: number }

// Ticked choices with how many jobs each would show (given the other filters).
function CheckList({ items, value, onChange }: { items: Facet[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="space-y-0.5">
      {items.filter((i) => i.n || value.includes(i.id)).map((i) => (
        <label key={i.id} className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
          <Checkbox checked={value.includes(i.id)} onCheckedChange={(c) => onChange(c ? [...value, i.id] : value.filter((x) => x !== i.id))} />
          <span className="flex-1">{i.label}</span><span className="text-xs text-muted-foreground tabular-nums">{i.n}</span>
        </label>
      ))}
    </div>
  )
}

function Choice({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick}
      className={cn('rounded-md border px-2.5 py-1 text-xs font-medium transition-colors', active ? 'border-primary/40 bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}>
      {children}
    </button>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="space-y-2"><div className="text-xs font-medium text-muted-foreground">{title}</div>{children}</div>
}

// A filter button: in the column header on wide screens, in the toolbar on phones.
function FilterMenu({ label, active, children, header, className }: { label: string; active: number; children: React.ReactNode; header?: boolean; className?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        {header ? (
          <button type="button" className={cn('-mx-1 inline-flex items-center gap-1 rounded px-1 py-0.5 hover:text-foreground', active > 0 && 'text-primary', className)}>
            {label}{active > 0 && <span className="rounded-full bg-primary/12 px-1.5 text-[10px] tabular-nums">{active}</span>}<ListFilter className="size-3.5 opacity-60" />
          </button>
        ) : (
          <Button variant="outline" size="sm" className={cn(active > 0 && 'border-primary/40 text-primary', className)}>
            <ListFilter />{label}{active > 0 && <span className="rounded-full bg-primary/12 px-1.5 text-[10px] tabular-nums">{active}</span>}
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[70vh] w-72 space-y-4 overflow-y-auto">{children}</PopoverContent>
    </Popover>
  )
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
function datePresets(): [string, string, string][] {
  const today = new Date()
  const back = (n: number) => { const d = new Date(today); d.setDate(d.getDate() - n); return iso(d) }
  return [['Today', iso(today), iso(today)], ['Last 7 days', back(6), iso(today)], ['Last 30 days', back(29), iso(today)],
          ['This month', iso(new Date(today.getFullYear(), today.getMonth(), 1)), iso(today)]]
}
const dayLabel = (d: string) => new Date(`${d}T00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
function rangeLabel(from: string, to: string) {
  const hit = datePresets().find(([, f, t]) => f === from && t === to)
  if (hit) return hit[0]
  if (from && to) return from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`
  return from ? `From ${dayLabel(from)}` : `Until ${dayLabel(to)}`
}

// Share of the job's weighted keywords found in the CV, before and after tailoring (jobbot/materials.py).
function MatchLine({ m }: { m: NonNullable<Row['match']> }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
      <TrendingUp className="size-3" />Keyword match {m.after > m.before ? <>{m.before}% → <span className="font-medium text-success">{m.after}%</span></> : `${m.after}%`}
    </span>
  )
}

function MatchCard({ m }: { m: NonNullable<Row['match']> }) {
  const [added, setAdded] = useState<string[]>([])
  const add = async (k: string) => { if ((await post('/api/skills/add', { skill: k })).ok) setAdded((a) => [...a, k]) }
  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">Keyword match with the job</span>
        <span className="text-sm tabular-nums">
          {m.after > m.before ? <><span className="text-muted-foreground">{m.before}% → </span><span className="font-semibold text-success">{m.after}%</span></> : <span className="font-semibold">{m.after}%</span>}
        </span>
      </div>
      <Progress value={m.after} />
      <p className="text-xs text-muted-foreground">
        {m.after > m.before ? 'Your CV was rewritten in this job’s own words, using only skills and projects you really have.'
          : 'Your CV already used this job’s wording wherever you have the skill. Nothing you don’t have was added.'}
      </p>
      {m.missing.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">Asked for but not on your CV, so left out. Have one of them? Add it and your next CVs can list it.</p>
          <div className="flex flex-wrap gap-1">{m.missing.map((k) => added.includes(k)
            ? <Badge key={k} variant="outline" className="gap-1 border-success/25 bg-success/12 font-normal text-success"><Check className="size-3" />{k}</Badge>
            : <button key={k} type="button" onClick={() => add(k)} title={`I have ${k}: add it to my skills`}
                className="inline-flex items-center gap-1 rounded-md border border-transparent bg-secondary px-2 py-0.5 text-xs text-secondary-foreground transition-colors hover:border-primary/40 hover:bg-primary/10">
                <Plus className="size-3" />{k}</button>)}</div>
        </div>
      )}
    </div>
  )
}

// Pro and Max: the skills the user's recent jobs asked for most that their CV doesn't show.
function SkillGaps({ gaps }: { gaps: Dash['gaps'] }) {
  const [added, setAdded] = useState<string[]>([])
  const add = async (k: string) => { if ((await post('/api/skills/add', { skill: k })).ok) setAdded((a) => [...a, k]) }
  if (!gaps.locked && !gaps.top.length) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><TrendingUp className="size-4 text-primary" />Skills employers keep asking for</CardTitle>
        <CardDescription>{gaps.locked ? 'See which skills your matched jobs ask for most that your CV doesn’t show yet.'
          : `Asked for in your last ${gaps.jobs} matched jobs but not on your CV. Have one? Add it and your next CVs can list it; if not, it may be worth learning.`}</CardDescription>
        {gaps.locked && <CardAction><Button variant="outline" size="sm" asChild><Link to="/app/billing"><Lock /> Pro and Max</Link></Button></CardAction>}
      </CardHeader>
      {!gaps.locked && (
        <CardContent className="space-y-3">
          {gaps.top.map((g) => (
            <div key={g.skill} className="flex items-center gap-3">
              <div className="w-36 shrink-0 truncate text-sm font-medium sm:w-48">{g.skill}</div>
              <Progress value={(100 * g.n) / Math.max(1, gaps.jobs)} className="flex-1" />
              <div className="w-20 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{g.n} of {gaps.jobs} jobs</div>
              {added.includes(g.skill)
                ? <Badge variant="outline" className="w-24 justify-center gap-1 border-success/25 bg-success/12 text-success"><Check className="size-3" />Added</Badge>
                : <Button variant="ghost" size="sm" className="w-24" onClick={() => add(g.skill)}><Plus /> I have it</Button>}
            </div>
          ))}
        </CardContent>
      )}
    </Card>
  )
}

// Whether a run is applying for you right now, or when the next one starts.
function RunStatus({ now, nextRun, paused, ready }: { now: Dash['now']; nextRun: string; paused: boolean; ready: boolean }) {
  const at = new Date(nextRun).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (now) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-sm" role="status" aria-live="polite">
        <Loader2 className="size-4 shrink-0 animate-spin text-primary" />
        <span className="min-w-0"><span className="font-medium">Applying now:</span> {now.title} at {now.company}
          <span className="text-muted-foreground"> · started {ago(now.startedAt)}. This page updates by itself.</span></span>
      </div>
    )
  }
  return (
    <div className="flex items-center gap-3 rounded-xl border px-4 py-3 text-sm text-muted-foreground" role="status">
      <Clock className="size-4 shrink-0" />
      {paused ? <span>Applying is paused. Press <span className="font-medium text-foreground">Resume applying</span> at the top to start again.</span>
        : !ready ? <span>JobBot starts once your setup is finished (see below).</span>
        : <span>Not running right now. Next run at <span className="font-medium text-foreground">{at}</span> — one application per run, within your plan's daily limit.</span>}
    </div>
  )
}

// One line on where a job stands, for every status (the panel's second section).
function statusLine(row: Row, perDay: number): string {
  const sent = row.sentAt ? fmtDate(row.sentAt) : ''
  switch (row.cat) {
    case 'submitted': return `JobBot submitted this application${sent ? ` on ${sent}` : ''}. Employer replies are picked up from your Gmail.`
    case 'interview': return `The employer replied about ${row.response === 'offer' ? 'an offer' : 'an interview'}${row.responseAt ? ` on ${fmtDate(row.responseAt)}` : ''}.`
    case 'declined': return `The employer replied that they aren't moving forward${row.responseAt ? ` (${fmtDate(row.responseAt)})` : ''}.`
    case 'by_you': return `You applied to this one yourself${sent ? ` on ${sent}` : ''}.`
    case 'yourself': return `JobBot couldn't send this one: ${row.info.replace(/^./, (c) => c.toLowerCase())}. Everything is ready for you to apply in a few minutes.`
    case 'answers': return 'The application form asks something only you can answer. Answer it once and JobBot applies on its next run.'
    case 'answered': return "You've answered its questions. JobBot sends it on one of its next runs."
    case 'queued': return `Screened against your CV${row.fit != null ? ` (fit ${row.fit}/100)` : ''} and waiting its turn. JobBot sends one application per run, up to ${perDay} a day, best fit first.`
    case 'retrying': return `${row.info || "The last attempt didn't go through"}. JobBot tries again automatically on a later run.`
    default: return row.info || "This application didn't go through."
  }
}

function JobSheet({ row, onClose, perDay }: { row: Row | null; onClose: () => void; perDay: number }) {
  const qc = useQueryClient()
  const act = async (what: 'applied' | 'dismiss') => {
    if (!row) return
    const r = await post('/api/self', { job: row.id, do: what })
    if (r.ok) { qc.invalidateQueries({ queryKey: ['dashboard'] }); onClose() }
  }
  const sent = row && ['submitted', 'by_you', 'interview', 'declined'].includes(row.cat)
  const docs = (
    row && <div className="grid grid-cols-2 gap-2">
      <Button variant="outline" asChild><a href={`/api/self/file?job=${encodeURIComponent(row.id)}&kind=cv`}><Download /> CV</a></Button>
      {row.hasLetter && <Button variant="outline" asChild><a href={`/api/self/file?job=${encodeURIComponent(row.id)}&kind=letter`}><FileText /> Cover letter</a></Button>}
    </div>
  )
  const H = ({ children }: { children: React.ReactNode }) => <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{children}</h3>
  return (
    <Sheet open={!!row} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
        {row && (<>
          <SheetHeader className="border-b pb-5">
            <div className="flex items-center gap-3">
              <CompanyAvatar name={row.company} className="size-11 text-base" />
              <div className="min-w-0">
                <SheetTitle className="text-lg leading-snug">{row.title}</SheetTitle>
                <SheetDescription>{row.company}{row.location ? ` · ${row.location}` : ''}</SheetDescription>
              </div>
            </div>
          </SheetHeader>
          <div className="divide-y">
            {/* 1. status */}
            <section className="space-y-3 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className={cn('gap-1.5 px-2.5 py-1', TONE[row.cat])}><CircleDot className="size-3" />{row.label}{row.tag ? ` · ${row.tag}` : ''}</Badge>
                <span className="text-sm text-muted-foreground">Updated {fmtDate(row.at)}</span>
              </div>
              <p className="text-sm">{statusLine(row, perDay)}</p>
              {row.response && row.responseSubject && (
                <p className="flex gap-2 rounded-lg border bg-primary/5 p-3 text-sm"><MailOpen className="mt-0.5 size-4 shrink-0 text-primary" />“{row.responseSubject}”</p>
              )}
              {row.followUp > 0 && (
                <p className="flex gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm"><Clock className="mt-0.5 size-4 shrink-0" />
                  No reply after {row.followUp} days — a short, polite follow-up to the recruiter can help.</p>
              )}
            </section>

            {/* 2. what you can do (only when there's something) */}
            {row.cat === 'answers' && (
              <section className="space-y-3 p-4">
                <H>What you can do</H>
                <Button asChild className="w-full"><Link to="/app/answers"><MessageSquareText /> Answer its questions</Link></Button>
              </section>
            )}
            {row.cat === 'yourself' && (
              <section className="space-y-3 p-4">
                <H>What you can do</H>
                <ol className="space-y-3">
                  <li className="space-y-2"><p className="text-sm font-medium">1. Download your tailored documents <span className="font-normal text-muted-foreground">(kept for 30 days)</span></p>{docs}</li>
                  {row.applyUrl && (
                    <li className="space-y-2"><p className="text-sm font-medium">2. Apply on {row.company}'s site</p>
                      <Button className="w-full" asChild><a href={row.applyUrl} target="_blank" rel="noopener"><ExternalLink /> Open the application form</a></Button></li>
                  )}
                  <li className="space-y-2"><p className="text-sm font-medium">{row.applyUrl ? '3' : '2'}. Tell JobBot once it's sent</p>
                    <div className="grid grid-cols-2 gap-2">
                      <Button variant="outline" onClick={() => act('applied')}><CheckCircle2 /> I applied</Button>
                      <Button variant="ghost" onClick={() => act('dismiss')}><X /> Not interested</Button>
                    </div></li>
                </ol>
              </section>
            )}

            {/* 3. keyword match */}
            {row.match && <section className="space-y-3 p-4"><H>Keyword match</H><MatchCard m={row.match} /></section>}

            {/* 4. documents (the apply-yourself steps already hold them) */}
            {row.cat !== 'yourself' && (
              <section className="space-y-3 p-4">
                <H>CV and cover letter</H>
                {row.hasCv ? (<>
                  <p className="text-sm text-muted-foreground">{sent ? 'The versions sent with this application.' : 'Tailored for this job.'}</p>
                  {docs}
                </>) : (
                  <p className="text-sm text-muted-foreground">{sent
                    ? 'Kept for applications sent from 10 October 2026 on; this one was sent before then.'
                    : 'JobBot tailors them to this job when it applies.'}</p>
                )}
              </section>
            )}

            {/* 5. the posting */}
            <section className="p-4">
              {row.url
                ? <Button variant="outline" className="w-full" asChild><a href={row.url} target="_blank" rel="noopener"><ExternalLink /> Open the job posting</a></Button>
                : <p className="text-sm text-muted-foreground">The posting's link isn't available any more.</p>}
            </section>
          </div>
        </>)}
      </SheetContent>
    </Sheet>
  )
}

export default function Dashboard() {
  const me = useOutletContext<Me>()
  const [params, setParams] = useSearchParams()
  const qs = params.toString()
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['dashboard', qs], queryFn: () => getJSON<Dash>(`/api/dashboard?${qs}`), placeholderData: keepPreviousData,
    // while a run is applying, keep checking so the result shows up without a refresh
    refetchInterval: (q) => (q.state.data?.now ? 20_000 : false) })
  const [open, setOpen] = useState<Row | null>(null)
  const [q, setQ] = useState(params.get('q') || '')
  const setMany = (u: Record<string, string | string[]>) => {
    const p = new URLSearchParams(params)
    for (const [k, v] of Object.entries(u)) {
      const val = Array.isArray(v) ? v.join(',') : v
      if (val) p.set(k, val); else p.delete(k)
      if (k === 'from' || k === 'to') p.set('tz', String(-new Date().getTimezoneOffset()))
    }
    if (!('p' in u)) p.delete('p')
    p.delete('f')  // the old single-status filter
    setParams(p, { replace: true })
  }
  const set = (k: string, v: string | string[]) => setMany({ [k]: v })
  // A number card shows its jobs in the list below, with any other filter cleared.
  const showView = (v: View) => {
    setQ('')
    setParams({ v }, { replace: true })
    document.getElementById('applications')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  if (!data && error) return <Page><LoadFailed retry={() => refetch()} /></Page>
  if (isLoading || !data) return <Page><PageSkeleton /></Page>
  const { stats, plan } = data
  const hour = new Date().getHours()
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const done = data.steps.filter((s) => s.done).length
  const fl = data.filter
  const csv = `/api/applications.csv?${new URLSearchParams(Object.entries({ st: fl.st.join(','), wm: fl.wm.join(','), c: fl.c.join(','), rt: fl.rt.join(','), q: fl.q,
    from: fl.from, to: fl.to, tz: String(-new Date().getTimezoneOffset()), v: fl.v, o: fl.o === 'recent' ? '' : fl.o }).filter(([, v]) => v)).toString()}`
  const n = (id: string) => data.facets.status.find((t) => t.id === id)?.n || 0
  const filtered = !!(fl.st.length || fl.rt.length || fl.wm.length || fl.c.length || fl.q || fl.from || fl.to || fl.v)
  const nameOf = (list: Facet[], id: string) => list.find((x) => x.id === id)?.label || id
  // what each filter menu holds (the same content in the header and the phone toolbar)
  const jobMenu = (
    <>
      <Section title="Sort">
        <div className="flex flex-wrap gap-1.5">
          <Choice active={fl.o !== 'company'} onClick={() => set('o', '')}>Latest update</Choice>
          <Choice active={fl.o === 'company'} onClick={() => set('o', 'company')}>Company A–Z</Choice>
        </div>
      </Section>
      <Section title="Role type"><CheckList items={data.facets.role} value={fl.rt} onChange={(v) => set('rt', v)} /></Section>
      <Section title="Work mode"><CheckList items={data.facets.workMode} value={fl.wm} onChange={(v) => set('wm', v)} /></Section>
      <Section title="Country"><CheckList items={data.facets.country} value={fl.c} onChange={(v) => set('c', v)} /></Section>
    </>
  )
  const statusMenu = (
    <>
      <Section title="Show">
        <CheckList items={data.facets.status} value={fl.st} onChange={(v) => set('st', v)} />
      </Section>
      <Section title="Sort">
        <div className="flex flex-wrap gap-1.5">
          <Choice active={fl.o !== 'status'} onClick={() => set('o', '')}>Latest update</Choice>
          <Choice active={fl.o === 'status'} onClick={() => set('o', 'status')}>Group by status</Choice>
        </div>
      </Section>
    </>
  )
  const dateMenu = (
    <>
      <Section title="Updated">
        <div className="flex flex-wrap gap-1.5">
          <Choice active={!fl.from && !fl.to} onClick={() => setMany({ from: '', to: '' })}>Any time</Choice>
          {datePresets().map(([label, f, t]) => <Choice key={label} active={fl.from === f && fl.to === t} onClick={() => setMany({ from: f, to: t })}>{label}</Choice>)}
        </div>
        <div className="grid grid-cols-2 gap-2 pt-1">
          <label className="space-y-1 text-xs text-muted-foreground">From<Input type="date" value={fl.from} max={fl.to || undefined} onChange={(e) => set('from', e.target.value)} className="h-8" /></label>
          <label className="space-y-1 text-xs text-muted-foreground">To<Input type="date" value={fl.to} min={fl.from || undefined} onChange={(e) => set('to', e.target.value)} className="h-8" /></label>
        </div>
      </Section>
      <Section title="Sort">
        <div className="flex flex-wrap gap-1.5">
          <Choice active={fl.o !== 'oldest'} onClick={() => set('o', '')}>Newest first</Choice>
          <Choice active={fl.o === 'oldest'} onClick={() => set('o', 'oldest')}>Oldest first</Choice>
        </div>
      </Section>
    </>
  )
  const chips: [string, () => void][] = [
    ...(fl.v ? [[VIEW_LABEL[fl.v], () => set('v', '')] as [string, () => void]] : []),
    ...fl.st.map((id) => [nameOf(data.facets.status, id), () => set('st', fl.st.filter((x) => x !== id))] as [string, () => void]),
    ...fl.rt.map((id) => [nameOf(data.facets.role, id), () => set('rt', fl.rt.filter((x) => x !== id))] as [string, () => void]),
    ...fl.wm.map((id) => [nameOf(data.facets.workMode, id), () => set('wm', fl.wm.filter((x) => x !== id))] as [string, () => void]),
    ...fl.c.map((id) => [nameOf(data.facets.country, id), () => set('c', fl.c.filter((x) => x !== id))] as [string, () => void]),
    ...(fl.from || fl.to ? [[rangeLabel(fl.from, fl.to), () => setMany({ from: '', to: '' })] as [string, () => void]] : []),
    ...(fl.q ? [[`“${fl.q}”`, () => { setQ(''); set('q', '') }] as [string, () => void]] : []),
  ]
  return (
    <Page>
      <PageHeader icon={LayoutDashboard} eyebrow={new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}
        title={<>{hello}{data.first && <>, <span className="jb-name">{data.first}</span></>}</>}
        description={me.user.status === 'paused' ? 'Applying is paused — resume whenever you are ready.' : `${plan.text}. JobBot is applying through the working day.`}
        actions={<>
          {stats.waiting > 0 && <Button asChild><Link to="/app/answers"><MessageSquareText /> Answer {stats.waiting} question{stats.waiting === 1 ? '' : 's'}</Link></Button>}
          {me.features?.export === false
            ? <Button variant="outline" asChild title="Spreadsheet export is part of Pro and Max"><Link to="/app/billing"><Lock /> Export <Badge variant="secondary" className="ml-0.5">Pro</Badge></Link></Button>
            : <Button variant="outline" asChild><a href={csv}><Download /> Export</a></Button>}
        </>} />

      <Stagger className="space-y-6">
        <Rise><RunStatus now={data.now} nextRun={data.nextRun} paused={me.user.status === 'paused'} ready={data.ready} /></Rise>
        {(!plan.active || data.botNote) && (
          <Rise><Alert variant="destructive" className="border-destructive/30 bg-destructive/5">
            <TriangleAlert />
            <AlertTitle>{!plan.active ? plan.text : 'JobBot needs something from you'}</AlertTitle>
            <AlertDescription>{!plan.active ? <Link className="underline" to="/app/billing">Choose a plan to keep applying</Link> : data.botNote}</AlertDescription>
          </Alert></Rise>
        )}
        {data.selfCap != null && (data.selfUsed ?? 0) >= data.selfCap && (
          <Rise><Alert className="border-warning/40 bg-warning/10"><Hand />
            <AlertTitle>You've used all {data.selfCap} "Apply yourself" jobs {data.selfPeriod === 'trial' ? 'in your trial' : 'for this month'}</AlertTitle>
            <AlertDescription><span>New jobs that need a person aren't prepared until {data.selfPeriod === 'trial' ? 'you choose a plan' : 'next month'}. The ones already on your list stay there. <Link className="underline" to="/app/billing">Upgrade for more</Link></span></AlertDescription>
          </Alert></Rise>
        )}
        {n('interview') > 0 && (
          <Rise><Alert className="border-primary/30 bg-primary/5"><Sparkles className="text-primary" />
            <AlertTitle>{n('interview')} employer{n('interview') === 1 ? '' : 's'} replied about an interview or offer</AlertTitle>
            <AlertDescription><button className="underline" onClick={() => setMany({ st: ['interview'], v: '' })}>See them</button></AlertDescription></Alert></Rise>
        )}

        <Rise className="grid grid-cols-1 gap-4 @xl/main:grid-cols-2 sm:grid-cols-2 xl:grid-cols-4">
          <Kpi label="Sent today" icon={Send} value={stats.today} of={plan.perDay} onOpen={() => showView('today')}
            foot={stats.today >= plan.perDay ? "Today's limit reached" : `${plan.perDay - stats.today} more today`} />
          <Kpi label="This month" icon={CalendarDays} value={stats.month} of={plan.perMonth} onOpen={() => showView('month')}
            foot={`${stats.total} submitted in total`} />
          <Kpi label="In your queue" icon={Briefcase} value={stats.queued} onOpen={() => showView('queue')}
            badge={<Badge variant="outline" className="gap-1"><ListChecks className="size-3" />matched</Badge>}
            foot="Matching jobs lined up" sub="Screened against your CV" />
          <Kpi label="Employer replies" icon={Inbox} value={stats.replies} onOpen={() => showView('replies')}
            badge={n('interview') ? <Badge className="gap-1 bg-primary/12 text-primary"><Sparkles className="size-3" />{n('interview')} interview{n('interview') === 1 ? '' : 's'}</Badge> : undefined}
            foot={stats.replies ? 'Spotted in your Gmail' : 'None yet'} sub={<Link to="/app/email" className="inline-flex items-center gap-1 hover:text-foreground">Reply tracking <ArrowUpRight className="size-3" /></Link>} />
        </Rise>

        {done < data.steps.length && (
          <Rise><Card className="overflow-hidden">
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Robot size={28} /> Finish setting up JobBot</CardTitle>
              <CardDescription>{done} of {data.steps.length} done{!data.ready && ' — it starts applying once your CV, contact details and AI key are in.'}</CardDescription>
              <CardAction className="w-28"><Progress value={(100 * done) / data.steps.length} /></CardAction>
            </CardHeader>
            <CardContent className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {data.steps.map((s) => (
                <Link key={s.label} to={s.href} className={cn('group flex items-start gap-3 rounded-lg border p-3 transition-colors hover:border-primary/40 hover:bg-primary/5', s.done && 'opacity-60')}>
                  <CheckCircle2 className={cn('mt-0.5 size-5 shrink-0', s.done ? 'text-success' : 'text-muted-foreground/40')} />
                  <span><span className={cn('block text-sm font-medium', s.done && 'line-through')}>{s.label}</span>
                    {!s.done && s.hint && <span className="block text-xs text-muted-foreground">{s.hint}</span>}</span>
                </Link>
              ))}
            </CardContent>
          </Card></Rise>
        )}

        <Rise><ActivityChart activity={data.activity} /></Rise>

        <Rise><Card id="applications" className="scroll-mt-20">
          <CardHeader>
            <CardTitle>Applications</CardTitle>
            <CardDescription>Every job JobBot has worked on, and where it stands now.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <form className="relative w-full max-w-xs" onSubmit={(e) => { e.preventDefault(); set('q', q.trim()) }}>
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search company or job title" className="pl-9" />
              </form>
              <div className="flex flex-wrap gap-2 md:hidden">
                <FilterMenu label="Job" active={fl.rt.length + fl.wm.length + fl.c.length}>{jobMenu}</FilterMenu>
                <FilterMenu label="Status" active={fl.st.length}>{statusMenu}</FilterMenu>
                <FilterMenu label="Date" active={fl.from || fl.to ? 1 : 0}>{dateMenu}</FilterMenu>
              </div>
            </div>
            {chips.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-sm">
                <span className="mr-1 text-muted-foreground">Showing</span>
                {chips.map(([label, remove]) => (
                  <Badge key={label} variant="outline" className="gap-1 border-primary/25 bg-primary/10 py-1 pr-1 pl-2.5 text-primary">
                    {label}
                    <button type="button" aria-label={`Remove ${label}`} onClick={remove} className="rounded-full p-0.5 hover:bg-primary/15"><X className="size-3" /></button>
                  </Badge>
                ))}
                {chips.length > 1 && <Button variant="ghost" size="sm" onClick={() => { setQ(''); setParams({}, { replace: true }) }}>Clear all</Button>}
              </div>
            )}
            {data.rows.length ? (
              <div className="overflow-hidden rounded-lg border">
                <Table>
                  <TableHeader className="bg-muted/50">
                    <TableRow>
                      <TableHead><FilterMenu header label="Job" active={fl.rt.length + fl.wm.length + fl.c.length}>{jobMenu}</FilterMenu></TableHead>
                      <TableHead className="hidden md:table-cell"><FilterMenu header label="Status" active={fl.st.length}>{statusMenu}</FilterMenu></TableHead>
                      <TableHead className="hidden text-right sm:table-cell"><FilterMenu header label="Last update" active={fl.from || fl.to ? 1 : 0}>{dateMenu}</FilterMenu></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.map((r) => (
                      <TableRow key={r.id} className="cursor-pointer" onClick={() => setOpen(r)}>
                        <TableCell className="w-full max-w-0 py-3">
                          <div className="flex items-center gap-3">
                            <CompanyAvatar name={r.company} />
                            <div className="min-w-0">
                              <div className="truncate font-medium">{r.title}</div>
                              <div className="truncate text-xs text-muted-foreground">{r.company}{r.location ? ` · ${r.location}` : ''}</div>
                              {r.match && <div className="mt-1"><MatchLine m={r.match} /></div>}
                              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 md:hidden"><Badge variant="outline" className={TONE[r.cat]}>{r.label}</Badge><span className="text-xs text-muted-foreground sm:hidden">{ago(r.at)}</span></div>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="hidden md:table-cell">
                          <Badge variant="outline" className={cn('gap-1.5', TONE[r.cat])}>
                            {r.cat === 'yourself' ? <Hand className="size-3" /> : r.cat === 'answers' ? <MessageSquareText className="size-3" /> : r.cat === 'answered' ? <CheckCircle2 className="size-3" /> : r.cat === 'interview' ? <Sparkles className="size-3" /> : <CircleDot className="size-3" />}
                            {r.label}{r.tag ? ` · ${r.tag}` : ''}
                          </Badge>
                          {r.followUp > 0 && <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><Clock className="size-3" />No reply in {r.followUp} days</div>}
                        </TableCell>
                        <TableCell className="hidden text-right text-sm whitespace-nowrap text-muted-foreground sm:table-cell">{ago(r.at)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed py-12 text-center">
                <Robot size={72} />
                <p className="font-medium">{filtered ? 'Nothing matches these filters' : 'No applications yet'}</p>
                <p className="max-w-sm text-sm text-muted-foreground">{filtered ? 'Remove a filter above, or clear them all.' : "JobBot runs every hour, spaced through the working day of each job's country."}</p>
              </div>
            )}
            {(data.filter.page > 1 || data.more) && (
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" disabled={data.filter.page <= 1} onClick={() => set('p', String(data.filter.page - 1))}>Newer</Button>
                <Button variant="outline" size="sm" disabled={!data.more} onClick={() => set('p', String(data.filter.page + 1))}>Older</Button>
              </div>
            )}
          </CardContent>
        </Card></Rise>
        {data.gaps && <Rise><SkillGaps gaps={data.gaps} /></Rise>}
      </Stagger>
      <JobSheet row={open} onClose={() => setOpen(null)} perDay={data.plan.perDay} />
    </Page>
  )
}
