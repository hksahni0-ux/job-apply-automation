import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowLeft, ArrowRight, Check, Loader2, Lock, Mail } from 'lucide-react'
import { Robot, Wordmark } from '@/components/brand'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp'
import { getJSON } from '@/lib/api'
import type { Me } from '@/lib/types'

// Only same-site paths may be returned to after sign-in.
function safePath(p: string | null) {
  // same rule as the server (web/src/lib.js): one slash, then no slash, backslash, whitespace or control characters
  return p && /^\/(?![\/\\])[^\s\\\x00-\x1f]*$/.test(p) && p.length < 500 ? p : '/app'
}

export function GoogleLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  )
}

// Google's "Sign in with Google" button: light #FFF / #747775 border / #1F1F1F text; dark #131314 / #8E918F / #E3E3E3.
export function GoogleButton({ href, label = 'Continue with Google' }: { href: string; label?: string }) {
  return (
    <a href={href}
      style={{ fontFamily: "Roboto, 'Helvetica Neue', Arial, sans-serif" }}
      className="flex h-11 w-full items-center justify-center gap-3 rounded-full border border-[#747775] bg-white px-4 text-[15px] font-medium tracking-[0.25px] text-[#1F1F1F] shadow-[0_1px_2px_rgba(60,64,67,.12)] transition-[background-color,box-shadow] outline-none hover:bg-[#F8FAFF] hover:shadow-[0_1px_3px_rgba(60,64,67,.3)] focus-visible:ring-3 focus-visible:ring-ring/50 active:bg-[#EEF2FB] dark:border-[#8E918F] dark:bg-[#131314] dark:text-[#E3E3E3] dark:hover:bg-[#1c1d1f]">
      <GoogleLogo className="size-5" />
      {label}
    </a>
  )
}

async function postJSON(path: string, body: object): Promise<{ ok: boolean; error?: string; next?: string }> {
  try {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) })
    return await res.json()
  } catch {
    return { ok: false, error: 'Network problem — please try again.' }
  }
}

// Cloudflare Turnstile ("are you human"): invisible for most people, a one-click box for the few
// Cloudflare isn't sure about. Loaded only when someone asks for a code.
let turnstileLoader: Promise<any> | null = null // eslint-disable-line @typescript-eslint/no-explicit-any
function loadTurnstile() {
  return (turnstileLoader ||= new Promise((ok, fail) => {
    const s = document.createElement('script')
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    s.async = true
    s.onload = () => ok((window as any).turnstile) // eslint-disable-line @typescript-eslint/no-explicit-any
    s.onerror = () => { turnstileLoader = null; fail(new Error('turnstile')) }
    document.head.appendChild(s)
  }))
}
async function humanToken(siteKey: string, spot: HTMLElement | null): Promise<string> {
  const ts = await loadTurnstile()
  const box = (spot || document.body).appendChild(document.createElement('div'))
  let id: string | undefined
  try {
    return await new Promise<string>((ok, fail) => {
      setTimeout(() => fail(new Error('timeout')), 90000)
      id = ts.render(box, { sitekey: siteKey, appearance: 'interaction-only', callback: ok, 'error-callback': () => fail(new Error('turnstile')), 'timeout-callback': () => fail(new Error('timeout')) })
    })
  } finally {
    try { ts.remove(id) } catch { /* already gone */ }
    box.remove()
  }
}

// Sign in with a 6-digit code sent to the address (also creates the account on first use).
function EmailSignIn({ returnTo, siteKey }: { returnTo: string; siteKey?: string }) {
  const checkSpot = useRef<HTMLDivElement>(null)
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [cooldown, setCooldown] = useState(0)
  useEffect(() => {
    if (!cooldown) return
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000)
    return () => clearTimeout(t)
  }, [cooldown])

  const send = async () => {
    setError('')
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return setError('Enter a valid email address.')
    setBusy(true)
    let turnstile = ''
    if (siteKey) {
      try { turnstile = await humanToken(siteKey, checkSpot.current) } catch {
        setBusy(false)
        return setError("The quick human check couldn't run (an ad or script blocker may be stopping it). Allow it, or sign in with Google.")
      }
    }
    const r = await postJSON('/auth/email/request', { email: email.trim(), turnstile })
    setBusy(false)
    if (!r.ok) return setError(r.error || 'Could not send a code.')
    setStep('code'); setCode(''); setCooldown(60)
  }
  const verify = async (value = code) => {
    if (value.length !== 6) return
    setError(''); setBusy(true)
    const r = await postJSON('/auth/email/verify', { email: email.trim(), code: value, returnTo })
    if (r.ok) { window.location.href = r.next || '/app'; return }
    setBusy(false); setCode(''); setError(r.error || 'Wrong code.')
  }

  return (
    <AnimatePresence mode="wait" initial={false}>
      {step === 'email' ? (
        <motion.form key="email" initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -12 }} transition={{ duration: 0.2 }}
          className="space-y-2.5 text-left" onSubmit={(e) => { e.preventDefault(); send() }}>
          <label htmlFor="email" className="sr-only">Email address</label>
          <Input id="email" type="email" autoComplete="email" inputMode="email" placeholder="you@example.com" value={email}
            onChange={(e) => setEmail(e.target.value)} className="h-11 rounded-full px-4" />
          <Button type="submit" variant="outline" className="h-11 w-full rounded-full" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <Mail />} Email me a sign-in code
          </Button>
          <div ref={checkSpot} className="flex justify-center" />
          {error && <p className="px-1 text-sm text-destructive">{error}</p>}
        </motion.form>
      ) : (
        <motion.div key="code" initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 12 }} transition={{ duration: 0.2 }} className="space-y-4">
          <p className="text-sm text-muted-foreground">We sent a 6-digit code to <span className="font-medium text-foreground">{email.trim()}</span>. It expires in 10 minutes.</p>
          <div className="flex justify-center">
            <InputOTP maxLength={6} value={code} autoFocus disabled={busy} inputMode="numeric" pattern="^[0-9]*$"
              onChange={(v) => { setCode(v); if (v.length === 6) verify(v) }}>
              <InputOTPGroup>{[0, 1, 2, 3, 4, 5].map((i) => <InputOTPSlot key={i} index={i} className="size-11 text-lg" />)}</InputOTPGroup>
            </InputOTP>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <Button className="h-11 w-full rounded-full" disabled={busy || code.length !== 6} onClick={() => verify()}>
            {busy ? <Loader2 className="animate-spin" /> : null} Sign in
          </Button>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <button type="button" className="hover:text-foreground" onClick={() => { setStep('email'); setError('') }}>Use a different email</button>
            <button type="button" className="hover:text-foreground disabled:opacity-50" disabled={cooldown > 0 || busy} onClick={send}>
              {cooldown ? `Resend in ${cooldown}s` : 'Resend code'}
            </button>
          </div>
          <p className="text-xs text-muted-foreground">Can't find it? Check your spam folder.</p>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

// Someone already signed in who lands here (a bookmark, a search result, a "Sign in" link,
// an old tab) is told so, instead of being asked to sign in again.
function SignedIn({ me, returnTo }: { me: Me; returnTo: string }) {
  const [busy, setBusy] = useState(false)
  const switchAccount = () => {
    setBusy(true)
    fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }).finally(() => { window.location.reload() })
  }
  return (
    <div className="mt-8 space-y-3">
      <p className="text-[15px] text-muted-foreground">You're signed in as<span className="block font-medium break-all text-foreground">{me.user.email}</span></p>
      <Button asChild className="h-11 w-full rounded-full"><a href={returnTo}>Open dashboard <ArrowRight /></a></Button>
      <Button asChild variant="outline" className="h-11 w-full rounded-full"><Link to="/">Back to the website</Link></Button>
      <button type="button" onClick={switchAccount} disabled={busy} className="pt-1 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
        {busy ? 'Signing out…' : 'Use a different account'}
      </button>
    </div>
  )
}

export default function Login() {
  const [params] = useSearchParams()
  const returnTo = safePath(params.get('returnTo'))
  const { data: pub } = useQuery({ queryKey: ['public'], queryFn: () => getJSON<{ emailCodes?: boolean; turnstileSiteKey?: string }>('/api/public') })
  const me = useQuery({ queryKey: ['me'], queryFn: () => getJSON<Me>('/api/me'), retry: false })
  useEffect(() => { document.title = 'Sign in — JobBot' }, [])
  return (
    <div className="relative flex min-h-svh flex-col overflow-hidden bg-background px-4">
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,var(--border)_1px,transparent_1px),linear-gradient(to_bottom,var(--border)_1px,transparent_1px)] bg-[size:48px_48px] opacity-70 [mask-image:radial-gradient(ellipse_55%_50%_at_50%_45%,black,transparent)]" />
      <div aria-hidden className="pointer-events-none absolute top-1/2 left-1/2 h-80 w-[min(36rem,90vw)] -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/15 blur-[100px]" />

      <header className="relative mx-auto flex h-16 w-full max-w-5xl items-center">
        <Link to="/" className="flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"><ArrowLeft className="size-4" />Home</Link>
      </header>

      <main className="relative flex flex-1 items-center justify-center pb-16">
        <motion.div className="w-full max-w-[400px]" initial={{ opacity: 0, y: 14, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.5, ease: [0.2, 0.7, 0.2, 1] }}>
          <div className="relative rounded-3xl border bg-card/90 px-6 pt-14 pb-7 text-center shadow-[0_40px_80px_-40px_oklch(0.25_0.08_268/0.5)] backdrop-blur-xl sm:px-9 dark:shadow-[0_40px_80px_-30px_oklch(0_0_0/0.8)]">
            <motion.div className="absolute -top-11 left-1/2 -translate-x-1/2" animate={{ y: [0, -5, 0] }} transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut' }}>
              <div className="rounded-full border bg-card p-2 shadow-sm"><Robot size={68} /></div>
            </motion.div>
            <h1 className="font-heading text-[1.75rem] leading-tight font-bold tracking-[-0.03em]">Welcome to <Wordmark className="text-[1.75rem]" /></h1>
            {me.data ? <SignedIn me={me.data} returnTo={returnTo} />
              : me.isPending ? <div className="mt-8 flex justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
              : (<>
            <p className="mt-2 text-[15px] text-muted-foreground">New here? Signing in creates your account with 10 free applications.</p>

            <div className="mt-8"><GoogleButton href={`/auth/google/start?returnTo=${encodeURIComponent(returnTo)}`} /></div>

            {pub?.emailCodes && (<>
              <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground"><span className="h-px flex-1 bg-border" />or with your email<span className="h-px flex-1 bg-border" /></div>
              <EmailSignIn returnTo={returnTo} siteKey={pub.turnstileSiteKey} />
            </>)}

            <p className="mt-5 flex items-start justify-center gap-1.5 text-left text-xs text-muted-foreground sm:items-center sm:text-center">
              <Lock className="mt-px size-3.5 shrink-0" />{pub?.emailCodes ? 'No password needed. Google shares only your name and email.' : 'We only ask Google for your name and email.'}
            </p>
            </>)}

            <div className="mt-7 border-t pt-5 text-xs text-muted-foreground">
              By continuing you agree to the <a href="/terms" className="font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground">Terms</a> and{' '}
              <a href="/privacy" className="font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground">Privacy policy</a>.
            </div>
          </div>

          <ul className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
            {['10 free applications', 'No card needed', 'Pause any time'].map((t) => (
              <li key={t} className="flex items-center gap-1"><Check className="size-3.5 text-success" />{t}</li>
            ))}
          </ul>
        </motion.div>
      </main>
    </div>
  )
}
