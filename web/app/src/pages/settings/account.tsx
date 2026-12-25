import { useRef, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, Camera, Loader2, LogOut, Trash2, TriangleAlert } from 'lucide-react'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog'
import { Page, Rise, Stagger } from '@/components/page'
import { SettingsNav } from '@/components/settings-nav'
import { initials } from '@/components/app-shell'
import { post } from '@/lib/api'
import type { Me } from '@/lib/types'
import { cn } from '@/lib/utils'

// Crop to the centre square and shrink to 320px JPEG before upload (keeps photos well under the 1 MB limit).
async function squareJpeg(file: File): Promise<File> {
  try {
    const img = await createImageBitmap(file)
    const side = Math.min(img.width, img.height), out = 320
    const c = Object.assign(document.createElement('canvas'), { width: out, height: out })
    c.getContext('2d')!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, out, out)
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.88))
    return blob ? new File([blob], 'photo.jpg', { type: 'image/jpeg' }) : file
  } catch {
    return file
  }
}

function signOut() {
  fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }).finally(() => { window.location.href = '/' })
}

export default function Account() {
  const me = useOutletContext<Me>()
  const qc = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<'' | 'upload' | 'remove' | 'delete'>('')
  const [confirm, setConfirm] = useState('')
  const name = me.user.name || me.user.email
  const owner = me.user.plan === 'owner'

  const refresh = () => { qc.invalidateQueries({ queryKey: ['me'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }) }

  const upload = async (f?: File) => {
    if (!f) return
    setBusy('upload')
    const fd = new FormData()
    fd.append('photo', await squareJpeg(f))
    const r = await post('/api/account/photo', fd)
    setBusy('')
    if (fileRef.current) fileRef.current.value = ''
    if (r.ok) refresh()
  }
  const removePhoto = async () => {
    setBusy('remove')
    const r = await post('/api/account/photo/delete')
    setBusy('')
    if (r.ok) refresh()
  }
  const deleteAccount = async () => {
    setBusy('delete')
    await post('/api/delete', { confirm: confirm.trim() })  // on success the response redirects to "/"
    setBusy('')
  }

  return (
    <Page>
      <SettingsNav />
      <Stagger className="space-y-6">
        <Rise><Card>
          <CardHeader>
            <CardTitle>Profile photo</CardTitle>
            <CardDescription>A square crop of your photo is shown in the menu. JPG, PNG or WebP.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-5">
            <button type="button" onClick={() => fileRef.current?.click()} disabled={!!busy}
              className="group relative rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50" aria-label="Change photo">
              <Avatar className="size-20 ring-1 ring-border">
                {me.user.photo && <AvatarImage src={me.user.photo} alt="" className="object-cover" />}
                <AvatarFallback className="bg-primary/12 text-xl font-semibold text-primary">{initials(name)}</AvatarFallback>
              </Avatar>
              <span className="absolute inset-0 grid place-items-center rounded-full bg-foreground/45 text-background opacity-0 transition-opacity group-hover:opacity-100">
                {busy === 'upload' ? <Loader2 className="size-5 animate-spin" /> : <Camera className="size-5" />}
              </span>
            </button>
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={!!busy}>
                  {busy === 'upload' ? <Loader2 className="animate-spin" /> : <Camera />}{me.user.photo ? 'Change photo' : 'Upload photo'}
                </Button>
                {me.user.photo && (
                  <Button variant="ghost" onClick={removePhoto} disabled={!!busy}>
                    {busy === 'remove' ? <Loader2 className="animate-spin" /> : <Trash2 />}Remove
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">Up to 1 MB. Large photos are cropped and resized in your browser first.</p>
            </div>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => upload(e.target.files?.[0])} />
          </CardContent>
        </Card></Rise>

        <Rise><Card>
          <CardHeader>
            <CardTitle>Signed in as</CardTitle>
            <CardDescription>Your contact details for applications are on <Link to="/app/profile" className="font-medium text-foreground underline-offset-4 hover:underline">Profile &amp; CV</Link>.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-3">
              <Avatar className="size-10">
                {me.user.photo && <AvatarImage src={me.user.photo} alt="" className="object-cover" />}
                <AvatarFallback className="bg-primary/12 text-sm font-semibold text-primary">{initials(name)}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{name}</div>
                <div className="truncate text-sm text-muted-foreground">{me.user.email}</div>
              </div>
              <Badge variant="outline" className={cn('gap-1.5', me.plan.active ? 'border-success/25 bg-success/10 text-success' : 'border-destructive/25 bg-destructive/10 text-destructive')}>
                <span className={cn('size-1.5 rounded-full', me.plan.active ? 'bg-success' : 'bg-destructive')} />{me.plan.text}
              </Badge>
            </div>
          </CardContent>
          <CardFooter className="flex flex-wrap justify-between gap-2 border-t">
            <Button variant="ghost" asChild><Link to="/app/billing">Plan &amp; billing <ArrowUpRight /></Link></Button>
            <Button variant="outline" onClick={signOut}><LogOut /> Sign out</Button>
          </CardFooter>
        </Card></Rise>

        <Rise><Card className="border-destructive/30">
          <CardHeader>
            <CardTitle className="text-destructive">Delete account</CardTitle>
            <CardDescription>Removes your CV, answers, keys, history and account. This cannot be undone.</CardDescription>
          </CardHeader>
          <CardFooter className="border-t border-destructive/20 bg-destructive/[0.03]">
            {owner ? (
              <p className="text-sm text-muted-foreground">The owner account cannot be deleted here.</p>
            ) : (
              <Dialog onOpenChange={(o) => !o && setConfirm('')}>
                <DialogTrigger asChild><Button variant="destructive"><Trash2 /> Delete my account</Button></DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle className="flex items-center gap-2"><TriangleAlert className="size-5 text-destructive" /> Delete your account?</DialogTitle>
                    <DialogDescription>
                      Your CV, answers, AI keys, application history and account are deleted for good. JobBot stops applying straight away.
                    </DialogDescription>
                  </DialogHeader>
                  <form id="delete-account" className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (confirm.trim() === 'DELETE') deleteAccount() }}>
                    <Label htmlFor="confirm-delete">Type <span className="font-mono font-semibold">DELETE</span> to confirm</Label>
                    <Input id="confirm-delete" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="DELETE" autoComplete="off" autoFocus />
                  </form>
                  <DialogFooter>
                    <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
                    <Button type="submit" form="delete-account" className="bg-destructive text-white hover:bg-destructive/90"
                      disabled={confirm.trim() !== 'DELETE' || busy === 'delete'}>
                      {busy === 'delete' ? <Loader2 className="animate-spin" /> : <Trash2 />} Delete everything
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            )}
          </CardFooter>
        </Card></Rise>
      </Stagger>
    </Page>
  )
}
