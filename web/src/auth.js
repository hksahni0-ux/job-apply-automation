// Sign-in: Google, or a 6-digit code sent by email. Codes go out through the
// Gmail API from the mailbox of EMAIL_SENDER (an account that connected Gmail on
// the Email page; gmail.modify covers sending), so no sending domain is needed;
// Resend is used instead once FROM_EMAIL is on a verified domain.
// A first sign-in creates the account with a free trial.
import { db, sha256Hex, randomToken, getCookie, cookie, json, redirect, html, esc, safePath, readSecret, toB64 } from './lib.js';

const SESSION_DAYS = 30;
const CODE_TTL_MIN = 10;
const MAX_CODE_TRIES = 5;
const MAX_FAILED_PER_HOUR = 10;
// Abuse limits for emailed codes (Gmail allows about 500 messages a day).
const CODES_PER_EMAIL_HOUR = 5;
const CODES_PER_IP_HOUR = 10;
const CODES_PER_DAY = 300;

export function emailCodesEnabled(env) {
  return !!env.EMAIL_SENDER || (!!env.RESEND_API_KEY && !!env.FROM_EMAIL && !env.FROM_EMAIL.endsWith('@resend.dev'));
}

// --- sessions ---

export async function currentUser(request, env) {
  const token = getCookie(request, 'session');
  if (!token) return null;
  return db(env).one(
    `select u.* from web_sessions s join app_users u on u.id = s.user_id
     where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now()`, [await sha256Hex(token)]);
}

// Keeps people who use the site signed in: once a session is a week old, using it pushes
// the end back to a full SESSION_DAYS (database and cookie). Without this every session
// ended exactly 30 days after sign-in, however active the customer was.
export async function renewSession(request, env, res) {
  const token = getCookie(request, 'session');
  if (!token) return res;
  const row = await db(env).one(
    `update web_sessions set expires_at = now() + make_interval(days => $2)
     where token_hash = $1 and revoked_at is null and expires_at > now()
       and expires_at < now() + make_interval(days => $2) - interval '7 days' returning user_id`,
    [await sha256Hex(token), SESSION_DAYS]);
  if (!row) return res;
  const out = new Response(res.body, res);
  out.headers.append('Set-Cookie', cookie('session', token, SESSION_DAYS * 86400));
  return out;
}

async function startSession(request, env, userId, returnTo) {
  const token = randomToken();
  await db(env).q(`insert into web_sessions (token_hash, user_id, user_agent, expires_at)
                   values ($1, $2, $3, now() + make_interval(days => $4))`,
                  [await sha256Hex(token), userId, (request.headers.get('User-Agent') || '').slice(0, 300), SESSION_DAYS]);
  return redirect(safePath(returnTo), { 'Set-Cookie': cookie('session', token, SESSION_DAYS * 86400) });
}

export async function signOut(request, env) {
  const token = getCookie(request, 'session');
  if (token) await db(env).q('update web_sessions set revoked_at = now() where token_hash = $1', [await sha256Hex(token)]);
  return redirect('/', { 'Set-Cookie': cookie('session', '', 0) });
}

// The account for this email, created on first sign-in: a trial user with an
// empty profile holding just their name and email (the CV fills in the rest).
async function userForEmail(env, email, { name = '', googleSub = null } = {}) {
  const d = db(env);
  let user = await d.one('select * from app_users where email = $1', [email]);
  if (!user) {
    user = await d.one(`insert into app_users (email, name, plan, google_sub) values ($1, $2, 'trial', $3)
                        on conflict (email) do update set email = excluded.email returning *`, [email, name || null, googleSub]);
    // One free trial per person: if this address (or a +tag / Gmail-dots variant) has had one
    // before, the new account starts with its trial already ended.
    const fp = await trialFingerprint(email);
    const had = await d.one('insert into used_trials (email_hash) values ($1) on conflict do nothing returning email_hash', [fp]);
    if (!had) user = await d.one('update app_users set trial_ends_at = now() where id = $1 returning *', [user.id]);
    const [first, ...rest] = (name || '').split(' ');
    const personal = { full_name: name, first_name: first || '', last_name: rest.join(' '), email };
    await d.q(`insert into user_settings (user_id, profile, preferences) values ($1, $2, $3) on conflict do nothing`,
              [user.id, JSON.stringify({ personal }), JSON.stringify(DEFAULT_PREFERENCES)]);
    await notifySignup(env, user, { name, google: !!googleSub, trial: !!had });
  } else if (googleSub && !user.google_sub) {
    await d.q('update app_users set google_sub = $1 where id = $2', [googleSub, user.id]);
  }
  return user;
}

// Tell the owner (CONTACT_EMAIL) someone new signed up; a failed email never blocks the sign-in.
async function notifySignup(env, user, { name, google, trial }) {
  try {
    const n = await db(env).one('select count(*)::int as n from app_users');
    const base = env.CANONICAL_URL || '';
    await sendEmail(env, env.CONTACT_EMAIL, `New ${env.APP_NAME} sign-up: ${name || user.email}`,
      `${name ? `${name} <${user.email}>` : user.email} just created an account (signed in with ${google ? 'Google' : 'an email code'}).\n\n`
      + `Free trial: ${trial ? 'started' : 'not given — this address has had a trial before'}.\n`
      + `Accounts in total: ${n?.n ?? '?'}.\n\nSee them on the admin page: ${base}/admin`);
  } catch (err) {
    console.error(`sign-up notice: ${err.message}`);
  }
}

// The trial fingerprint: SHA-256 of the address in lower case without a "+tag", and for
// Gmail also without dots (they all reach the same inbox). Kept after account deletion.
export async function trialFingerprint(email) {
  let [local, domain] = String(email).toLowerCase().trim().split('@');
  local = (local || '').split('+')[0];
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return sha256Hex(`${local}@${domain}`);
}

// What a new account starts with (the same shape as config/preferences.json).
export const DEFAULT_PREFERENCES = {
  work_modes: ['remote', 'hybrid', 'onsite'], abroad: 'unless_ruled_out', abroad_countries: [],
  employment_types: ['full-time', 'contract'], seniority: [], include_keywords: [], exclude_keywords: [],
  exclude_companies: [], posted_within_days: 30, min_salary_usd: 0, min_fit_score: 65, applications_per_day: 3,
};

// --- Google ---

function googleAuthUrl(env, origin, { redirectPath, scope, state, extra = {} }) {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
  u.searchParams.set('redirect_uri', new URL(redirectPath, origin).toString());
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', scope);
  u.searchParams.set('state', state);
  for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v);
  return u.toString();
}

export async function exchangeGoogleCode(env, origin, redirectPath, code) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
                                redirect_uri: new URL(redirectPath, origin).toString(), grant_type: 'authorization_code' }),
  });
  if (!res.ok) throw new Error(`Google token exchange failed (${res.status})`);
  return res.json();
}

export async function googleStart(request, env) {
  if (!env.GOOGLE_CLIENT_ID) return html('Google sign-in is not configured yet.', 503);
  const url = new URL(request.url);
  const state = `${randomToken(16)}:${encodeURIComponent(safePath(url.searchParams.get('returnTo')))}`;
  const location = googleAuthUrl(env, url.origin, { redirectPath: '/auth/google/callback', scope: 'openid email profile',
                                                    state, extra: { prompt: 'select_account' } });
  return new Response(null, { status: 302, headers: { Location: location, 'Set-Cookie': cookie('oauth_state', state, 600) } });
}

export async function googleCallback(request, env) {
  const url = new URL(request.url);
  const state = url.searchParams.get('state');
  if (!url.searchParams.get('code') || !state || state !== getCookie(request, 'oauth_state')) {
    return html('Sign-in failed: the link expired. <a href="/login">Try again</a>.', 400);
  }
  try {
    const tokens = await exchangeGoogleCode(env, url.origin, '/auth/google/callback', url.searchParams.get('code'));
    // Google's tokeninfo endpoint verifies the id_token's signature and audience for us.
    const info = await (await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${tokens.id_token}`)).json();
    if (info.aud !== env.GOOGLE_CLIENT_ID || !info.email || info.email_verified !== 'true') {
      throw new Error('Google account has no verified email');
    }
    const user = await userForEmail(env, info.email.toLowerCase(), { name: info.name || '', googleSub: info.sub });
    return startSession(request, env, user.id, decodeURIComponent(state.split(':').slice(1).join(':')));
  } catch (err) {
    console.error('google sign-in', err.message);
    return html('Sign-in failed. <a href="/login">Try again</a>.', 400);
  }
}

// --- emailed code ---

export async function emailRequestCode(request, env) {
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ ok: false, error: 'Enter a valid email address.' }, 400);
  if (!emailCodesEnabled(env)) return json({ ok: false, error: 'Email sign-in is not available right now — use Google.' }, 503);
  if (isAdminEmail(env, email)) return json({ ok: true });  // admins sign in with Google only (no code is sent)
  // A person, not a script, must ask for the code (Cloudflare Turnstile; invisible for most people).
  if (env.TURNSTILE_SECRET && !(await isHuman(env, String(body.turnstile || ''), request.headers.get('CF-Connecting-IP') || ''))) {
    return json({ ok: false, error: 'Please complete the quick "are you human" check, then try again.', verify: true }, 403);
  }
  const d = db(env);
  // the network address only as a one-way hash (enough to rate-limit, nothing to read back)
  const ip = (await sha256Hex(`ip:${request.headers.get('CF-Connecting-IP') || ''}`)).slice(0, 32);
  const n = await d.one(`select
      count(*) filter (where email = $1 and created_at > now() - interval '60 seconds')::int as minute,
      count(*) filter (where email = $1 and created_at > now() - interval '1 hour')::int as hour,
      count(*) filter (where ip = $2 and created_at > now() - interval '1 hour')::int as ip_hour,
      count(*) filter (where created_at > now() - interval '1 day')::int as day
    from login_codes where created_at > now() - interval '1 day'`, [email, ip]);
  if (n.minute) return json({ ok: false, error: 'Please wait a minute before asking for another code.' }, 429);
  if (n.hour >= CODES_PER_EMAIL_HOUR || n.ip_hour >= CODES_PER_IP_HOUR) return json({ ok: false, error: 'Too many codes asked for — try again in an hour, or use Google.' }, 429);
  if (n.day >= CODES_PER_DAY) return json({ ok: false, error: 'Email sign-in is busy today — please use Google, or try again tomorrow.' }, 429);
  const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
  await d.q(`insert into login_codes (email, code_hash, expires_at, ip) values ($1, $2, now() + make_interval(mins => $3), $4)`,
            [email, await sha256Hex(`${email}:${code}`), CODE_TTL_MIN, ip]);
  const sent = await sendEmail(env, email, `${code} is your ${env.APP_NAME} sign-in code`,
    `Your ${env.APP_NAME} sign-in code is ${code}\n\nIt expires in ${CODE_TTL_MIN} minutes. If you didn't ask for it, you can ignore this email.`,
    codeEmailHtml(env, code));
  if (!sent) console.error('sign-in code email failed for a request');
  // Never say whether delivery failed for an address (that would reveal which addresses exist).
  return json({ ok: true });
}

export async function emailVerifyCode(request, env) {
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || '').trim().toLowerCase();
  const code = String(body.code || '').trim();
  if (!email || !/^\d{6}$/.test(code)) return json({ ok: false, error: 'Enter the 6-digit code from the email.' }, 400);
  if (isAdminEmail(env, email)) return json({ ok: false, error: 'This account signs in with Google only.' }, 403);
  const d = db(env);
  // Too many wrong codes for this address in the last hour (across all its codes): stop.
  const failed = await d.one(`select coalesce(sum(attempts), 0)::int as n from login_codes where email = $1 and created_at > now() - interval '1 hour'`, [email]);
  if (failed.n >= MAX_FAILED_PER_HOUR) return json({ ok: false, error: 'Too many wrong codes — wait an hour, or sign in with Google.' }, 429);
  // Count this attempt before comparing, in one statement, so parallel guesses can't share a try.
  const row = await d.one(`update login_codes set attempts = attempts + 1
                           where id = (select id from login_codes where email = $1 and consumed_at is null and expires_at > now()
                                       order by created_at desc limit 1)
                             and attempts < $2
                           returning id, code_hash`, [email, MAX_CODE_TRIES]);
  if (!row) return json({ ok: false, error: 'That code has expired. Ask for a new one.' }, 400);
  if (row.code_hash !== await sha256Hex(`${email}:${code}`)) return json({ ok: false, error: 'Wrong code.' }, 400);
  // Use the code once: only the first of two simultaneous correct submissions gets a session.
  const used = await d.one('update login_codes set consumed_at = now() where id = $1 and consumed_at is null returning id', [row.id]);
  if (!used) return json({ ok: false, error: 'That code has already been used. Ask for a new one.' }, 400);
  const user = await userForEmail(env, email);
  const res = await startSession(request, env, user.id, body.returnTo);
  return json({ ok: true, next: res.headers.get('Location') }, 200, { 'Set-Cookie': res.headers.get('Set-Cookie') });
}

async function isHuman(env, token, ip) {
  if (!token) return false;
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip }),
  }).catch(() => null);
  const out = await res?.json().catch(() => null);
  return out?.success === true;
}

function isAdminEmail(env, email) {
  return (env.ADMIN_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).includes(email);
}

function codeEmailHtml(env, code) {
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:440px;margin:0 auto;padding:28px 24px;color:#141a33">
    <div style="font-size:20px;font-weight:800;margin-bottom:18px">Job<span style="color:#3b5bfd">Bot</span></div>
    <p style="font-size:15px;margin:0 0 14px">Your sign-in code:</p>
    <div style="font-size:34px;font-weight:800;letter-spacing:8px;background:#f1f3ff;border-radius:12px;padding:16px 20px;text-align:center;color:#2f46e0">${code}</div>
    <p style="font-size:13px;color:#5d6480;margin:16px 0 0">It expires in ${CODE_TTL_MIN} minutes. If you didn't ask for it, you can ignore this email.</p></div>`;
}

const b64url = (s) => toB64(new TextEncoder().encode(s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const mimeWord = (s) => `=?UTF-8?B?${toB64(new TextEncoder().encode(s))}?=`;

// Send through the Gmail API as EMAIL_SENDER (its stored refresh token, from the
// web app's Google client).
async function gmailSend(env, to, subject, text, htmlBody) {
  const sender = await db(env).one('select id, email from app_users where email = $1', [String(env.EMAIL_SENDER).toLowerCase()]);
  const refresh = sender && await readSecret(env, sender.id, 'gmail_refresh_token');
  if (!refresh) throw new Error('EMAIL_SENDER has no Gmail connected');
  const tok = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: refresh, grant_type: 'refresh_token' }),
  });
  if (!tok.ok) throw new Error(`Gmail token refresh failed (${tok.status})`);
  const access = (await tok.json()).access_token;
  const boundary = `jb${randomToken(12)}`;
  const mime = [
    `From: ${mimeWord(env.APP_NAME)} <${sender.email}>`, `To: ${to}`, `Subject: ${mimeWord(subject)}`, 'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', toB64(new TextEncoder().encode(text)),
    `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', toB64(new TextEncoder().encode(htmlBody || esc(text))),
    `--${boundary}--`, '',
  ].join('\r\n');
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST', headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw: b64url(mime) }),
  });
  if (!res.ok) throw new Error(`Gmail send failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return true;
}

export async function sendEmail(env, to, subject, text, htmlBody) {
  try {
    if (env.EMAIL_SENDER) return await gmailSend(env, to, subject, text, htmlBody);
    if (!env.RESEND_API_KEY) return false;
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `${env.APP_NAME} <${env.FROM_EMAIL}>`, to, subject, text, ...(htmlBody ? { html: htmlBody } : {}) }),
    });
    return res.ok;
  } catch (err) {
    console.error(err.message);
    return false;
  }
}

export { googleAuthUrl };
