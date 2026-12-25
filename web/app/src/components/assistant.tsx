// The JobBot assistant: the same features as the PWebsite assistant (Eowyn) — streamed
// answers, dictation with the mic, a hands-free "Talk" mode that reads answers aloud
// sentence by sentence in the most natural voice the device has, suggestions and
// follow-ups, rich answers (bold, links, lists). mode="public" on the website answers
// about JobBot; mode="app" in the dashboard knows the customer's own job search.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUp, AudioLines, Mic, RotateCcw, Square, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

type Msg = { role: 'user' | 'assistant'; content: string; error?: boolean }
type Mode = 'public' | 'app'

const SUGGEST: Record<Mode, string[]> = {
  public: ['How does JobBot apply for me?', 'Which jobs and countries does it cover?', 'How much does it cost?', 'Does it make up answers?', 'What does it do with my Gmail?'],
  app: ['What has JobBot applied to this week?', 'What is waiting on me?', 'Why did some jobs not go through?', 'How do I apply only to certain companies?', 'How is my setup looking?'],
}
const INTRO: Record<Mode, string> = {
  public: "Hi, I'm the JobBot assistant! Ask me how JobBot finds jobs, applies for you, what it costs or how to get started. Try one of these:",
  app: "Hi! I can see your applications, what's waiting on you and your settings. Ask me anything about your job search — try one of these:",
}

// ------------------------------------------------------------------ rich text

// Page names the answer mentions without a link get one (first mention only), so the
// user can always click through. Case-sensitive, longest names first.
const PAGES: Record<Mode, [string, string][]> = {
  public: [['How it works', '/#how'], ['Why JobBot', '/#honest'], ['Privacy policy', '/privacy'], ['Get started', '/login'], ['Features', '/#features'],
    ['Pricing', '/#pricing'], ['FAQ', '/#faq'], ['Sign in', '/login'], ['Terms', '/terms']],
  app: [['Needs your answers', '/app?f=answers'], ['Apply yourself', '/app?f=yourself'], ['Job preferences', '/app/preferences'], ['Plan & billing', '/app/billing'],
    ['Email & alerts', '/app/email'], ['Profile & CV', '/app/profile'], ['Questions page', '/app/answers'], ['Questions', '/app/answers'], ['AI keys', '/app/keys'],
    ['Account', '/app/account'], ['Settings', '/app/account'], ['Dashboard', '/app'], ['Billing', '/app/billing'], ['Preferences', '/app/preferences']],
}
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function autoLink(text: string, mode: Mode) {
  const used = new Set<string>()
  for (const [, href] of text.matchAll(/\]\(([^)\s]+)\)/g)) used.add(href)
  let out = text
  for (const [name, href] of PAGES[mode]) {
    if (used.has(href)) continue
    // only outside existing [..](..) links
    const re = new RegExp(`(\\[[^\\]]*\\]\\([^)]*\\))|(?<![\\w\\[/])(${esc(name)})(?![\\w\\]])`)
    let done = false
    out = out.replace(new RegExp(re.source, 'g'), (m0, link, word) => {
      if (link || done || !word) return m0
      done = true
      return `[${word}](${href})`
    })
    if (done) used.add(href)
  }
  return out
}

let closeChat = () => {}

// Scroll a section into view once it exists (after a page change) and pulse a highlight on it.
function spotlight(id: string) {
  let tries = 0
  const go = () => {
    const el = document.getElementById(id)
    if (!el) { if (tries++ < 40) setTimeout(go, 75); return }
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    // content above may still be loading (charts, cards): settle on the section once it stops moving
    for (const ms of [500, 1000, 1600]) setTimeout(() => { const t = el.getBoundingClientRect().top; if (t > 120 || t < 0) el.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, ms)
    el.classList.remove('jb-spotlight')
    void el.offsetWidth
    el.classList.add('jb-spotlight')
    setTimeout(() => el.classList.remove('jb-spotlight'), 2200)
  }
  setTimeout(go, 60)
}
let goTo: (href: string) => void = () => {}

function ChatLink({ href, children }: { href: string; children: ReactNode }) {
  const internal = href.startsWith('/') && !href.startsWith('//') && !/^\/(privacy|terms)\b/.test(href)
  const external = /^https?:/.test(href)
  return (
    <a href={href} target={external ? '_blank' : undefined} rel={external ? 'noreferrer' : undefined}
      onClick={(e) => { if (internal) { e.preventDefault(); closeChat(); goTo(href) } }}
      className="font-medium text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary">{children}</a>
  )
}

// Minimal, safe markdown: **bold**, [links](url), bare links and emails, "- " lists. No raw HTML.
function inline(text: string, key: string) {
  const parts: ReactNode[] = []
  const re = /\*\*(.+?)\*\*|\[([^\]]+)\]\(((?:https?:\/\/|mailto:|\/)[^)\s]*)\)|(https?:\/\/[^\s)<>]+[^\s)<>.,;:!?'"])|([\w.+-]+@[\w-]+\.[\w.-]*\w)/g
  let last = 0, m: RegExpExecArray | null, i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index))
    if (m[1]) parts.push(<strong key={`${key}-${i++}`} className="font-semibold">{inline(m[1], `${key}-b${i}`)}</strong>)
    else {
      const href = m[3] || m[4] || `mailto:${m[5]}`
      parts.push(<ChatLink key={`${key}-${i++}`} href={href}>{m[2] || m[4] || m[5]}</ChatLink>)
    }
    last = re.lastIndex
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

function Rich({ text: raw, mode }: { text: string; mode: Mode }) {
  const text = autoLink(raw, mode)
  const blocks: ({ type: 'ul'; items: string[] } | { type: 'p'; text: string })[] = []
  let list: { type: 'ul'; items: string[] } | null = null
  text.split('\n').forEach((line) => {
    const b = line.match(/^\s*[-*•]\s+(.*)/)
    if (b) {
      if (!list) blocks.push((list = { type: 'ul', items: [] }))
      list.items.push(b[1])
    } else {
      list = null
      if (line.trim()) blocks.push({ type: 'p', text: line })
    }
  })
  return (
    <>{blocks.map((b, k) => b.type === 'ul'
      ? <ul key={k} className="my-1 list-disc space-y-1 pl-5">{b.items.map((t, j) => <li key={j}>{inline(t, `${k}-${j}`)}</li>)}</ul>
      : <p key={k} className="[&+p]:mt-2">{inline(b.text, String(k))}</p>)}</>
  )
}

// ------------------------------------------------------------------ speech

/* eslint-disable @typescript-eslint/no-explicit-any */
const SR = (): any => (typeof window !== 'undefined' ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition : null)
// Android's recogniser can't listen continuously: each session ends at the first pause (with a beep).
const ANDROID = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)

// Dictation into the text box: keeps listening through short pauses, stops after SILENCE_MS or a tap.
const SILENCE_MS = 10000
function useDictation(onText: (t: string) => void) {
  const [listening, setListening] = useState(false)
  const [supported, setSupported] = useState(false)
  const s = useRef<{ rec: any; active: boolean; text: string; timer: number }>({ rec: null, active: false, text: '', timer: 0 })
  const stop = () => {
    const st = s.current
    st.active = false
    clearTimeout(st.timer)
    try { st.rec?.stop() } catch { /* already stopped */ }
    setListening(false)
  }
  useEffect(() => { setSupported(!!SR()); return () => stop() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const arm = () => { clearTimeout(s.current.timer); s.current.timer = window.setTimeout(stop, SILENCE_MS) }
  const join = (a: string, b: string) => [a.trim(), b.trim()].filter(Boolean).join(' ')
  const run = () => {
    const Rec = SR()
    const st = s.current
    const r = new Rec()
    r.lang = navigator.language || 'en-GB'
    r.interimResults = true
    r.continuous = !ANDROID
    let session = ''
    r.onresult = (e: any) => { session = [...e.results].map((x: any) => x[0].transcript).join(''); onText(join(st.text, session)); arm() }
    r.onerror = (e: any) => { if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(e.error)) stop() }
    r.onend = () => {
      st.text = join(st.text, session)
      if (ANDROID) return stop()
      if (st.active && st.rec === r) { try { r.start(); session = '' } catch { stop() } }
    }
    st.rec = r
    r.start()
  }
  const toggle = (base: string) => {
    if (s.current.active) return stop()
    if (!SR()) return
    Object.assign(s.current, { active: true, text: base })
    try { run(); setListening(true); arm() } catch { stop() }
  }
  return { supported, listening, toggle, stop }
}

// Text as it should be read aloud: no markdown, links read as their words.
const speakable = (t: string) => t.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/https?:\/\/\S+/g, '').replace(/[*_#`>]+/g, '').replace(/\s+/g, ' ').trim()

// The most natural female English voice on this device: Microsoft's neural voices, then Apple's
// Premium/Enhanced, then Google's network voices, then standard ones; Irish, then British accents first.
const FEMALE = /Emily|Sonia|Libby|Maisie|Hollie|Bella|Abbi|Olivia|Ava|Jenny|Aria|Michelle|Natasha|Clara|Moira|Serena|Kate|Stephanie|Martha|Fiona|Tessa|Karen|Samantha|Zoe|Allison|Susan|Female|gba|gbc|gbg|sfg|tpc|tpf|iob|ioc/i
const MALE = /\b(Connor|Ryan|Thomas|Alfie|Elliot|Ethan|Noah|Oliver|Guy|Andrew|Brian|Christopher|Eric|Daniel|Arthur|Fred|David|Mark|George|Male)\b|-(gbb|gbd|iol|iom)-/i
let bestVoice: SpeechSynthesisVoice | null = null
function pickVoice() {
  if (bestVoice) return bestVoice
  const vs = (window.speechSynthesis?.getVoices() || []).filter((v) => /^en[-_]/i.test(v.lang) && !MALE.test(`${v.name} ${v.voiceURI}`))
  const lang = (v: SpeechSynthesisVoice) => v.lang.replace('_', '-').toLowerCase()
  const id = (v: SpeechSynthesisVoice) => `${v.name} ${v.voiceURI}`
  const rank = (v: SpeechSynthesisVoice) => {
    const female = FEMALE.test(id(v)) ? 0 : 1
    const accent = lang(v) === 'en-ie' ? 0 : lang(v) === 'en-gb' ? 1 : 2
    let tier = 4
    if (/Online \(Natural\)|Neural/i.test(id(v))) tier = 0
    else if (/Premium|Enhanced/i.test(id(v))) tier = 1
    else if (/network/i.test(id(v))) tier = 2
    else if (/Google UK English Female/i.test(v.name)) tier = 3
    return tier * 100 + female * 10 + accent
  }
  const best = vs.sort((a, b) => rank(a) - rank(b))[0] || null
  if (vs.length) bestVoice = best
  return best
}
if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.addEventListener?.('voiceschanged', () => { bestVoice = null })

// Hands-free conversation: listen until a short pause, ask, read the answer aloud sentence by
// sentence as it arrives, then listen again. Tap to interrupt; End to stop.
const VOICE_PAUSE_MS = 1600
type VoiceState = 'off' | 'listening' | 'thinking' | 'speaking' | 'waiting'
function useVoiceChat(ask: (q: string, onText: (full: string) => void) => Promise<string>) {
  const [state, setState] = useState<VoiceState>('off')
  const [heard, setHeard] = useState('')
  const [supported, setSupported] = useState(false)
  const v = useRef({ on: false, rec: null as any, timer: 0, queue: 0, said: 0, done: false })
  useEffect(() => {
    setSupported(!!SR() && !!window.speechSynthesis)
    window.speechSynthesis?.getVoices()
    return () => end()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const afterSpeaking = () => { if (v.current.on) listen() }
  const say = (text: string, last = false) => {
    const t = speakable(text)
    if (!t) { if (last) afterSpeaking(); return }
    const u = new SpeechSynthesisUtterance(t)
    const voice = pickVoice()
    if (voice) u.voice = voice
    u.lang = voice?.lang || 'en-IE'
    u.rate = /Online \(Natural\)|Neural/i.test(voice?.name || '') ? 0.95 : 0.9
    v.current.queue++
    u.onend = u.onerror = () => { v.current.queue--; if (v.current.queue === 0 && v.current.done) afterSpeaking() }
    setState('speaking')
    try { window.speechSynthesis.speak(u) } catch { v.current.queue--; if (last) afterSpeaking() }
  }
  const send = async (text: string) => {
    const st = v.current
    setState('thinking')
    Object.assign(st, { said: 0, done: false, queue: 0 })
    const onText = (full: string) => {
      if (!st.on) return
      for (;;) {
        const m = full.slice(st.said).match(/^[\s\S]*?([.!?:]\s+|\n+)/)
        if (!m) break
        st.said += m[0].length
        say(m[0])
      }
    }
    const full = await ask(text, onText)
    if (!st.on) return
    st.done = true
    const parts = (full || '').slice(st.said).split(/(?<=[.!?:])\s+|\n+/).filter((x) => speakable(x))
    parts.forEach((x, i) => say(x, i === parts.length - 1))
    if (!parts.length && st.queue === 0) afterSpeaking()
  }
  const listen = () => {
    const st = v.current
    if (!st.on) return
    const Rec = SR()
    const r = new Rec()
    r.lang = navigator.language || 'en-GB'
    r.interimResults = true
    r.continuous = !ANDROID
    let text = ''
    let sent = false
    const take = () => {
      if (sent || st.rec !== r || !text.trim()) return false
      sent = true
      clearTimeout(st.timer)
      st.rec = null
      r.onend = null
      try { r.stop() } catch { /* already ended */ }
      send(text)
      return true
    }
    r.onresult = (e: any) => {
      text = [...e.results].map((x: any) => x[0].transcript).join('')
      setHeard(text)
      clearTimeout(st.timer)
      if (!ANDROID) st.timer = window.setTimeout(take, VOICE_PAUSE_MS)
    }
    r.onerror = (e: any) => { if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(e.error)) end() }
    r.onend = () => {
      if (!st.on || st.rec !== r) return
      if (take()) return
      if (ANDROID) { st.rec = null; setState('waiting') } else listen()
    }
    st.rec = r
    setHeard('')
    setState('listening')
    try { r.start() } catch { end() }
  }
  const start = () => {
    v.current.on = true
    try { window.speechSynthesis?.speak(new SpeechSynthesisUtterance('')) } catch { /* unlocks speech on Safari */ }
    listen()
  }
  const interrupt = () => { window.speechSynthesis?.cancel(); v.current.queue = 0; v.current.done = false; listen() }
  function end() {
    const st = v.current
    st.on = false
    clearTimeout(st.timer)
    if (st.rec) { st.rec.onend = null; try { st.rec.stop() } catch { /* stopped */ } }
    st.rec = null
    window.speechSynthesis?.cancel()
    setState('off')
    setHeard('')
  }
  return { supported, state, heard, start, end, interrupt, listenAgain: listen }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// The robot avatar: a soft pulse ring while it speaks or listens.
function Avatar({ live = false, size = 'size-9' }: { live?: boolean; size?: string }) {
  return (
    <span className={cn('relative grid shrink-0 place-items-center', size)} aria-hidden>
      {live && <span className="absolute inset-0 animate-ping rounded-full bg-primary/30" />}
      <motion.img src="/brand/mascot-64.png" alt="" className="relative size-full"
        animate={live ? { y: [0, -2, 0], rotate: [0, -3, 0, 3, 0] } : { y: 0, rotate: 0 }}
        transition={live ? { duration: 1.2, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.2 }} />
    </span>
  )
}

// ------------------------------------------------------------------ the panel

export function Assistant({ mode, open, onOpenChange }: { mode: Mode; open: boolean; onOpenChange: (o: boolean) => void }) {
  const key = `jb-chat-${mode}`
  const [msgs, setMsgs] = useState<Msg[]>(() => { try { return JSON.parse(sessionStorage.getItem(key) || '[]') } catch { return [] } })
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const navigate = useNavigate()
  closeChat = () => onOpenChange(false)
  // A link opens exactly what it names: the chat tucks away (the conversation is kept),
  // the page goes there, and the target section scrolls under the top bar and glows.
  goTo = (href) => {
    const [pathAndQuery, hash] = href.split('#')
    const path = pathAndQuery.split('?')[0] || '/'
    const target = hash || (/[?&]f=/.test(pathAndQuery) ? 'applications' : '')
    const here = window.location.pathname + window.location.search
    if (pathAndQuery && pathAndQuery !== here && !(path === '/' && window.location.pathname === '/' && !pathAndQuery.includes('?'))) navigate(pathAndQuery)
    if (target) spotlight(target)
    else window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const mic = useDictation((t) => setInput(t.slice(0, 700)))
  const voice = useVoiceChat((q, onText) => ask(q, onText))
  const asked = new Set(msgs.filter((m) => m.role === 'user').map((m) => m.content))
  const remaining = SUGGEST[mode].filter((s) => !asked.has(s))

  useEffect(() => { try { sessionStorage.setItem(key, JSON.stringify(msgs.filter((m) => !m.error && m.content).slice(-24))) } catch { /* private mode */ } }, [msgs, key])
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' }) }, [msgs, open])
  useEffect(() => {
    if (open) setTimeout(() => field.current?.focus(), 250)
    else { mic.stop(); voice.end() }
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onOpenChange(false) }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  async function ask(text: string, onText?: (full: string) => void): Promise<string> {
    const q = text.trim()
    if (!q || busy) return ''
    mic.stop()
    const history: Msg[] = [...msgs.filter((m) => !m.error && m.content), { role: 'user', content: q }]
    setMsgs([...history, { role: 'assistant', content: '' }])
    setInput(''); setBusy(true)
    const set = (content: string, error = false) => setMsgs([...history, { role: 'assistant', content, error }])
    const ctl = new AbortController(); abort.current = ctl
    try {
      const res = await fetch(mode === 'public' ? '/api/chat/public' : '/api/chat', {
        method: 'POST', signal: ctl.signal, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: history.map(({ role, content }) => ({ role, content })) }),
      })
      if (!res.ok || !res.body || res.headers.get('Content-Type')?.includes('json')) {
        const j = await res.json().catch(() => ({}))
        const msg = j.needsKey ? `${j.error} [Open AI keys](/app/keys)` : j.error || "Sorry, I couldn't answer that just now. Please try again."
        set(msg, !j.needsKey)
        return msg
      }
      const reader = res.body.getReader(); const dec = new TextDecoder(); let out = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        out += dec.decode(value, { stream: true })
        set(out); onText?.(out)
      }
      if (!out.trim()) { out = "Sorry, I didn't get an answer that time. Please try again."; set(out, true) }
      return out
    } catch (e) {
      if ((e as Error).name === 'AbortError') { set('Stopped.', true); return '' }
      const msg = "Sorry, I couldn't connect. Please try again."
      set(msg, true)
      return msg
    } finally {
      setBusy(false); abort.current = null
    }
  }
  const reset = () => { abort.current?.abort(); setMsgs([]); setInput(''); field.current?.focus() }

  return (
    <>
      <AnimatePresence>
        {!open && (
          <motion.button key="fab" initial={{ opacity: 0, y: 16, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1, transition: { delay: 0.6 } }}
            exit={{ opacity: 0, y: 16, scale: 0.9, transition: { duration: 0.15 } }} onClick={() => onOpenChange(true)} aria-label="Ask JobBot"
            whileHover={{ scale: 1.06 }} whileTap={{ scale: 0.95 }}
            className="group fixed right-4 bottom-4 z-[60] grid size-14 place-items-center rounded-full bg-primary shadow-[0_14px_40px_-10px_oklch(0.45_0.2_267/0.75)] sm:right-6 sm:bottom-6">
            <span className="absolute inset-0 animate-ping rounded-full bg-primary/40 [animation-duration:3s]" aria-hidden />
            <span className="relative grid size-11 place-items-center rounded-full bg-white/95"><img src="/brand/head-64.png" alt="" className="size-8" /></span>
            <span className="absolute top-0.5 right-0.5 size-3 rounded-full bg-success ring-2 ring-primary" aria-hidden />
            <span className="pointer-events-none absolute right-full mr-3 rounded-full bg-foreground px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-background opacity-0 shadow-md transition-all duration-200 group-hover:opacity-100 group-hover:-translate-x-0.5 group-focus-visible:opacity-100">
              Ask JobBot
            </span>
          </motion.button>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {open && (
          <motion.section key="panel" role="dialog" aria-label="JobBot assistant"
            initial={{ opacity: 0, y: 24, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 24, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 320, damping: 30 }}
            className="fixed inset-x-3 bottom-3 z-[65] flex max-h-[min(640px,calc(100svh-1.5rem))] flex-col overflow-hidden rounded-3xl border bg-card shadow-[0_30px_80px_-30px_oklch(0.25_0.08_268/0.6)] sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-[400px]">
            <header className="flex items-center gap-2 border-b bg-gradient-to-r from-primary/[0.07] to-transparent px-4 py-3">
              <Avatar live={voice.state === 'speaking'} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-heading leading-tight font-semibold">JobBot</p>
                <p className="truncate text-xs text-muted-foreground">{mode === 'app' ? 'Your job-search assistant' : 'AI assistant'}</p>
              </div>
              {voice.supported && voice.state === 'off' && (
                <Button variant="ghost" size="sm" onClick={() => { mic.stop(); voice.start() }} disabled={busy} className="gap-1.5 rounded-full px-2.5 text-primary" aria-label="Talk to JobBot by voice" title="Talk to JobBot">
                  <AudioLines className="size-4" />Talk
                </Button>
              )}
              {msgs.length > 0 && voice.state === 'off' && (
                <Button variant="ghost" size="sm" onClick={reset} disabled={busy} className="gap-1.5 rounded-full px-2.5" aria-label="Start a new chat"><RotateCcw className="size-3.5" />New</Button>
              )}
              <Button variant="ghost" size="icon" className="size-8 rounded-full" onClick={() => onOpenChange(false)} aria-label="Close the assistant"><X className="size-4" /></Button>
            </header>

            <div ref={scroller} className="flex-1 space-y-3 overflow-y-auto px-4 py-4 text-[14.5px] leading-relaxed" aria-live="polite">
              {msgs.length === 0 && (
                <div className="flex gap-2">
                  <img src="/brand/head-64.png" alt="" className="mt-0.5 size-7 shrink-0" />
                  <div className="min-w-0">
                    <p className="rounded-2xl rounded-bl-md bg-muted px-3.5 py-2.5">{INTRO[mode]}</p>
                    <div className="mt-3 flex flex-col gap-2">
                      {SUGGEST[mode].slice(0, 4).map((s) => (
                        <button key={s} onClick={() => ask(s)} className="rounded-2xl border bg-background px-3.5 py-2.5 text-left text-sm text-foreground/80 transition hover:border-primary/40 hover:bg-primary/5 hover:text-foreground">{s}</button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
              {msgs.map((m, i) => m.role === 'user' ? (
                <p key={i} className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-primary-foreground">{m.content}</p>
              ) : (
                <div key={i} className="flex gap-2">
                  <img src="/brand/head-64.png" alt="" className="mt-0.5 size-7 shrink-0" />
                  <div className={cn('max-w-[88%] min-w-0 rounded-2xl rounded-bl-md bg-muted px-3.5 py-2.5', m.error && 'border border-destructive/25 bg-destructive/5 text-destructive')}>
                    {m.content ? <Rich text={m.content} mode={mode} /> : (
                      <span className="flex gap-1 py-1.5" aria-label="Thinking">{[0, 1, 2].map((d) => <span key={d} className="size-1.5 animate-bounce rounded-full bg-muted-foreground/50" style={{ animationDelay: `${d * 0.15}s` }} />)}</span>
                    )}
                  </div>
                </div>
              ))}
              {msgs.length > 0 && !busy && remaining.length > 0 && (
                <div className="pt-1 pl-9">
                  <p className="mb-2 text-xs text-muted-foreground">You could also ask:</p>
                  <div className="flex flex-wrap gap-2">
                    {remaining.map((s) => <button key={s} onClick={() => ask(s)} className="rounded-full border bg-background px-3 py-1.5 text-left text-[13px] text-foreground/75 transition hover:border-primary/40 hover:text-foreground">{s}</button>)}
                  </div>
                </div>
              )}
            </div>

            {voice.state !== 'off' ? (
              <div className="flex items-center gap-3 border-t p-3">
                <button onClick={voice.state === 'speaking' ? voice.interrupt : voice.state === 'waiting' ? voice.listenAgain : undefined}
                  className="relative grid size-12 shrink-0 place-items-center" aria-label={voice.state === 'speaking' ? 'Interrupt and speak' : voice.state}>
                  <span className={cn('absolute inset-0 rounded-full opacity-30', voice.state === 'thinking' ? 'animate-pulse' : 'animate-ping', voice.state === 'listening' ? 'bg-red-500' : 'bg-primary')} />
                  <span className={cn('relative grid size-9 place-items-center rounded-full text-white', voice.state === 'listening' ? 'bg-red-500' : 'bg-primary')}>
                    {voice.state === 'listening' ? <Mic className="size-4" /> : <AudioLines className="size-4" />}
                  </span>
                </button>
                <div className="min-w-0 flex-1" aria-live="polite">
                  <p className="text-sm font-medium">{voice.state === 'listening' ? 'Listening…' : voice.state === 'waiting' ? 'Tap the dot to speak' : voice.state === 'thinking' ? 'Thinking…' : 'JobBot is speaking · tap to interrupt'}</p>
                  <p className="truncate text-xs text-muted-foreground">{voice.state === 'listening' ? voice.heard || (mode === 'app' ? 'Go ahead — ask about your job search.' : 'Go ahead — ask me anything about JobBot.') : voice.state === 'waiting' ? "I didn't catch anything that time." : voice.heard}</p>
                </div>
                <Button variant="secondary" size="sm" className="rounded-full" onClick={voice.end}>End</Button>
              </div>
            ) : (
              <form onSubmit={(e) => { e.preventDefault(); ask(input) }} className="border-t p-3">
                <div className="flex items-end gap-2">
                  <div className="relative flex-1">
                    <textarea ref={field} value={input} rows={1} aria-label="Your question" placeholder={mic.listening ? 'Listening…' : 'Ask a question…'}
                      onChange={(e) => setInput(e.target.value.slice(0, 700))}
                      onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input) } }}
                      className={cn('block max-h-28 min-h-11 w-full resize-none rounded-2xl border bg-background py-2.5 pl-3.5 text-[15px] outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-primary/50 focus:ring-3 focus:ring-primary/15',
                        mic.supported ? 'pr-11' : 'pr-3.5', mic.listening && 'border-red-400')} />
                    {mic.supported && (
                      <button type="button" onClick={() => mic.toggle(input)} disabled={busy} aria-label={mic.listening ? 'Stop dictation' : 'Speak your question'} aria-pressed={mic.listening} title={mic.listening ? 'Stop' : 'Speak'}
                        className={cn('absolute right-1.5 bottom-1.5 grid size-8 place-items-center rounded-full transition disabled:opacity-40',
                          mic.listening ? 'bg-red-500 text-white shadow-[0_0_0_4px_rgba(239,68,68,0.18)]' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}>
                        {mic.listening && <span className="absolute inset-0 animate-ping rounded-full bg-red-500 opacity-40" aria-hidden />}
                        <Mic className="relative size-4" />
                      </button>
                    )}
                  </div>
                  {busy
                    ? <Button type="button" size="icon" variant="outline" className="size-11 shrink-0 rounded-full" onClick={() => abort.current?.abort()} aria-label="Stop"><Square className="size-4" /></Button>
                    : <Button type="submit" size="icon" className="size-11 shrink-0 rounded-full" disabled={!input.trim()} aria-label="Send" title="Send"><ArrowUp className="size-5" /></Button>}
                </div>
                <p className="mt-2 px-1 text-[11px] text-muted-foreground">AI can make mistakes; check anything important. <a href="/privacy" className="underline underline-offset-2">Privacy</a></p>
              </form>
            )}
          </motion.section>
        )}
      </AnimatePresence>
    </>
  )
}
