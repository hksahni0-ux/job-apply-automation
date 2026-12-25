import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, ExternalLink, Info, Loader2, Mail, RefreshCw, TriangleAlert, Unplug } from 'lucide-react'
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Page, Rise, Stagger, LoadFailed } from '@/components/page'
import { SettingsNav } from '@/components/settings-nav'
import { getJSON, post } from '@/lib/api'
import { cn } from '@/lib/utils'

type Email = { connected: boolean; gmail: string; appEmail: string; alerts: boolean; trackReplies: boolean; plan?: { alerts: boolean; replyTracking: number | null; name?: string } }

function Toggle({ id, title, children, checked, onChange, disabled }: {
  id: string; title: React.ReactNode; children: React.ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean
}) {
  return (
    <div className="flex items-start justify-between gap-6 py-4 first:pt-0 last:pb-0">
      <div className="space-y-1">
        <Label htmlFor={id} className="text-sm font-medium">{title}</Label>
        <p className="text-sm text-muted-foreground">{children}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} className="mt-0.5" />
    </div>
  )
}

export default function EmailPage() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['email'], queryFn: () => getJSON<Email>('/api/email') })
  if (!data && error) return <Page><LoadFailed retry={() => refetch()} /></Page>
  if (isLoading || !data) return <Page><SettingsNav /><div className="space-y-4"><Skeleton className="h-40" /><Skeleton className="h-64" /></div></Page>
  return <EmailSettings data={data} />
}

function EmailSettings({ data }: { data: Email }) {
  const qc = useQueryClient()
  const [alerts, setAlerts] = useState(data.alerts)
  const [replies, setReplies] = useState(data.trackReplies)
  const [busy, setBusy] = useState<'' | 'save' | 'disconnect'>('')

  const mismatch = data.connected && data.gmail && data.appEmail && data.gmail.toLowerCase() !== data.appEmail.toLowerCase()
  const notGmail = !!data.appEmail && !/@(gmail|googlemail)\.com$/i.test(data.appEmail)
  const dirty = alerts !== data.alerts || replies !== data.trackReplies
  const refresh = () => { qc.invalidateQueries({ queryKey: ['email'] }); qc.invalidateQueries({ queryKey: ['me'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }) }

  const save = async () => {
    setBusy('save')
    const r = await post('/api/email/alerts', { alerts: alerts ? '1' : undefined, track_replies: replies ? '1' : undefined })
    setBusy('')
    if (r.ok) refresh()
  }
  const disconnect = async () => {
    setBusy('disconnect')
    const r = await post('/api/email/disconnect')
    setBusy('')
    if (r.ok) refresh()
  }

  return (
    <Page>
      <SettingsNav />
      <Stagger className="space-y-6">
        <Rise><p className="text-sm text-muted-foreground">
          Some job sites (Greenhouse, for example) email a security code before they accept an application. Connecting Gmail lets the bot read
          that code and finish the application (each code email is moved to Trash once used), put alerts in your own inbox and, if you turn it on,
          spot employers' replies.
        </p></Rise>

        <Rise><Card className={cn(data.connected && !mismatch && 'border-success/30')}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Mail className="size-4 text-muted-foreground" />Gmail</CardTitle>
            <CardDescription>
              {data.connected
                ? <>Connected{data.gmail ? <> as <span className="font-medium text-foreground">{data.gmail}</span></> : ''}.</>
                : 'Not connected. Without it, jobs that need an emailed code are skipped (about 1 in 10).'}
            </CardDescription>
            <CardAction>
              {data.connected
                ? <Badge variant="outline" className="gap-1 border-success/25 bg-success/10 text-success"><CheckCircle2 />Connected</Badge>
                : <Badge variant="outline" className="text-muted-foreground">Not connected</Badge>}
            </CardAction>
          </CardHeader>
          {(mismatch || !data.connected) && (
            <CardContent>
              {mismatch ? (
                <Alert className="border-warning/40 bg-warning/10">
                  <TriangleAlert className="text-[oklch(0.55_0.13_65)] dark:text-warning" />
                  <AlertTitle>This isn't your application email</AlertTitle>
                  <AlertDescription>
                    <p>Codes are sent to your application email ({data.appEmail}), not this inbox. Connect {data.appEmail} instead, or change
                      your application email to this one on <Link to="/app/profile" className="underline underline-offset-4">Profile &amp; CV</Link>.</p>
                  </AlertDescription>
                </Alert>
              ) : (<div className="space-y-3">
                {notGmail && (
                  <p className="flex gap-2 rounded-lg border border-primary/25 bg-primary/5 p-3 text-sm text-muted-foreground">
                    <Mail className="mt-0.5 size-4 shrink-0 text-primary" />
                    <span>Your application email ({data.appEmail}) isn't a Gmail address. If it isn't run by Google (Google Workspace), the bot can't read
                      the codes sent to it — use a Gmail address for your applications instead: change it on{' '}
                      <Link to="/app/profile" className="underline underline-offset-4 hover:text-foreground">Profile &amp; CV</Link>, then connect it here.</span>
                  </p>
                )}
                <p className="flex gap-2 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
                  <Info className="mt-0.5 size-4 shrink-0" />
                  Google may say the app isn't verified yet — choose "Advanced" then "Continue" to connect.
                </p>
              </div>)}
            </CardContent>
          )}
          <CardFooter className="flex flex-wrap items-center justify-between gap-3 border-t">
            {data.connected ? (<>
              <p className="text-xs text-muted-foreground">You can also remove access any time at{' '}
                <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener" className="inline-flex items-center gap-0.5 underline underline-offset-4 hover:text-foreground">
                  your Google account<ExternalLink className="size-3" /></a>.</p>
              <div className="flex gap-2">
                <Button variant="outline" asChild><a href="/api/email/connect"><RefreshCw /> Reconnect</a></Button>
                <Button variant="ghost" onClick={disconnect} disabled={!!busy}>
                  {busy === 'disconnect' ? <Loader2 className="animate-spin" /> : <Unplug />}Disconnect
                </Button>
              </div>
            </>) : (<>
              <p className="text-xs text-muted-foreground">Connect the inbox of your application email{data.appEmail ? ` (${data.appEmail})` : ''} — that's where the codes are sent.</p>
              <Button asChild><a href="/api/email/connect"><Mail /> Connect Gmail</a></Button>
            </>)}
          </CardFooter>
        </Card></Rise>

        <Rise><Card>
          <CardHeader>
            <CardTitle>What the bot does with your inbox</CardTitle>
            <CardDescription>Both need Gmail connected. You can change them any time.</CardDescription>
          </CardHeader>
          <CardContent className="divide-y">
            <Toggle id="alerts" title={<>Alerts and a weekly summary {data.plan && !data.plan.alerts && <Link to="/app/billing"><Badge variant="secondary" className="ml-1 align-middle">Pro &amp; Max</Badge></Link>}</>}
              checked={alerts && data.plan?.alerts !== false} onChange={setAlerts} disabled={busy === 'save' || data.plan?.alerts === false}>
              A short note in your inbox when jobs wait for your answers, when the bot can't apply until you add something, two days before your
              plan ends, and once a week: what went out, what employers said, and which applications deserve a follow-up.
            </Toggle>
            <Toggle id="track-replies" title={<>Spot employers' replies {data.plan?.replyTracking === 0 && <Link to="/app/billing"><Badge variant="secondary" className="ml-1 align-middle">Pro &amp; Max</Badge></Link>}</>}
              checked={replies && data.plan?.replyTracking !== 0} onChange={setReplies} disabled={busy === 'save' || data.plan?.replyTracking === 0}>
              Every few hours the bot looks at the sender, subject and preview line of new inbox emails, and when one is from a company you applied
              to, marks that application as interview, offer, rejection or reply on your dashboard. It keeps only the subject line and date, and
              never changes or sends any email.{data.plan && data.plan.replyTracking !== 0 && <> On your plan it watches {data.plan.replyTracking == null ? 'all your recent applications' : `your ${data.plan.replyTracking} latest applications`}.</>}
            </Toggle>
          </CardContent>
          <CardFooter className="flex items-center justify-between gap-2 border-t">
            <span className="text-xs text-muted-foreground">{dirty ? 'You have unsaved changes.' : !data.connected && (alerts || replies) ? 'Takes effect once Gmail is connected.' : ''}</span>
            <div className="flex gap-2">
              {dirty && <Button variant="ghost" onClick={() => { setAlerts(data.alerts); setReplies(data.trackReplies) }}>Reset</Button>}
              <Button onClick={save} disabled={!dirty || !!busy}>{busy === 'save' && <Loader2 className="animate-spin" />}Save</Button>
            </div>
          </CardFooter>
        </Card></Rise>
      </Stagger>
    </Page>
  )
}
