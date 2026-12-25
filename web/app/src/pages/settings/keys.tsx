import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, CircleDashed, ExternalLink, KeyRound, Loader2, ShieldCheck, Trash2 } from 'lucide-react'
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Page, Rise, Stagger, LoadFailed } from '@/components/page'
import { SettingsNav } from '@/components/settings-nav'
import { getJSON, post } from '@/lib/api'
import { cn } from '@/lib/utils'

type Key = { kind: string; label: string; required: boolean; get: string; help: string; saved: boolean }
type Keys = { keys: Key[]; owner: boolean }

function KeyCard({ k }: { k: Key }) {
  const qc = useQueryClient()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState<'' | 'save' | 'remove'>('')
  const send = async (remove: boolean) => {
    setBusy(remove ? 'remove' : 'save')
    const r = await post('/api/keys', remove ? { kind: k.kind, remove: '1' } : { kind: k.kind, key: value.trim() })
    setBusy('')
    if (r.ok) {
      setValue('')
      qc.invalidateQueries({ queryKey: ['keys'] })
      qc.invalidateQueries({ queryKey: ['me'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    }
  }
  return (
    <Card className={cn(k.saved && 'border-success/30')}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="size-4 text-muted-foreground" />{k.label}
          {!k.required && <span className="text-sm font-normal text-muted-foreground">(optional)</span>}
        </CardTitle>
        <CardDescription>{k.help}</CardDescription>
        <CardAction>
          {k.saved
            ? <Badge variant="outline" className="gap-1 border-success/25 bg-success/10 text-success"><CheckCircle2 />Saved</Badge>
            : <Badge variant="outline" className="gap-1 text-muted-foreground"><CircleDashed />Not added yet</Badge>}
        </CardAction>
      </CardHeader>
      <CardContent>
        <form id={`key-${k.kind}`} className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (value.trim()) send(false) }}>
          <Label htmlFor={`in-${k.kind}`}>{k.saved ? 'Replace the key' : 'Your key'}</Label>
          <Input id={`in-${k.kind}`} type="password" autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)}
            placeholder={k.saved ? 'Saved — paste a new one to replace it' : 'Paste the key'} className="font-mono" />
        </form>
      </CardContent>
      <CardFooter className="flex flex-wrap items-center justify-between gap-2 border-t">
        <Button variant="link" className="px-0" asChild><a href={k.get} target="_blank" rel="noopener">Get a key <ExternalLink /></a></Button>
        <div className="flex gap-2">
          {k.saved && (
            <Button variant="ghost" onClick={() => send(true)} disabled={!!busy}>
              {busy === 'remove' ? <Loader2 className="animate-spin" /> : <Trash2 />}Remove
            </Button>
          )}
          <Button type="submit" form={`key-${k.kind}`} disabled={!value.trim() || !!busy}>
            {busy === 'save' && <Loader2 className="animate-spin" />}{busy === 'save' ? 'Testing…' : 'Test and save'}
          </Button>
        </div>
      </CardFooter>
    </Card>
  )
}

export default function KeysPage() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['keys'], queryFn: () => getJSON<Keys>('/api/keys') })
  return (
    <Page>
      <SettingsNav />
      {!data && error ? <LoadFailed retry={() => refetch()} /> : isLoading || !data ? (
        <div className="space-y-4"><Skeleton className="h-16" /><Skeleton className="h-52" /><Skeleton className="h-52" /></div>
      ) : (
        <Stagger className="space-y-6">
          <Rise><Alert>
            <ShieldCheck />
            <AlertTitle>Your own free AI key</AlertTitle>
            <AlertDescription>
              The bot reads job posts, writes your cover letters and fills forms with AI, using your own free key.
              Keys are stored encrypted and used only for your applications.
              {data.owner && ' This is the owner account, so a key here is optional.'}
            </AlertDescription>
          </Alert></Rise>
          {data.keys.map((k) => <Rise key={k.kind}><KeyCard k={k} /></Rise>)}
        </Stagger>
      )}
    </Page>
  )
}
