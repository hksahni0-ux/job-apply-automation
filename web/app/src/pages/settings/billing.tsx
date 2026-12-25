import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, CheckCircle2, Copy, Landmark, Loader2, Paperclip, Plus, Receipt, TriangleAlert, X } from 'lucide-react'
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Page, Rise, Stagger, LoadFailed } from '@/components/page'
import { SettingsNav } from '@/components/settings-nav'
import { fmtDate, getJSON, post } from '@/lib/api'
import { cn } from '@/lib/utils'

type Plan = { id: string; name: string; price: string; priceQuarter: string; local: string; perDay: number; perMonth: number; highlights: string[]; lead?: string | null; save?: number }
type Billing = {
  text: string; active: boolean; current: string; bank: string; contact: string; plans: Plan[]
  options: { value: string; label: string; eur: string; usd: string }[]
  payments: { at: string; plan: string; term: string; amount: string; status: string; until: string | null }[]
}

const MAX_PROOF = 3 * 1024 * 1024

const STATUS: Record<string, string> = {
  approved: 'border-success/25 bg-success/10 text-success',
  rejected: 'border-destructive/25 bg-destructive/10 text-destructive',
  pending: 'border-warning/30 bg-warning/15 text-[oklch(0.55_0.13_65)] dark:text-warning',
}

function BankDetails({ bank, contact }: { bank: string; contact: string }) {
  const [copied, setCopied] = useState(false)
  if (!bank) {
    return (
      <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
        Bank details are being set up — email {contact ? <a className="font-medium text-foreground underline underline-offset-4" href={`mailto:${contact}`}>{contact}</a> : 'us'} to pay.
      </div>
    )
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(bank)
      setCopied(true); toast.success('Bank details copied.')
      setTimeout(() => setCopied(false), 2000)
    } catch { toast.error("Couldn't copy — select the text instead.") }
  }
  return (
    <div className="relative rounded-lg border bg-muted/40">
      <div className="flex items-center justify-between border-b px-4 py-2">
        <span className="flex items-center gap-2 text-xs font-medium tracking-wide text-muted-foreground uppercase"><Landmark className="size-3.5" />Bank details</span>
        <Button type="button" variant="ghost" size="xs" onClick={copy}>{copied ? <Check /> : <Copy />}{copied ? 'Copied' : 'Copy'}</Button>
      </div>
      <pre className="overflow-x-auto px-4 py-3 font-mono text-sm leading-relaxed whitespace-pre-wrap select-all">{bank}</pre>
    </div>
  )
}

function PayForm({ data }: { data: Billing }) {
  const qc = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  const [params] = useSearchParams()
  const wanted = params.get('plan')  // from "Buy now" on the website
  const [choice, setChoice] = useState(() => data.options.find((o) => wanted && o.value === `${wanted}:monthly`)?.value
    || data.options.find((o) => o.value.startsWith(`${data.current}:`))?.value || data.options[0]?.value || '')
  useEffect(() => { if (wanted) document.getElementById('pay')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, [wanted])
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = data.payments.some((p) => p.status === 'pending')
  const opt = data.options.find((o) => o.value === choice)
  const tooBig = !!file && file.size > MAX_PROOF

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!file) { toast.error('Attach the payment screenshot or receipt.'); return }
    if (tooBig) { toast.error('That file is over 3 MB.'); return }
    const fd = new FormData()
    fd.append('choice', choice); fd.append('reference', reference.trim()); fd.append('proof', file); fd.append('note', note.trim())
    setBusy(true)
    const r = await post('/api/billing', fd)
    setBusy(false)
    if (r.ok) {
      setReference(''); setNote(''); setFile(null)
      if (fileRef.current) fileRef.current.value = ''
      qc.invalidateQueries({ queryKey: ['billing'] }); qc.invalidateQueries({ queryKey: ['me'] }); qc.invalidateQueries({ queryKey: ['dashboard'] })
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Pay by bank transfer (in euros)</CardTitle>
        <CardDescription>
          Choose your plan and pay the amount in euros by bank transfer (converted at today's European Central Bank rate). Paying from outside the
          euro area? Choose to cover the transfer fees, so the full amount arrives. Your plan starts once the payment is confirmed, usually within a day.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="space-y-3">
          <BankDetails bank={data.bank} contact={data.contact} />
          {opt && (
            <div className="flex items-baseline justify-between rounded-lg border p-4">
              <div>
                <div className="text-xs text-muted-foreground">Amount to pay</div>
                <div className="font-heading text-2xl font-bold tabular-nums tracking-tight">{opt.eur}</div>
              </div>
              <div className="text-right text-sm text-muted-foreground">{opt.label}<br />{opt.usd}</div>
            </div>
          )}
        </div>
        <form id="pay" onSubmit={submit} className="space-y-4">
          {pending && (
            <Alert className="border-warning/40 bg-warning/10">
              <TriangleAlert className="text-[oklch(0.55_0.13_65)] dark:text-warning" />
              <AlertTitle>Your last payment is still being checked</AlertTitle>
              <AlertDescription>It will be confirmed shortly — you can make another payment once it is.</AlertDescription>
            </Alert>
          )}
          <div className="space-y-2">
            <Label>Plan</Label>
            <Select value={choice} onValueChange={setChoice}>
              <SelectTrigger className="w-full"><SelectValue placeholder="Choose a plan" /></SelectTrigger>
              <SelectContent>
                {data.options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label} — {o.eur} ({o.usd})</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="reference">Payment reference <span className="font-normal text-muted-foreground">as shown on your transfer</span></Label>
            <Input id="reference" required value={reference} onChange={(e) => setReference(e.target.value)} maxLength={200} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="proof">Screenshot or receipt of the payment <span className="font-normal text-muted-foreground">image or PDF, up to 3 MB</span></Label>
            <input ref={fileRef} id="proof" type="file" accept="image/*,.pdf" hidden onChange={(e) => setFile(e.target.files?.[0] || null)} />
            {file ? (
              <div className={cn('flex items-center gap-3 rounded-lg border p-2.5 text-sm', tooBig && 'border-destructive/40 bg-destructive/5')}>
                <Paperclip className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{file.name}</div>
                  <div className={cn('text-xs', tooBig ? 'text-destructive' : 'text-muted-foreground')}>
                    {(file.size / 1024 / 1024).toFixed(2)} MB{tooBig && ' — over the 3 MB limit'}
                  </div>
                </div>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove file"
                  onClick={() => { setFile(null); if (fileRef.current) fileRef.current.value = '' }}><X /></Button>
              </div>
            ) : (
              <button type="button" onClick={() => fileRef.current?.click()}
                className="flex w-full flex-col items-center gap-1 rounded-lg border border-dashed px-4 py-5 text-sm transition-colors hover:border-primary/40 hover:bg-primary/5">
                <Paperclip className="size-4 text-muted-foreground" />
                <span className="font-medium">Choose a file</span>
                <span className="text-xs text-muted-foreground">PNG, JPG or PDF</span>
              </button>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="note">Note <span className="font-normal text-muted-foreground">optional</span></Label>
            <Input id="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </div>
        </form>
      </CardContent>
      <CardFooter className="justify-end border-t">
        <Button type="submit" form="pay" disabled={busy || pending || !choice || !reference.trim() || !file || tooBig}>
          {busy ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}I've paid — confirm my plan
        </Button>
      </CardFooter>
    </Card>
  )
}

export default function BillingPage() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['billing'], queryFn: () => getJSON<Billing>('/api/billing') })
  if (!data && error) return <Page><LoadFailed retry={() => refetch()} /></Page>
  if (isLoading || !data) {
    return <Page><SettingsNav /><div className="space-y-4"><Skeleton className="h-20" /><div className="grid gap-4 md:grid-cols-3"><Skeleton className="h-48" /><Skeleton className="h-48" /><Skeleton className="h-48" /></div><Skeleton className="h-80" /></div></Page>
  }
  const local = data.plans.some((p) => p.local)
  return (
    <Page>
      <SettingsNav />
      <Stagger className="space-y-6">
        <Rise><Card className={cn(!data.active && 'border-destructive/30')}>
          <CardHeader>
            <CardDescription>Current plan</CardDescription>
            <CardTitle className="font-heading text-xl">{data.text}</CardTitle>
            <CardAction>
              <Badge variant="outline" className={cn('gap-1.5', data.active ? STATUS.approved : STATUS.rejected)}>
                <span className={cn('size-1.5 rounded-full', data.active ? 'bg-success' : 'bg-destructive')} />{data.active ? 'Active' : 'Not active'}
              </Badge>
            </CardAction>
          </CardHeader>
        </Card></Rise>

        <Rise className="space-y-3">
          <div className="grid gap-4 md:grid-cols-3">
            {data.plans.map((p) => {
              const current = p.id === data.current
              return (
                <Card key={p.id} className={cn('relative', current && 'border-primary ring-1 ring-primary/30')}>
                  <CardHeader>
                    <CardTitle className="text-base">{p.name}</CardTitle>
                    {current && <CardAction><Badge>Your plan</Badge></CardAction>}
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div>
                      <div className="flex items-baseline gap-1">
                        <span className="font-heading text-3xl font-bold tracking-tight tabular-nums">{p.price}</span>
                        <span className="text-sm text-muted-foreground">/month</span>
                      </div>
                      {p.local && <div className="text-xs text-muted-foreground">{p.local} a month</div>}
                      <div className="mt-1 text-sm text-muted-foreground">or {p.priceQuarter} for 3 months, paid once
                        {!!p.save && <Badge variant="secondary" className="ml-1.5 rounded-full bg-success/12 text-success">Save {p.save}%</Badge>}</div>
                    </div>
                    <ul className="space-y-1.5 border-t pt-4 text-sm">
                      {p.lead && <li><span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary ring-1 ring-primary/20"><Plus className="size-3" strokeWidth={3} />{p.lead}</span></li>}
                      {(p.highlights || []).map((h) => <li key={h} className="flex items-start gap-2"><Check className="mt-0.5 size-4 shrink-0 text-success" />{h}</li>)}
                    </ul>
                  </CardContent>
                </Card>
              )
            })}
          </div>
          <p className="text-sm text-muted-foreground">
            Prices are in US dollars{local ? "; amounts in your currency are estimates at today's rate" : ''}. Every plan: you bring your own free AI key,
            so there are no usage charges. Only submitted applications count towards the limits. A 3-month plan is one payment for 91 days;
            nothing renews automatically.
          </p>
        </Rise>

        <Rise><PayForm data={data} /></Rise>

        <Rise><Card>
          <CardHeader>
            <CardTitle>Your payments</CardTitle>
            <CardDescription>Your last 20 payments and where they stand.</CardDescription>
          </CardHeader>
          <CardContent>
            {data.payments.length ? (
              <div className="overflow-hidden rounded-lg border">
                <Table>
                  <TableHeader className="bg-muted/50">
                    <TableRow><TableHead>Date</TableHead><TableHead className="hidden sm:table-cell">Plan</TableHead><TableHead className="hidden sm:table-cell">Amount</TableHead><TableHead>Status</TableHead></TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.payments.map((p, i) => (
                      <TableRow key={i}>
                        <TableCell><span className="whitespace-nowrap">{fmtDate(p.at)}</span><div className="text-xs text-muted-foreground sm:hidden">{p.plan}, {p.term === 'quarterly' ? '3 months' : '1 month'} · {p.amount}</div></TableCell>
                        <TableCell className="hidden sm:table-cell">{p.plan}, {p.term === 'quarterly' ? '3 months' : '1 month'}</TableCell>
                        <TableCell className="hidden tabular-nums sm:table-cell">{p.amount}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className={cn('capitalize', STATUS[p.status])}>{p.status}</Badge>
                          {p.until && <span className="mt-1 block text-xs text-muted-foreground sm:mt-0 sm:ml-2 sm:inline sm:whitespace-nowrap">until {fmtDate(p.until)}</span>}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed py-10 text-center">
                <Receipt className="size-6 text-muted-foreground" />
                <p className="font-medium">No payments yet</p>
                <p className="max-w-sm text-sm text-muted-foreground">Once you pay and confirm it above, your payment shows up here with its status.</p>
              </div>
            )}
          </CardContent>
        </Card></Rise>
      </Stagger>
    </Page>
  )
}
