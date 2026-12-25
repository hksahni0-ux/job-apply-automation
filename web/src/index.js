// The Cloudflare Worker: the JSON API for the React app (api.js), Google sign-in,
// the Gmail connection callback, the Privacy and Terms pages, and the hourly
// cron that starts the bot. Every other path is the React app (web/app, built
// into ./dist and served as static files; see wrangler.toml [assets]).
import { esc, html, redirect } from './lib.js';
import { currentUser, renewSession, signOut, googleStart, googleCallback, emailRequestCode, emailVerifyCode, emailCodesEnabled } from './auth.js';
import * as app from './app.js';
import * as scheduler from './scheduler.js';
import * as api from './api.js';

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (err) {
      console.error(err.stack || err);
      const url = new URL(request.url);
      return url.pathname.startsWith('/api/')
        ? new Response(JSON.stringify({ ok: false, message: 'Something went wrong on our side. Please try again in a moment.' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
        : html('<p>Something went wrong on our side. Please try again in a moment.</p>', 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(scheduler.onCron(env));
  },
};

// Largest request body accepted per path, checked from Content-Length before anything is
// read (the handlers check the file itself again). Everything else: 256 KB.
const MAX_BODY = [[/^\/api\/(profile\/cv|billing)$/, 4 * 1024 * 1024], [/^\/api\/account\/photo$/, 1.5 * 1024 * 1024],
                  [/^\/api\/chat(\/public)?$/, 64 * 1024]];
const DEFAULT_MAX_BODY = 256 * 1024;

// Costly or sensitive actions get the tighter limit (RL_STRICT).
const STRICT = /^\/(auth\/email\/(request|verify)|api\/(keys|profile\/cv|account\/photo|billing|delete|chat(\/public)?|admin\/payment))$/;

async function route(request, env) {
  const url = new URL(request.url);
  // The public address is CANONICAL_URL (jobbotapp.pages.dev, which reaches this Worker
  // through a service binding); visits to this Worker's own workers.dev address move there.
  if (env.CANONICAL_URL && url.hostname.endsWith('.workers.dev')) {
    const to = new URL(env.CANONICAL_URL);
    if (url.hostname !== to.hostname) return Response.redirect(`${to.origin}${url.pathname}${url.search}`, 301);
  }
  const key = `${request.method} ${url.pathname.replace(/\/+$/, '') || '/'}`;
  // Posts only from this site (session cookies are SameSite=Lax as well).
  if (request.method === 'POST') {
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return html('Forbidden', 403);
  }
  // Rate limits per network address (wrangler.toml [[ratelimits]]); a burst gets 429.
  if (/^\/(api|auth)\//.test(url.pathname) || url.pathname === '/app/email/callback') {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const strict = request.method === 'POST' && STRICT.test(url.pathname) || ['GET /auth/google/start', 'GET /api/email/connect', 'GET /api/applications.csv'].includes(key);
    const limiter = strict ? env.RL_STRICT : env.RL_API;
    if (limiter && !(await limiter.limit({ key: strict ? `${url.pathname}:${ip}` : ip })).success) {
      return new Response(JSON.stringify({ ok: false, message: 'Too many requests — please wait a minute and try again.' }),
                          { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '60' } });
    }
  }
  if (request.method === 'POST') {
    const max = (MAX_BODY.find(([re]) => re.test(url.pathname)) || [null, DEFAULT_MAX_BODY])[1];
    const len = Number(request.headers.get('Content-Length') || 0);
    if (!request.headers.get('Content-Length') && request.body && !/^\/auth\/logout$/.test(url.pathname)) {
      return new Response(JSON.stringify({ ok: false, message: 'Please try again (the upload size was missing).' }), { status: 411, headers: { 'Content-Type': 'application/json' } });
    }
    if (len > max) {
      return new Response(JSON.stringify({ ok: false, message: `That's too large — the limit here is ${max >= 1024 * 1024 ? `${Math.round(max / 1024 / 1024 * 10) / 10} MB` : `${Math.round(max / 1024)} KB`}.` }),
                          { status: 413, headers: { 'Content-Type': 'application/json' } });
    }
  }
  if (url.pathname.startsWith('/api/')) {
    const user = await currentUser(request, env);
    const res = await api.handle(request, env, user);
    // Every page asks /api/me when it opens: that visit keeps the session alive.
    return user && key === 'GET /api/me' ? renewSession(request, env, res) : res;
  }
  if (key === 'GET /app/email/callback') {
    const user = await currentUser(request, env);
    return user ? app.gmailCallback(request, env, user) : redirect('/login');
  }
  if (key === 'GET /privacy') return doc(env, 'Privacy policy', privacy(env));
  if (key === 'GET /terms') return doc(env, 'Terms of service', terms(env));
  if (key === 'GET /auth/google/start') return googleStart(request, env);
  if (key === 'GET /auth/google/callback') return googleCallback(request, env);
  if (key === 'POST /auth/email/request') return emailRequestCode(request, env);
  if (key === 'POST /auth/email/verify') return emailVerifyCode(request, env);
  if (key === 'POST /auth/logout') return signOut(request, env);
  return env.ASSETS ? env.ASSETS.fetch(request) : html('Not found', 404);
}

// A plain, readable page for the legal documents (server-rendered so they work
// without JavaScript and for Google's review).
function doc(env, title, body) {
  return html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(env.APP_NAME)}</title><link rel="icon" type="image/png" href="/brand/head-64.png">
<meta name="google-site-verification" content="${esc(env.GOOGLE_SITE_VERIFICATION || '')}">
<style>
:root { --bg:#f8f9fc; --card:#fff; --text:#141a33; --muted:#5d6480; --line:#e6e8f0; --accent:#3b5bfd; }
@media (prefers-color-scheme: dark) { :root { --bg:#10142a; --card:#171c36; --text:#e9ecf8; --muted:#9aa2c4; --line:#262d52; --accent:#7f95ff; } }
* { box-sizing:border-box; } body { margin:0; background:var(--bg); color:var(--text); font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
header { border-bottom:1px solid var(--line); background:var(--card); } .bar { max-width:760px; margin:0 auto; padding:14px 20px; display:flex; align-items:center; gap:10px; }
.bar a { display:flex; align-items:center; gap:10px; color:var(--text); text-decoration:none; font-weight:800; font-size:19px; } .bar b span { color:var(--accent); }
main { max-width:760px; margin:0 auto; padding:40px 20px 72px; } h1 { font-size:34px; letter-spacing:-.02em; margin:0 0 8px; } h2 { font-size:19px; margin:32px 0 8px; }
.lead { color:var(--muted); font-size:18px; } li { margin:6px 0; } a { color:var(--accent); } footer { color:var(--muted); font-size:14px; border-top:1px solid var(--line); margin-top:40px; padding-top:18px; }
</style></head><body><header><div class="bar"><a href="/"><img src="/brand/mascot-64.png" width="32" height="32" alt=""><b>Job<span>Bot</span></b></a></div></header>
<main>${body}<footer><a href="/">Home</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></footer></main></body></html>`);
}

const privacy = (env) => `<h1>Privacy policy</h1>
    <p class="lead">${esc(env.APP_NAME)} applies to jobs on your behalf. This page explains what we keep and why.</p>
    <h2>What we store</h2><ul>
      <li>Your account: email address and name, from Google sign-in or the email you sign in with.</li>
      <li>What you give us to apply with: your CV, contact details, right-to-work details, job preferences, skills and answers to application questions.</li>
      <li>Your API keys (NVIDIA, Groq) and, if you connect Gmail, a Gmail access token. These are encrypted (AES-256) before they are stored.</li>
      <li>The jobs found for you and the applications made, with the CV and cover letter sent.</li>
      <li>Payment records you submit (reference and receipt).</li></ul>
    <h2>How we use it</h2><ul>
      <li>Only to find matching jobs and fill in and submit applications for you, and to show you what was done.</li>
      <li>Your API keys are used only for your own applications.</li>
      <li>Gmail: the app searches your inbox only for security-code emails that job application sites send while you apply, reads the code, and moves that email to Trash once the application is submitted. If you keep email alerts on, it also places short notes from the app (jobs waiting for your answers, setup reminders, plan ending) in your inbox. If you turn on "Spot employers' replies", every few hours it also reads the sender, subject and Gmail's short preview line of new inbox emails, to recognise replies from companies you applied to; it keeps only the subject line and date of those replies, and nothing from any other email. Apart from moving used code emails to Trash, it never sends, changes or shares your email, and it does not read anything else.</li>
      <li>We never sell your data or use it for advertising.</li></ul>
    <h2>Who receives it</h2><ul>
      <li>The employers you apply to receive your application.</li>
      <li>The AI provider whose key you added processes job posts and your details to write your application.</li>
      <li>Our hosting providers (Cloudflare, Neon, GitHub) store and run the service.</li></ul>
    <h2>Your choices</h2><ul>
      <li>Pause applying, disconnect Gmail or remove your keys at any time from your dashboard; you can also remove Gmail access at myaccount.google.com/permissions.</li>
      <li>Delete your account from Settings → Account: everything we hold about you is deleted.</li></ul>
    <p>The use of information received from Google APIs adheres to the
      <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
    <p>Questions: <a href="mailto:${esc(env.CONTACT_EMAIL)}">${esc(env.CONTACT_EMAIL)}</a></p>`;

const terms = (env) => `<h1>Terms of service</h1><ul>
    <li>${esc(env.APP_NAME)} submits job applications on your behalf, using the information you provide. You are responsible for that information being true and for the applications made in your name.</li>
    <li>The service never invents facts about you; questions it cannot answer from your information are left for you to answer.</li>
    <li>We do not guarantee interviews or offers, or that every job site can be applied to automatically.</li>
    <li>Plans are paid in advance for one or three months and give the number of applications shown on the plan page. Applications that are not submitted do not count.</li>
    <li>You bring your own AI provider key and follow that provider's terms.</li>
    <li>We may suspend accounts that misuse the service.</li>
    <li>You can stop at any time by pausing applying or deleting your account.</li></ul>
    <p>Questions: <a href="mailto:${esc(env.CONTACT_EMAIL)}">${esc(env.CONTACT_EMAIL)}</a></p>`;
