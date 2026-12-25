import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CircleDot, ExternalLink, FileText, Pause, Play, RefreshCw, Save, Search, ShieldAlert, ShieldCheck, X } from 'lucide-react'
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Page, PageHeader, PageSkeleton, Rise, Stagger } from '@/components/page'
import { Robot } from '@/components/brand'
import { ago, fmtDate, getJSON, post } from '@/lib/api'
import { cn } from '@/lib/utils'

type Payment = {
  id: string; created_at: string; plan: string; planName: string; term: string; amount: string; currency: string
  price: string | null; price_currency: string | null; reference: string; note: string | null; email: string
}
type User = {
  id: string; email: string; name: string | null; plan: string; status: string; created_at: string; trial_ends_at: string | null
  paid_until: string | null; bot_note: string | null; month_applied: number; planText: string
}
type Admin = {
  plans: { id: string; name: string }[]; bank: string; repo: string
  schedule: { paused: boolean; last: { at: string; why: string; result: string } | null }
  pending: Payment[]; users: User[]
}

const STATUSES = ['active', 'paused', 'cancelled']
const fmtTime = (d: string) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })

function useRefresh() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['admin'] })
}

function ScheduleCard({ schedule, repo }: { schedule: Admin['schedule']; repo: string }) {
  const refresh = useRefresh()
  const [busy, setBusy] = useState('')
  const act = async (what: 'run' | 'pause' | 'resume') => {
    setBusy(what)
    const r = await post('/api/admin/scheduler', { do: what })
    setBusy('')
    if (r.ok) refresh()
  }
  const { paused, last } = schedule
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">Bot schedule
          {paused
            ? <Badge variant="outline" className="border-warning/30 bg-warning/15 text-[oklch(0.55_0.13_65)] dark:text-warning">Paused</Badge>
            : <Badge variant="outline" className="gap-1.5 border-success/25 bg-success/12 text-success"><span className="size-1.5 rounded-full bg-success" />On</Badge>}
        </CardTitle>
        <CardDescription>
          {paused ? 'The bot is not started automatically.' : 'Started every hour, 03:00–22:00 UTC.'}
        </CardDescription>
        <CardAction className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => act('run')} disabled={!!busy}>{busy === 'run' ? <RefreshCw className="animate-spin" /> : <Play />} Run now</Button>
          <Button variant="outline" onClick={() => act(paused ? 'resume' : 'pause')} disabled={!!busy}>
            {paused ? <><Play /> Resume schedule</> : <><Pause /> Pause schedule</>}
          </Button>
        </CardAction>
      </CardHeader>
      <CardFooter className="flex flex-wrap items-center justify-between gap-2 border-t text-sm text-muted-foreground">
        <span className="min-w-0">
          {last ? <>Last run <span className="font-medium text-foreground">{fmtTime(last.at)} UTC</span> ({last.why}) — {last.result}</> : 'Not run yet.'}
        </span>
        {repo && (
          <Button variant="ghost" size="sm" asChild>
            <a href={`https://github.com/${repo}/actions`} target="_blank" rel="noopener"><ExternalLink /> GitHub runs</a>
          </Button>
        )}
      </CardFooter>
    </Card>
  )
}

function PaymentsCard({ pending }: { pending: Payment[] }) {
  const refresh = useRefresh()
  const [busy, setBusy] = useState('')
  const [received, setReceived] = useState<Record<string, string>>({})
  const [shortOk, setShortOk] = useState<Record<string, boolean>>({})
  const decide = async (id: string, decision: 'approve' | 'reject') => {
    if (decision === 'reject' && !confirm('Reject this payment?')) return
    setBusy(id)
    const r = await post('/api/admin/payment', { id, decision, received: received[id], short_ok: shortOk[id] ? '1' : undefined })
    setBusy('')
    if (r.ok) refresh()
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">Payments to confirm
          <Badge variant={pending.length ? 'default' : 'secondary'} className="rounded-full tabular-nums">{pending.length}</Badge>
        </CardTitle>
        <CardDescription>Check your AIB account, enter what arrived, then approve. Approving starts or extends the plan: 30 days for a month, 91 for three (one payment), added to any time left. You get an email for each new payment.</CardDescription>
      </CardHeader>
      <CardContent>
        {pending.length ? (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow><TableHead>Customer</TableHead><TableHead>Plan</TableHead><TableHead>Amount</TableHead><TableHead>Reference</TableHead><TableHead className="text-right" /></TableRow>
              </TableHeader>
              <TableBody>
                {pending.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="align-top">
                      <div className="font-medium">{p.email}</div>
                      <div className="text-xs text-muted-foreground" title={fmtTime(p.created_at)}>Sent {ago(p.created_at)}</div>
                    </TableCell>
                    <TableCell className="align-top">
                      <div>{p.planName}</div>
                      <div className="text-xs text-muted-foreground">{p.term === 'quarterly' ? '3 months' : '1 month'}</div>
                    </TableCell>
                    <TableCell className="align-top tabular-nums">
                      <div className="font-medium">{p.currency} {p.amount}</div>
                      {p.price && <div className="text-xs text-muted-foreground">plan price {p.price_currency} {p.price}</div>}
                    </TableCell>
                    <TableCell className="max-w-64 align-top whitespace-normal">
                      <div className="font-mono text-xs">{p.reference}</div>
                      {p.note && <div className="mt-0.5 text-xs text-muted-foreground">{p.note}</div>}
                      <a href={`/api/admin/proof/${p.id}`} target="_blank" rel="noopener" className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                        <FileText className="size-3" /> View proof
                      </a>
                    </TableCell>
                    <TableCell className="align-top">
                      {(() => {
                        const got = Number((received[p.id] || '').replace(/[^0-9.]/g, ''))
                        const short = got > 0 && got + 0.005 < Number(p.amount)
                        return (
                          <div className="flex min-w-56 flex-col items-end gap-1.5">
                            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">Received in AIB €
                              <input inputMode="decimal" value={received[p.id] || ''} onChange={(e) => setReceived({ ...received, [p.id]: e.target.value })}
                                placeholder={String(p.amount)} className="h-8 w-24 rounded-md border bg-background px-2 text-right text-sm tabular-nums text-foreground outline-none focus:border-primary/60" />
                            </label>
                            {short && (
                              <label className="flex items-center gap-1.5 text-xs text-destructive">
                                <input type="checkbox" checked={!!shortOk[p.id]} onChange={(e) => setShortOk({ ...shortOk, [p.id]: e.target.checked })} />
                                €{(Number(p.amount) - got).toFixed(2)} short — approve anyway
                              </label>
                            )}
                            <div className="flex gap-1.5">
                              <Button size="sm" onClick={() => decide(p.id, 'approve')} disabled={busy === p.id || !(got > 0) || (short && !shortOk[p.id])}><Check /> Approve</Button>
                              <Button size="sm" variant="ghost" onClick={() => decide(p.id, 'reject')} disabled={busy === p.id}><X /> Reject</Button>
                            </div>
                          </div>
                        )
                      })()}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <div className="flex items-center gap-3 rounded-lg border border-dashed p-5 text-sm text-muted-foreground"><Robot size={36} />Nothing waiting.</div>
        )}
      </CardContent>
    </Card>
  )
}

function BankCard({ bank }: { bank: string }) {
  const refresh = useRefresh()
  const [value, setValue] = useState(bank)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    const r = await post('/api/admin/bank', { bank: value })
    setBusy(false)
    if (r.ok) refresh()
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Bank details shown to customers</CardTitle>
        <CardDescription>Shown on the billing page when a customer pays by transfer.</CardDescription>
      </CardHeader>
      <CardContent>
        <Textarea value={value} onChange={(e) => setValue(e.target.value)} maxLength={2000} className="min-h-32 font-mono text-sm" placeholder="Account name, IBAN, BIC…" />
      </CardContent>
      <CardFooter className="justify-between gap-2">
        <span className="text-xs text-muted-foreground">{value.length} / 2000</span>
        <Button onClick={save} disabled={busy || value === bank}><Save /> Save</Button>
      </CardFooter>
    </Card>
  )
}

function UserRow({ u, plans }: { u: User; plans: Admin['plans'] }) {
  const refresh = useRefresh()
  const [plan, setPlan] = useState(u.plan)
  const [status, setStatus] = useState(u.status)
  const [days, setDays] = useState('')
  const [busy, setBusy] = useState(false)
  const dirty = plan !== u.plan || status !== u.status || Number(days) > 0
  const save = async () => {
    setBusy(true)
    const r = await post('/api/admin/user', { id: u.id, plan, days: days || undefined, status })
    setBusy(false)
    if (r.ok) { setDays(''); refresh() }
  }
  return (
    <TableRow className={cn(u.status !== 'active' && 'bg-muted/30')}>
      <TableCell className="align-top">
        <div className="font-medium">{u.email}</div>
        <div className="text-xs text-muted-foreground">
          {u.name ? `${u.name} · ` : ''}joined {fmtDate(u.created_at)}
          {u.status !== 'active' && <Badge variant="outline" className="ml-1.5 h-4 px-1.5 text-[10px]">{u.status}</Badge>}
        </div>
      </TableCell>
      <TableCell className="align-top whitespace-normal">
        <div className="text-sm">{u.planText}</div>
      </TableCell>
      <TableCell className="text-right align-top font-medium tabular-nums">{u.month_applied}</TableCell>
      <TableCell className="max-w-56 align-top text-xs whitespace-normal text-muted-foreground">
        {u.bot_note ? <span className="flex gap-1.5"><CircleDot className="mt-0.5 size-3 shrink-0 text-warning" />{u.bot_note}</span> : '—'}
      </TableCell>
      <TableCell className="align-top">
        <div className="flex items-center gap-1.5">
          <Select value={plan} onValueChange={setPlan}>
            <SelectTrigger size="sm" className="w-32"><SelectValue /></SelectTrigger>
            <SelectContent>{plans.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
          </Select>
          <Input type="number" min={0} max={3650} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} placeholder="+days" className="h-7 w-20" aria-label="Add days" />
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger size="sm" className="w-28"><SelectValue /></SelectTrigger>
            <SelectContent>{STATUSES.map((s) => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" variant={dirty ? 'default' : 'outline'} onClick={save} disabled={busy || !dirty}>Save</Button>
        </div>
      </TableCell>
    </TableRow>
  )
}

function UsersCard({ users, plans }: { users: User[]; plans: Admin['plans'] }) {
  const [q, setQ] = useState('')
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return s ? users.filter((u) => `${u.email} ${u.name || ''} ${u.planText} ${u.status}`.toLowerCase().includes(s)) : users
  }, [users, q])
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">Users <Badge variant="secondary" className="rounded-full tabular-nums">{users.length}</Badge></CardTitle>
        <CardDescription>“+days” extends a paid plan (or a trial) by that many days from today or its current end, whichever is later.</CardDescription>
        <CardAction>
          <div className="relative w-56 max-sm:w-40">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className="pl-8" />
          </div>
        </CardAction>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader className="bg-muted/50">
              <TableRow>
                <TableHead>Email</TableHead><TableHead>Plan</TableHead><TableHead className="text-right">This month</TableHead>
                <TableHead>Bot note</TableHead><TableHead>Change</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((u) => <UserRow key={`${u.id}:${u.plan}:${u.status}`} u={u} plans={plans} />)}
              {!shown.length && <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No users match.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  )
}

export default function AdminPage() {
  const { data, isLoading, error } = useQuery({ queryKey: ['admin'], queryFn: () => getJSON<Admin>('/api/admin'), retry: false })
  if (isLoading) return <Page><PageSkeleton /></Page>
  if (error || !data) {
    return (
      <Page>
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-16 text-center">
          <ShieldAlert className="size-8 text-muted-foreground" />
          <p className="font-medium">This page is for the owner only.</p>
        </div>
      </Page>
    )
  }
  return (
    <Page>
      <PageHeader icon={ShieldCheck} eyebrow="Owner" title="Admin" description="Payments, customers and the bot schedule. Handle with care." />
      <Stagger className="space-y-6">
        <Rise><ScheduleCard schedule={data.schedule} repo={data.repo} /></Rise>
        <Rise><PaymentsCard pending={data.pending} /></Rise>
        <Rise><BankCard key={data.bank} bank={data.bank} /></Rise>
        <Rise><UsersCard users={data.users} plans={data.plans} /></Rise>
      </Stagger>
    </Page>
  )
}
