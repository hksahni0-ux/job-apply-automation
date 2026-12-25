import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle2, ChevronDown, ExternalLink, Inbox, Loader2, MessageSquareText, Plus, Search, Sparkles, Trash2,
} from 'lucide-react'
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Page, PageHeader, PageSkeleton, Rise, Stagger, LoadFailed } from '@/components/page'
import { CompanyAvatar } from '@/pages/dashboard'
import { getJSON, post } from '@/lib/api'
import { cn } from '@/lib/utils'

type Pending = { job: string; key: string; label: string; type: string; options: string[]; description: string; company: string; title: string; url: string }
type Common = { i: number; section: string; question: string; type: string; options: string[]; answer: string }
type Own = { id: number | string; question: string; answer: string; company: string; nextRun: boolean }
type Answers = { pending: Pending[]; common: Common[]; own: Own[]; skills: string[] }

const NONE = '__none__'  // Radix Select can't hold an empty value; this stands for "no answer".

// Select when the form gives options, a textarea for long answers, else a one-line input.
function AnswerField({ id, q, value, onChange }: { id: string; q: { type: string; options: string[] }; value: string; onChange: (v: string) => void }) {
  if (q.options.length) {
    return (
      <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? '' : v)}>
        <SelectTrigger id={id} className="w-full sm:max-w-md"><SelectValue placeholder="—" /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}><span className="text-muted-foreground">—</span></SelectItem>
          {q.options.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
        </SelectContent>
      </Select>
    )
  }
  if (q.type === 'textarea') return <Textarea id={id} value={value} onChange={(e) => onChange(e.target.value)} className="min-h-24" />
  return <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} />
}

function useRefresh() {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['answers'] })
    qc.invalidateQueries({ queryKey: ['me'] })
    qc.invalidateQueries({ queryKey: ['dashboard'] })
  }
}

// ------------------------------------------------------------------ waiting on you

function JobQuestions({ qs }: { qs: Pending[] }) {
  const refresh = useRefresh()
  const [vals, setVals] = useState<string[]>(() => qs.map(() => ''))
  const [busy, setBusy] = useState(false)
  const job = qs[0]
  const filled = vals.filter((v) => v.trim()).length
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    const data: Record<string, string> = { count: String(qs.length) }
    qs.forEach((q, i) => {
      data[`job_${i}`] = q.job; data[`key_${i}`] = q.key; data[`label_${i}`] = q.label
      data[`company_${i}`] = q.company; data[`answer_${i}`] = vals[i]
    })
    setBusy(true)
    const r = await post('/api/answers/jobs', data)
    setBusy(false)
    if (r.ok) refresh()
  }
  return (
    <Card>
      <CardHeader className="border-b">
        <div className="flex min-w-0 items-center gap-3">
          <CompanyAvatar name={job.company} className="size-10" />
          <div className="min-w-0">
            <CardTitle className="truncate leading-snug">
              {job.url
                ? <a href={job.url} target="_blank" rel="noopener" className="inline-flex items-center gap-1.5 hover:underline">{job.title}<ExternalLink className="size-3.5 shrink-0 text-muted-foreground" /></a>
                : job.title}
            </CardTitle>
            <CardDescription className="truncate">{job.company}</CardDescription>
          </div>
        </div>
        <CardAction><Badge variant="outline" className="tabular-nums">{filled}/{qs.length} answered</Badge></CardAction>
      </CardHeader>
      <CardContent>
        <form id={`job-${job.job}`} onSubmit={save} className="space-y-5">
          {qs.map((q, i) => (
            <div key={q.key + i} className="space-y-2">
              <Label htmlFor={`job-${job.job}-${i}`} className="leading-snug">{q.label}</Label>
              {q.description && <p className="-mt-1 text-xs text-muted-foreground">{q.description}</p>}
              <AnswerField id={`job-${job.job}-${i}`} q={q} value={vals[i]} onChange={(v) => setVals((s) => s.map((x, j) => (j === i ? v : x)))} />
            </div>
          ))}
        </form>
      </CardContent>
      <CardFooter className="flex flex-wrap items-center justify-between gap-2 border-t">
        <span className="text-xs text-muted-foreground">Answers are saved and reused on later forms.</span>
        <Button type="submit" form={`job-${job.job}`} disabled={busy || !filled}>
          {busy ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}Save answers
        </Button>
      </CardFooter>
    </Card>
  )
}

function Waiting({ pending }: { pending: Pending[] }) {
  const jobs = useMemo(() => {
    const m = new Map<string, Pending[]>()
    for (const q of pending) m.set(q.job, [...(m.get(q.job) || []), q])
    return [...m.values()]
  }, [pending])
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 font-heading text-lg font-semibold">
            Waiting on you
            {jobs.length > 0 && <Badge className="tabular-nums">{jobs.length} job{jobs.length === 1 ? '' : 's'}</Badge>}
          </h2>
          <p className="text-sm text-muted-foreground">
            These jobs stopped on questions only you can answer. Answer them and the job is applied to on the next run; answers are saved and reused on later forms.
          </p>
        </div>
      </div>
      {jobs.length ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {jobs.map((qs) => <JobQuestions key={qs[0].job + qs.length} qs={qs} />)}
        </div>
      ) : (
        <div className="flex items-center gap-4 rounded-xl border border-dashed p-5">
          <CheckCircle2 className="size-6 shrink-0 text-success" />
          <div>
            <p className="font-medium">All caught up</p>
            <p className="text-sm text-muted-foreground">Nothing is waiting on you right now. When a form asks something only you know, the job shows up here.</p>
          </div>
        </div>
      )}
    </section>
  )
}

// ------------------------------------------------------------------ common questions

function CommonQuestions({ common }: { common: Common[] }) {
  const refresh = useRefresh()
  const [vals, setVals] = useState<Record<number, string>>(() => Object.fromEntries(common.map((q) => [q.i, q.answer])))
  const [busy, setBusy] = useState(false)
  const sections = useMemo(() => [...new Set(common.map((q) => q.section))], [common])
  const val = (i: number) => vals[i] ?? ''
  const done = common.filter((q) => val(q.i).trim()).length
  const dirty = common.some((q) => val(q.i).trim() !== q.answer.trim())
  const [open, setOpen] = useState<Record<string, boolean>>(() => {
    const first = sections.find((s) => common.some((q) => q.section === s && !q.answer.trim()))
    return first ? { [first]: true } : {}
  })

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    // Every question is sent: the server clears any that come back blank.
    const data: Record<string, string> = {}
    for (const q of common) data[`c_${q.i}`] = val(q.i)
    setBusy(true)
    const r = await post('/api/answers/common', data)
    setBusy(false)
    if (r.ok) refresh()
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Common application questions</CardTitle>
        <CardDescription>Most forms ask these. Answer once and the bot uses them everywhere. Leave blank anything you'd rather answer per job.</CardDescription>
        <CardAction className="hidden w-40 space-y-1.5 text-right sm:block">
          <div className="text-xs text-muted-foreground tabular-nums">{done} of {common.length} answered</div>
          <Progress value={(100 * done) / Math.max(1, common.length)} className="h-1.5" />
        </CardAction>
      </CardHeader>
      <CardContent>
        <form id="common" onSubmit={save} className="overflow-hidden rounded-lg border">
          {sections.map((sec) => {
            const qs = common.filter((q) => q.section === sec)
            const n = qs.filter((q) => val(q.i).trim()).length
            return (
              <Collapsible key={sec} open={!!open[sec]} onOpenChange={(o) => setOpen((s) => ({ ...s, [sec]: o }))} className="border-b last:border-b-0">
                <CollapsibleTrigger className="group flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50">
                  <span className="flex-1 font-medium">{sec}</span>
                  <span className={cn('flex items-center gap-1 text-xs tabular-nums', n === qs.length ? 'text-success' : 'text-muted-foreground')}>
                    {n === qs.length && <CheckCircle2 className="size-3.5" />}{n}/{qs.length}
                  </span>
                  <ChevronDown className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="space-y-5 border-t bg-muted/20 px-4 py-5">
                    {qs.map((q) => (
                      <div key={q.i} className="space-y-2">
                        <Label htmlFor={`c-${q.i}`} className="leading-snug">{q.question}</Label>
                        <AnswerField id={`c-${q.i}`} q={q} value={val(q.i)} onChange={(v) => setVals((s) => ({ ...s, [q.i]: v }))} />
                      </div>
                    ))}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )
          })}
        </form>
      </CardContent>
      <CardFooter className="flex items-center justify-between gap-2 border-t">
        <span className="text-xs text-muted-foreground">{dirty ? 'You have unsaved changes.' : 'All changes saved.'}</span>
        <Button type="submit" form="common" disabled={busy || !dirty}>{busy ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}Save answers</Button>
      </CardFooter>
    </Card>
  )
}

// ------------------------------------------------------------------ skills

function Skills({ skills }: { skills: string[] }) {
  const refresh = useRefresh()
  const [text, setText] = useState(skills.join(', '))
  const [busy, setBusy] = useState(false)
  const list = [...new Set(text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean))]
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const r = await post('/api/answers/skills', { skills: text })
    setBusy(false)
    if (r.ok) refresh()
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Your skills</CardTitle>
        <CardDescription>Skills you have that your CV doesn't spell out. Used for matching jobs and for answers. One per line or comma-separated.</CardDescription>
        <CardAction><Badge variant="outline" className="tabular-nums">{list.length} skill{list.length === 1 ? '' : 's'}</Badge></CardAction>
      </CardHeader>
      <CardContent className="space-y-3">
        <form id="skills" onSubmit={save}>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} className="min-h-28" placeholder="e.g. Kubernetes, Stakeholder management, Figma" />
        </form>
        {list.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {list.slice(0, 60).map((s) => <Badge key={s} variant="secondary" className="font-normal">{s}</Badge>)}
            {list.length > 60 && <Badge variant="outline">+{list.length - 60} more</Badge>}
          </div>
        )}
      </CardContent>
      <CardFooter className="justify-between gap-2 border-t">
        <span className="text-xs text-muted-foreground">Up to 200 skills, 80 characters each.</span>
        <Button type="submit" form="skills" disabled={busy || text.trim() === skills.join(', ').trim()}>
          {busy ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}Save skills
        </Button>
      </CardFooter>
    </Card>
  )
}

// ------------------------------------------------------------------ your saved answers

function SavedAnswers({ own }: { own: Own[] }) {
  const refresh = useRefresh()
  const [q, setQ] = useState('')
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState<string>('')
  const shown = q.trim()
    ? own.filter((a) => `${a.question} ${a.answer} ${a.company}`.toLowerCase().includes(q.trim().toLowerCase()))
    : own

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy('add')
    const r = await post('/api/answers/own', { question: question.trim(), answer: answer.trim() })
    setBusy('')
    if (r.ok) { setQuestion(''); setAnswer(''); refresh() }
  }
  const remove = async (id: number | string) => {
    setBusy(`del-${id}`)
    const r = await post('/api/answers/delete', { id })
    setBusy('')
    if (r.ok) refresh()
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Your saved answers</CardTitle>
        <CardDescription>Answers you gave for particular jobs, and questions you added yourself. Once you answer a job's questions it moves here and goes out on the next run; the bot reuses your answers on later forms.</CardDescription>
        {own.length > 5 && (
          <CardAction>
            <div className="relative w-48">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search answers" className="h-8 pl-8" />
            </div>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-6">
        {own.length ? (
          <div className="overflow-hidden rounded-lg border">
            <Table className="table-fixed">
              <TableHeader className="bg-muted/50">
                <TableRow>
                  <TableHead className="w-[45%]">Question</TableHead>
                  <TableHead>Answer</TableHead>
                  <TableHead className="w-12"><span className="sr-only">Delete</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((a) => (
                  <TableRow key={a.id} className="group align-top">
                    <TableCell className="py-3 whitespace-normal">
                      <div className="font-medium">{a.question}</div>
                      {(a.company || a.nextRun) && (
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          {a.company}
                          {a.nextRun && <Badge variant="outline" className="border-success/25 bg-success/10 text-success">Applying on the next run</Badge>}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="py-3 whitespace-pre-wrap text-muted-foreground">{a.answer}</TableCell>
                    <TableCell className="py-2 text-right">
                      <Button variant="ghost" size="icon-sm" aria-label="Delete" onClick={() => remove(a.id)} disabled={!!busy}
                        className="text-muted-foreground hover:text-destructive">
                        {busy === `del-${a.id}` ? <Loader2 className="animate-spin" /> : <Trash2 />}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {!shown.length && (
                  <TableRow><TableCell colSpan={3} className="py-8 text-center text-sm text-muted-foreground">No saved answer matches “{q}”.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed py-10 text-center">
            <Inbox className="size-6 text-muted-foreground" />
            <p className="font-medium">None yet</p>
            <p className="max-w-sm text-sm text-muted-foreground">Answers you give to jobs land here. You can also add a question you expect to be asked.</p>
          </div>
        )}

        <form onSubmit={add} className="space-y-4 rounded-lg border bg-muted/20 p-4">
          <div className="flex items-center gap-2 text-sm font-medium"><Plus className="size-4" />Add a question you expect to be asked</div>
          <div className="space-y-2">
            <Label htmlFor="own-q">Question</Label>
            <Input id="own-q" required value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={1000} placeholder="e.g. Why do you want to work here?" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="own-a">Your answer</Label>
            <Textarea id="own-a" required value={answer} onChange={(e) => setAnswer(e.target.value)} maxLength={4000} className="min-h-24" />
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy === 'add' || !question.trim() || !answer.trim()}>
              {busy === 'add' ? <Loader2 className="animate-spin" /> : <Plus />}Add
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

// ------------------------------------------------------------------ page

export default function AnswersPage() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['answers'], queryFn: () => getJSON<Answers>('/api/answers') })
  if (!data && error) return <Page><LoadFailed retry={() => refetch()} /></Page>
  if (isLoading || !data) return <Page><PageSkeleton /></Page>
  const jobs = new Set(data.pending.map((q) => q.job)).size
  return (
    <Page>
      <PageHeader icon={MessageSquareText} eyebrow="Only you know" title="Questions & answers"
        description="The bot never invents an answer. What it can't find in your CV or here, it asks you — once."
        actions={jobs > 0
          ? <Badge variant="outline" className="h-7 gap-1.5 px-3 text-sm"><MessageSquareText className="size-3.5" />{jobs} job{jobs === 1 ? '' : 's'} waiting</Badge>
          : <Badge variant="outline" className="h-7 gap-1.5 border-success/25 bg-success/10 px-3 text-sm text-success"><Sparkles className="size-3.5" />All caught up</Badge>} />
      <Stagger className="space-y-8">
        <Rise><Waiting pending={data.pending} /></Rise>
        <Rise><CommonQuestions common={data.common} /></Rise>
        <Rise className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] xl:items-start">
          <Skills skills={data.skills} />
          <SavedAnswers own={data.own} />
        </Rise>
      </Stagger>
    </Page>
  )
}
