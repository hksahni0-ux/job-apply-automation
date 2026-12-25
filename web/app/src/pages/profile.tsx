import { useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion } from 'motion/react'
import { toast } from 'sonner'
import {
  BriefcaseBusiness, CheckCircle2, Clock, FileText, GraduationCap, Loader2, RotateCcw, Save, ShieldCheck, TriangleAlert, Upload, UserRound,
} from 'lucide-react'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Page, PageHeader, PageSkeleton, Rise, Stagger, LoadFailed } from '@/components/page'
import { CountryMultiPicker, CountrySelect } from '@/components/country-picker'
import { fmtDate, getJSON, post } from '@/lib/api'
import { cn } from '@/lib/utils'

type Personal = { full_name?: string; email?: string; phone?: string; city?: string; country?: string; linkedin?: string; github?: string; website?: string }
type ProfileData = {
  personal: Personal; citizenships: string[]; authorized: string[]
  cv: { filename: string; uploadedAt: string; read: boolean; error: string } | null
  roles: { title: string; company: string; start: string; end: string }[]
  education: { degree: string; institution: string }[]
  countries: string[]
}
type Form = Required<Personal> & { citizenships: string[]; authorized: string[] }

const MAX_CV = 3 * 1024 * 1024

function toForm(d: ProfileData): Form {
  const p = d.personal || {}
  return {
    full_name: p.full_name || '', email: p.email || '', phone: p.phone || '', city: p.city || '', country: p.country || '',
    linkedin: p.linkedin || '', github: p.github || '', website: p.website || '',
    citizenships: d.citizenships || [], authorized: d.authorized || [],
  }
}

function Field({ label, hint, htmlFor, children, className }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('grid gap-2', className)}>
      <Label htmlFor={htmlFor} className="flex flex-wrap items-baseline gap-x-2">
        {label}{hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}
      </Label>
      {children}
    </div>
  )
}

function CvStatus({ cv }: { cv: ProfileData['cv'] }) {
  if (!cv) return <Badge variant="outline" className="text-muted-foreground">No CV yet</Badge>
  if (cv.error) return <Badge variant="outline" className="gap-1 border-destructive/30 bg-destructive/10 text-destructive"><TriangleAlert />Couldn't be read</Badge>
  if (cv.read) return <Badge variant="outline" className="gap-1 border-success/25 bg-success/12 text-success"><CheckCircle2 />Read</Badge>
  return <Badge variant="outline" className="gap-1 border-warning/30 bg-warning/15 text-[oklch(0.55_0.13_65)] dark:text-warning"><Clock />Waiting to be read</Badge>
}

function CvCard({ cv, onUploaded }: { cv: ProfileData['cv']; onUploaded: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [drag, setDrag] = useState(false)
  const [busy, setBusy] = useState(false)

  const upload = async (file?: File | null) => {
    if (!file) return
    if (!/\.(pdf|docx)$/i.test(file.name)) { toast.error('Upload a Word (.docx) or PDF file.'); return }
    if (file.size > MAX_CV) { toast.error('That file is over 3 MB.'); return }
    setBusy(true)
    const fd = new FormData()
    fd.append('cv', file)
    const r = await post('/api/profile/cv', fd)
    setBusy(false)
    if (input.current) input.current.value = ''
    if (r.ok) onUploaded()
  }
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDrag(false); if (!busy) upload(e.dataTransfer.files?.[0]) }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><FileText className="size-4 text-muted-foreground" />Your CV</CardTitle>
        <CardDescription>Every application is built from it.</CardDescription>
        <CardAction><CvStatus cv={cv} /></CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        {cv && (
          <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-md border bg-card text-[10px] font-bold tracking-wide text-muted-foreground uppercase">
              {cv.filename.split('.').pop()?.slice(0, 4) || 'cv'}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{cv.filename}</div>
              <div className="text-xs text-muted-foreground">Uploaded {fmtDate(cv.uploadedAt)}</div>
            </div>
          </div>
        )}
        {cv?.error && (
          <p className="rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-sm text-destructive">
            It couldn't be read: {cv.error}. Try uploading it again, or as a different format.
          </p>
        )}
        {cv && !cv.error && !cv.read && (
          <p className="text-sm text-muted-foreground">JobBot reads it on the next run, within the hour.</p>
        )}

        <label
          onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
          className={cn('group flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center transition-colors',
            drag ? 'border-primary bg-primary/5' : 'hover:border-foreground/30 hover:bg-muted/40', busy && 'pointer-events-none opacity-70')}>
          <input ref={input} type="file" name="cv" accept=".pdf,.docx" className="sr-only" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} />
          <span className={cn('grid size-10 place-items-center rounded-full border bg-card text-muted-foreground transition-colors', drag && 'text-primary')}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
          </span>
          <span className="text-sm font-medium">{busy ? 'Uploading…' : cv ? 'Replace your CV' : 'Upload your CV'}</span>
          <span className="text-xs text-muted-foreground">Drop a file here or <span className="text-foreground underline underline-offset-4">browse</span></span>
          <span className="text-xs text-muted-foreground">Word (.docx) or PDF, up to 3 MB. Uploading again replaces it.</span>
        </label>
      </CardContent>
    </Card>
  )
}

function Timeline({ items, icon: Icon }: { items: { key: string; title: string; sub: string; when?: string }[]; icon: React.ElementType }) {
  return (
    <ol className="relative space-y-4 before:absolute before:top-2 before:bottom-2 before:left-[11px] before:w-px before:bg-border">
      {items.map((it) => (
        <li key={it.key} className="relative flex gap-3">
          <span className="relative z-10 grid size-6 shrink-0 place-items-center rounded-full border bg-card text-muted-foreground"><Icon className="size-3" /></span>
          <div className="min-w-0 pt-0.5">
            <div className="text-sm leading-snug font-medium">{it.title}</div>
            <div className="text-xs text-muted-foreground">{[it.sub, it.when].filter(Boolean).join(' · ')}</div>
          </div>
        </li>
      ))}
    </ol>
  )
}

function ReadCard({ data }: { data: ProfileData }) {
  const roles = data.roles.map((r, i) => ({
    key: `r${i}`, title: r.title || 'Role', sub: r.company,
    when: r.start ? `${r.start} – ${r.end || 'Present'}` : r.end,
  }))
  const edu = data.education.map((e, i) => ({ key: `e${i}`, title: e.degree || 'Education', sub: e.institution }))
  return (
    <Card>
      <CardHeader>
        <CardTitle>What JobBot read</CardTitle>
        <CardDescription>Taken from your CV. Nothing is made up — anything missing, JobBot asks you.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {!roles.length && !edu.length ? (
          <div className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed px-4 py-8 text-center">
            <BriefcaseBusiness className="size-5 text-muted-foreground" />
            <p className="text-sm font-medium">Nothing read yet</p>
            <p className="max-w-xs text-xs text-muted-foreground">
              {data.cv ? 'Your roles and education appear here once your CV has been read.' : 'Upload your CV and your roles and education appear here.'}
            </p>
          </div>
        ) : (<>
          {roles.length > 0 && (
            <section className="space-y-3">
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Experience · {roles.length}</h3>
              <Timeline items={roles} icon={BriefcaseBusiness} />
            </section>
          )}
          {roles.length > 0 && edu.length > 0 && <Separator />}
          {edu.length > 0 && (
            <section className="space-y-3">
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Education · {edu.length}</h3>
              <Timeline items={edu} icon={GraduationCap} />
            </section>
          )}
        </>)}
      </CardContent>
    </Card>
  )
}

function ProfileForm({ data }: { data: ProfileData }) {
  const qc = useQueryClient()
  const [base, setBase] = useState(() => toForm(data))
  const [f, setF] = useState(base)
  const [saving, setSaving] = useState(false)
  const dirty = useMemo(() => JSON.stringify(f) !== JSON.stringify(base), [f, base])
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }))
  const text = (k: keyof Personal) => ({ id: k, name: k, value: f[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(k, e.target.value) })

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    const fd = new FormData()
    for (const k of ['full_name', 'email', 'phone', 'city', 'country', 'linkedin', 'github', 'website'] as const) fd.append(k, f[k].trim())
    f.citizenships.forEach((c) => fd.append('citizenships', c))
    f.authorized.forEach((c) => fd.append('authorized_countries', c))
    const r = await post('/api/profile', fd)
    setSaving(false)
    if (r.ok) {
      setBase(f)
      qc.invalidateQueries({ queryKey: ['profile'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['me'] })
    }
  }

  return (
    <form onSubmit={save} className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><UserRound className="size-4 text-muted-foreground" />Contact details</CardTitle>
          <CardDescription>Filled into every application form.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5 sm:grid-cols-2">
          <Field label="Full name" htmlFor="full_name" className="sm:col-span-2"><Input {...text('full_name')} autoComplete="name" /></Field>
          <Field label="Email for applications" hint="employers reply here" htmlFor="email"><Input {...text('email')} type="email" autoComplete="email" /></Field>
          <Field label="Phone" hint="with country code" htmlFor="phone"><Input {...text('phone')} type="tel" autoComplete="tel" placeholder="+44 7700 900123" /></Field>
          <Field label="City" htmlFor="city"><Input {...text('city')} autoComplete="address-level2" /></Field>
          <Field label="Country you live in" htmlFor="country">
            <CountrySelect id="country" countries={data.countries} value={f.country} onChange={(v) => set('country', v)} />
          </Field>
          <Separator className="sm:col-span-2" />
          <Field label="LinkedIn URL" htmlFor="linkedin" className="sm:col-span-2"><Input {...text('linkedin')} type="url" placeholder="https://www.linkedin.com/in/…" /></Field>
          <Field label="GitHub URL" hint="optional" htmlFor="github"><Input {...text('github')} type="url" placeholder="https://github.com/…" /></Field>
          <Field label="Website / portfolio" hint="optional" htmlFor="website"><Input {...text('website')} type="url" placeholder="https://…" /></Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4 text-muted-foreground" />Right to work</CardTitle>
          <CardDescription>Used to answer visa and sponsorship questions truthfully, and to pick jobs you can take.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <Field label="Citizenship" hint="every country whose passport you hold">
            <CountryMultiPicker countries={data.countries} value={f.citizenships} onChange={(v) => set('citizenships', v)} placeholder="Add citizenship" />
          </Field>
          <Separator />
          <Field label="Can already work without a visa in" hint="all that apply, including your own">
            <CountryMultiPicker countries={data.countries} value={f.authorized} onChange={(v) => set('authorized', v)} placeholder="Add country" />
          </Field>
        </CardContent>
      </Card>

      <div className={cn("sticky bottom-4 z-20", !dirty && "hidden")}>
        <div className={cn('flex items-center justify-between gap-3 rounded-xl border bg-card/90 p-3 pl-4 shadow-sm backdrop-blur transition-shadow', dirty && 'shadow-lg ring-1 ring-primary/20')}>
          <AnimatePresence mode="wait" initial={false}>
            <motion.span key={dirty ? 'd' : 'c'} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.15 }}
              className="flex items-center gap-2 text-sm text-muted-foreground">
              {dirty ? <><span className="size-2 rounded-full bg-warning" />Unsaved changes</> : <><CheckCircle2 className="size-4 text-success" />All changes saved</>}
            </motion.span>
          </AnimatePresence>
          <div className="flex gap-2">
            {dirty && <Button type="button" variant="ghost" onClick={() => setF(base)} disabled={saving}><RotateCcw /> <span className="hidden sm:inline">Discard</span></Button>}
            <Button type="submit" disabled={saving || !dirty}>{saving ? <Loader2 className="animate-spin" /> : <Save />} Save details</Button>
          </div>
        </div>
      </div>
    </form>
  )
}

export default function Profile() {
  const qc = useQueryClient()
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['profile'], queryFn: () => getJSON<ProfileData>('/api/profile') })
  if (!data && error) return <Page><LoadFailed retry={() => refetch()} /></Page>
  if (isLoading || !data) return <Page><PageSkeleton /></Page>
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['profile'] })
    qc.invalidateQueries({ queryKey: ['dashboard'] })
    qc.invalidateQueries({ queryKey: ['me'] })
  }
  return (
    <Page>
      <PageHeader icon={UserRound} eyebrow="Your details" title="Profile & CV"
        description="Every application is built from your CV and these details. Nothing is made up — if something is missing, JobBot asks you." />
      <Stagger className="grid items-start gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <Rise className="space-y-6">
          <CvCard cv={data.cv} onUploaded={refresh} />
          <ReadCard data={data} />
        </Rise>
        <Rise><ProfileForm data={data} /></Rise>
      </Stagger>
    </Page>
  )
}
