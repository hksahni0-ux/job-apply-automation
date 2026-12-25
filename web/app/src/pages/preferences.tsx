import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion } from 'motion/react'
import { toast } from 'sonner'
import { Check, CheckCircle2, Globe2, Loader2, MapPin, RotateCcw, Save, SlidersHorizontal, Tags, Send, X } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Page, PageHeader, PageSkeleton, Rise, Stagger, LoadFailed } from '@/components/page'
import { CountryMultiPicker } from '@/components/country-picker'
import { getJSON, post } from '@/lib/api'
import { cn } from '@/lib/utils'

type Prefs = {
  work_modes?: string[]; employment_types?: string[]; seniority?: string[]; abroad?: string; abroad_countries?: string[]
  include_keywords?: string[]; exclude_keywords?: string[]; only_companies?: string[]; exclude_companies?: string[]
  posted_within_days?: number; min_salary_usd?: number; min_fit_score?: number; applications_per_day?: number
}
type Limits = { only_companies: number | null; countries: number | null; job_titles: number | null }
type PrefsData = { prefs: Prefs; perDay: number; countries: string[]; limits?: Limits; planName?: string }
type Form = {
  work_modes: string[]; employment_types: string[]; seniority: string[]; abroad: string; abroad_countries: string[]
  include_keywords: string[]; exclude_keywords: string[]; only_companies: string[]; exclude_companies: string[]
  posted_within_days: number; min_salary_usd: number; min_fit_score: number; applications_per_day: number
}

const WORK_MODES = [['remote', 'Remote'], ['hybrid', 'Hybrid'], ['onsite', 'On-site']]
const JOB_TYPES = [['full-time', 'Full-time'], ['part-time', 'Part-time'], ['contract', 'Contract'], ['internship', 'Internship'], ['temporary', 'Temporary']]
const SENIORITY = [['entry', 'Entry'], ['mid', 'Mid'], ['senior', 'Senior'], ['lead', 'Lead'], ['executive', 'Executive']]
const ABROAD = [
  { value: 'unless_ruled_out', title: 'Apply unless sponsorship is ruled out', text: 'Skip only postings that say they won’t sponsor a visa.' },
  { value: 'offered_only', title: 'Only with sponsorship or relocation', text: 'Apply only when the posting offers a visa or relocation.' },
  { value: 'no', title: 'No — my own country only', text: 'Hybrid and on-site jobs in your own country, plus remote jobs.' },
]
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))

function toForm(p: Prefs, perDay: number): Form {
  return {
    work_modes: p.work_modes || [], employment_types: p.employment_types || [], seniority: p.seniority || [],
    abroad: p.abroad || 'unless_ruled_out', abroad_countries: p.abroad_countries || [],
    include_keywords: p.include_keywords || [], exclude_keywords: p.exclude_keywords || [],
    only_companies: p.only_companies || [], exclude_companies: p.exclude_companies || [],
    posted_within_days: p.posted_within_days ?? 30, min_salary_usd: p.min_salary_usd ?? 0, min_fit_score: p.min_fit_score ?? 65,
    applications_per_day: Math.min(p.applications_per_day ?? perDay, perDay),
  }
}

function Field({ label, hint, htmlFor, children, className }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('grid gap-2', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>}
    </div>
  )
}

function Chips({ options, value, onChange, label }: { options: string[][]; value: string[]; onChange: (v: string[]) => void; label: string }) {
  return (
    <ToggleGroup type="multiple" variant="outline" value={value} onValueChange={onChange} aria-label={label} className="flex-wrap">
      {options.map(([v, l]) => (
        <ToggleGroupItem key={v} value={v}
          className="h-8 rounded-full px-3.5 data-[state=on]:border-primary/40 data-[state=on]:bg-primary/8 data-[state=on]:text-primary">
          <Check className="hidden size-3.5 group-data-[state=on]/toggle:block" />{l}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

// Type and press Enter or comma to add; Backspace on an empty box removes the last one.
// "3 of 5 on your Starter plan", with an upgrade link once the limit is reached.
function PlanLimit({ used, max, what }: { used: number; max: number; what: string }) {
  const full = used >= max
  return (
    <p className={cn('mt-1.5 text-xs', full ? 'text-foreground' : 'text-muted-foreground')}>
      {used} of {max} {what}{full ? ' — the most you can choose' : ''}.
    </p>
  )
}

function TagInput({ id, value, onChange, placeholder, max = 200, maxLen = 120 }: {
  id?: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string; max?: number; maxLen?: number
}) {
  const [draft, setDraft] = useState('')
  const add = (raw: string) => {
    const parts = raw.split(/[\n,]/).map((s) => s.trim().slice(0, maxLen)).filter(Boolean)
    if (!parts.length) return
    const seen = new Set(value.map((v) => v.toLowerCase()))
    const next = [...value]
    for (const p of parts) if (!seen.has(p.toLowerCase())) { seen.add(p.toLowerCase()); next.push(p) }
    if (next.length > max) toast.error(`Up to ${max} entries.`)
    onChange(next.slice(0, max))
    setDraft('')
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(draft) }
    else if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1))
  }
  return (
    <div className="flex min-h-10 w-full flex-wrap items-center gap-1.5 rounded-lg border border-input bg-transparent px-2 py-1.5 transition-colors focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30">
      {value.map((t, i) => (
        <Badge key={`${t}-${i}`} variant="secondary" className="h-6 gap-1 rounded-md pr-0.5 pl-2 text-[13px]">
          {t}
          <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((_, j) => j !== i))}
            className="grid size-5 place-items-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground"><X className="size-3" /></button>
        </Badge>
      ))}
      <input id={id} value={draft} onChange={(e) => (e.target.value.includes(',') ? add(e.target.value) : setDraft(e.target.value))}
        onKeyDown={onKey} onBlur={() => add(draft)} onPaste={(e) => { const t = e.clipboardData.getData('text'); if (/[\n,]/.test(t)) { e.preventDefault(); add(draft + t) } }}
        placeholder={value.length ? 'Add another…' : placeholder}
        className="h-7 min-w-32 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground" />
    </div>
  )
}

function Range({ id, value, min, max, step = 1, onChange, format }: {
  id: string; value: number; min: number; max: number; step?: number; onChange: (n: number) => void; format?: (n: number) => ReactNode
}) {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 100
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} disabled={max <= min}
          className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full accent-primary disabled:cursor-not-allowed [&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-primary [&::-moz-range-thumb]:bg-card [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-primary [&::-webkit-slider-thumb]:bg-card [&::-webkit-slider-thumb]:shadow-sm"
          style={{ background: `linear-gradient(to right, var(--primary) ${pct}%, var(--muted) ${pct}%)` }} />
        <span className="min-w-12 rounded-md border bg-muted/40 px-2 py-1 text-center text-sm font-medium tabular-nums">{format ? format(value) : value}</span>
      </div>
      <div className="flex justify-between text-xs text-muted-foreground tabular-nums"><span>{min}</span><span>{max}</span></div>
    </div>
  )
}

function Section({ icon: Icon, title, description, children }: { icon: React.ElementType; title: string; description: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Icon className="size-4 text-muted-foreground" />{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">{children}</CardContent>
    </Card>
  )
}

function PreferencesForm({ data }: { data: PrefsData }) {
  const qc = useQueryClient()
  const perDay = Math.max(1, data.perDay || 1)
  const lim: Limits = data.limits || { only_companies: null, countries: null, job_titles: null }
  const [base, setBase] = useState(() => toForm(data.prefs || {}, perDay))
  const [f, setF] = useState(base)
  const [saving, setSaving] = useState(false)
  const dirty = useMemo(() => JSON.stringify(f) !== JSON.stringify(base), [f, base])
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }))
  const num = (k: 'posted_within_days' | 'min_salary_usd', lo: number, hi: number) => ({
    value: Number.isFinite(f[k]) ? String(f[k]) : '',
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(k, e.target.value === '' ? NaN : Number(e.target.value)),
    onBlur: () => set(k, clamp(Number.isFinite(f[k]) ? Math.round(f[k]) : lo, lo, hi)),
  })

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!f.work_modes.length) { toast.error('Choose at least one work mode.'); return }
    const clean: Form = {
      ...f,
      posted_within_days: clamp(Math.round(f.posted_within_days) || 30, 1, 120),
      min_salary_usd: clamp(Math.round(f.min_salary_usd) || 0, 0, 1e7),
      min_fit_score: clamp(f.min_fit_score, 50, 90),
      applications_per_day: clamp(f.applications_per_day, 1, perDay),
    }
    setF(clean)
    setSaving(true)
    const fd = new FormData()
    clean.work_modes.forEach((v) => fd.append('work_modes', v))
    clean.employment_types.forEach((v) => fd.append('employment_types', v))
    clean.seniority.forEach((v) => fd.append('seniority', v))
    fd.append('abroad', clean.abroad)
    clean.abroad_countries.forEach((v) => fd.append('abroad_countries', v))
    fd.append('include_keywords', clean.include_keywords.join(', '))
    fd.append('exclude_keywords', clean.exclude_keywords.join(', '))
    fd.append('only_companies', clean.only_companies.join(', '))
    fd.append('exclude_companies', clean.exclude_companies.join(', '))
    fd.append('posted_within_days', String(clean.posted_within_days))
    fd.append('min_salary_usd', String(clean.min_salary_usd))
    fd.append('min_fit_score', String(clean.min_fit_score))
    fd.append('applications_per_day', String(clean.applications_per_day))
    const r = await post('/api/preferences', fd)
    setSaving(false)
    if (r.ok) {
      setBase(clean)
      qc.invalidateQueries({ queryKey: ['preferences'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['me'] })
    }
  }

  const fit = f.min_fit_score
  const fitText = fit >= 80 ? 'Strict — fewer, very close matches' : fit >= 65 ? 'Balanced' : 'Broad — more jobs, looser matches'

  return (
    <form onSubmit={save}>
      <Stagger className="space-y-6">
        <Rise><Section icon={MapPin} title="Where & how" description="Leave job type or seniority empty to accept any.">
          <Field label="Work mode" hint={!f.work_modes.length ? <span className="text-destructive">Choose at least one.</span> : undefined}>
            <Chips label="Work mode" options={WORK_MODES} value={f.work_modes} onChange={(v) => set('work_modes', v)} />
          </Field>
          <Field label="Job type" hint={!f.employment_types.length ? 'Any job type.' : undefined}>
            <Chips label="Job type" options={JOB_TYPES} value={f.employment_types} onChange={(v) => set('employment_types', v)} />
          </Field>
          <Field label="Seniority" hint={!f.seniority.length ? 'Any seniority.' : undefined}>
            <Chips label="Seniority" options={SENIORITY} value={f.seniority} onChange={(v) => set('seniority', v)} />
          </Field>
        </Section></Rise>

        <Rise><Section icon={Globe2} title="Countries" description="For hybrid and on-site jobs. Remote jobs are matched separately.">
          <Field label="Hybrid / on-site jobs in other countries">
            <div role="radiogroup" aria-label="Jobs in other countries" className="grid gap-2 md:grid-cols-3">
              {ABROAD.map((o) => {
                const on = f.abroad === o.value
                return (
                  <button key={o.value} type="button" role="radio" aria-checked={on} onClick={() => set('abroad', o.value)}
                    className={cn('flex items-start gap-3 rounded-lg border p-3 text-left transition-colors',
                      on ? 'border-primary/50 bg-primary/5 ring-1 ring-primary/20' : 'hover:border-foreground/20 hover:bg-muted/40')}>
                    <span className={cn('mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border', on ? 'border-primary' : 'border-input')}>
                      {on && <span className="size-2 rounded-full bg-primary" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium leading-snug">{o.title}</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">{o.text}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </Field>
          <Separator />
          <Field label="Countries you want jobs in"
            hint={f.abroad === 'no' ? 'Only your own country is used while “No — my own country only” is chosen.' : 'For hybrid and on-site jobs abroad. None chosen means any country; remote jobs and jobs in your own country don’t need a country here.'}>
            <div className={cn(f.abroad === 'no' && 'opacity-60')}>
              <CountryMultiPicker countries={data.countries} value={f.abroad_countries} onChange={(v) => set('abroad_countries', lim.countries == null ? v : v.slice(0, lim.countries))} emptyText="Any country" />
              {lim.countries != null && <PlanLimit used={f.abroad_countries.length} max={lim.countries} what="countries" />}
            </div>
          </Field>
        </Section></Rise>

        <Rise><Section icon={Tags} title="Job titles & companies" description="Jobs are matched to your CV first; these narrow it down. Type and press Enter or comma to add.">
          <Field label="Job titles to apply for" htmlFor="include_keywords"
            hint="Filled in from your CV — add or remove freely. A job matches when its title contains all the words of one of these.">
            <TagInput id="include_keywords" value={f.include_keywords} onChange={(v) => set('include_keywords', v)} placeholder="e.g. Data Analyst" max={lim.job_titles ?? 200} />
            {lim.job_titles != null && <PlanLimit used={f.include_keywords.length} max={lim.job_titles} what="job titles" />}
          </Field>
          <Field label="Skip job titles containing" htmlFor="exclude_keywords">
            <TagInput id="exclude_keywords" value={f.exclude_keywords} onChange={(v) => set('exclude_keywords', v)} placeholder="e.g. Intern, Sales" />
          </Field>
          <Separator />
          <Field label="Only apply to these companies" htmlFor="only_companies"
            hint={<>Optional — leave it empty to apply at any company (best for most people). If you list companies, JobBot applies <b>only</b> to them, so expect
              fewer jobs. New companies are looked up within a day; if one uses a job system JobBot can’t apply through, its jobs won’t appear.</>}>
            <TagInput id="only_companies" value={f.only_companies} onChange={(v) => set('only_companies', v)} placeholder="e.g. Siemens, Philips, NHS Lothian" max={lim.only_companies ?? 100} maxLen={80} />
            {lim.only_companies != null && <PlanLimit used={f.only_companies.length} max={lim.only_companies} what="companies" />}
          </Field>
          <Field label="Never apply to these companies" htmlFor="exclude_companies">
            <TagInput id="exclude_companies" value={f.exclude_companies} onChange={(v) => set('exclude_companies', v)} placeholder="e.g. a current or past employer" />
          </Field>
        </Section></Rise>

        <Rise><Section icon={SlidersHorizontal} title="Filters" description="How fresh, how well paid, how close a match — and how many a day.">
          <div className="grid gap-6 md:grid-cols-2">
            <Field label="Posted within" htmlFor="posted_within_days" hint="1–120 days.">
              <div className="relative">
                <Input id="posted_within_days" type="number" min={1} max={120} inputMode="numeric" className="pr-14" {...num('posted_within_days', 1, 120)} />
                <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground">days</span>
              </div>
            </Field>
            <Field label="Minimum salary" htmlFor="min_salary_usd" hint="USD per year. 0 = no minimum.">
              <div className="relative">
                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">$</span>
                <Input id="min_salary_usd" type="number" min={0} step={1000} inputMode="numeric" className="pr-14 pl-7" {...num('min_salary_usd', 0, 1e7)} />
                <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground">/ year</span>
              </div>
            </Field>
            <Field label="Minimum fit score" htmlFor="min_fit_score" hint={<>{fitText}. Higher means fewer, closer matches.</>}>
              <Range id="min_fit_score" min={50} max={90} value={f.min_fit_score} onChange={(n) => set('min_fit_score', n)} />
            </Field>
            <Field label="Applications per day" htmlFor="applications_per_day" hint={`Your plan allows up to ${perDay} a day.`}>
              <Range id="applications_per_day" min={1} max={perDay} value={f.applications_per_day} onChange={(n) => set('applications_per_day', n)} />
            </Field>
          </div>
        </Section></Rise>

        <Rise className={cn("sticky bottom-4 z-20", !dirty && "hidden")}>
          <div className={cn('flex items-center justify-between gap-3 rounded-xl border bg-card/90 p-3 pl-4 shadow-sm backdrop-blur transition-shadow', dirty && 'shadow-lg ring-1 ring-primary/20')}>
            <AnimatePresence mode="wait" initial={false}>
              <motion.span key={dirty ? 'd' : 'c'} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.15 }}
                className="flex items-center gap-2 text-sm text-muted-foreground">
                {dirty ? <><span className="size-2 rounded-full bg-warning" />Unsaved changes</> : <><CheckCircle2 className="size-4 text-success" /><span className="hidden sm:inline">Saved — applies from the next run</span><span className="sm:hidden">Saved</span></>}
              </motion.span>
            </AnimatePresence>
            <div className="flex gap-2">
              {dirty && <Button type="button" variant="ghost" onClick={() => setF(base)} disabled={saving}><RotateCcw /> <span className="hidden sm:inline">Discard</span></Button>}
              <Button type="submit" disabled={saving || !dirty}>{saving ? <Loader2 className="animate-spin" /> : <Save />} Save preferences</Button>
            </div>
          </div>
        </Rise>
      </Stagger>
    </form>
  )
}

export default function Preferences() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['preferences'], queryFn: () => getJSON<PrefsData>('/api/preferences') })
  if (!data && error) return <Page><LoadFailed retry={() => refetch()} /></Page>
  if (isLoading || !data) return <Page><PageSkeleton /></Page>
  return (
    <Page>
      <PageHeader icon={SlidersHorizontal} eyebrow="What to look for" title="Job preferences"
        description="Which jobs JobBot looks for. Empty lists mean “any”. Jobs are matched to your CV first; these narrow it down."
        actions={<Badge variant="outline" className="h-7 gap-1.5 px-2.5"><Send className="size-3.5" />Up to {data.perDay} a day on your plan</Badge>} />
      <PreferencesForm data={data} />
    </Page>
  )
}
