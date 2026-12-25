// Shared helpers: the database, secrets encryption (compatible with the bot's
// jobbot/secrets_store.py), hashing, cookies and responses.
import { neon } from '@neondatabase/serverless';

// --- database (Neon over HTTP: one request per query, nothing to pool) ---

export function db(env) {
  const sql = neon(env.DATABASE_URL);
  const q = (text, params = []) => sql.query(text, params);
  return { q, one: async (text, params = []) => (await q(text, params))[0] || null };
}

// --- bytes ---

const enc = new TextEncoder();

export function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromB64(b64) {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export function randomToken(n = 32) {
  return toB64(crypto.getRandomValues(new Uint8Array(n))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256Hex(text) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// --- users' secrets: AES-256-GCM, user id + kind as associated data, exactly
// as jobbot/secrets_store.py does, so the bot can decrypt what is saved here ---

async function masterKey(env) {
  const raw = fromB64(env.JOBBOT_MASTER_KEY || '');
  if (raw.length !== 32) throw new Error('JOBBOT_MASTER_KEY must be base64 of 32 bytes');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function saveSecret(env, userId, kind, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(`${userId}:${kind}`) }, await masterKey(env), enc.encode(plaintext)));
  await db(env).q(
    `insert into user_secrets (user_id, kind, ciphertext, nonce, key_version) values ($1, $2, decode($3, 'base64'), decode($4, 'base64'), 1)
     on conflict (user_id, kind) do update set ciphertext = excluded.ciphertext, nonce = excluded.nonce,
     key_version = excluded.key_version, updated_at = now()`,
    [userId, kind, toB64(ct), toB64(iv)]);
}

export async function readSecret(env, userId, kind) {
  const row = await db(env).one(`select encode(ciphertext, 'base64') as ct, encode(nonce, 'base64') as iv from user_secrets
                                 where user_id = $1 and kind = $2`, [userId, kind]);
  if (!row) return null;
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(row.iv), additionalData: enc.encode(`${userId}:${kind}`) },
                                         await masterKey(env), fromB64(row.ct));
  return new TextDecoder().decode(pt);
}

export async function deleteSecret(env, userId, kind) {
  await db(env).q('delete from user_secrets where user_id = $1 and kind = $2', [userId, kind]);
}

// --- answers: the same normalisation as jobbot/user_answers.norm ---

export function norm(label) {
  return (label || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// SQL condition on a pending_questions row aliased q: no saved answer yet, for
// that job or for every job. An answered question stops showing as waiting at
// once; the bot re-queues its job on the next run.
export const UNANSWERED = `not exists (select 1 from saved_answers s where s.user_id = q.user_id
  and s.question_norm = btrim(regexp_replace(lower(q.label), '[^a-z0-9]+', ' ', 'g'))
  and (s.job_id = q.job_id or s.job_id is null))`;

// --- cookies ---

export function getCookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function cookie(name, value, maxAgeSeconds) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

// --- responses ---

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// Server-rendered pages (privacy, terms, sign-in errors): no scripts at all, nobody may frame them.
const HTML_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export function html(body, status = 200, headers = {}) {
  return new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...HTML_HEADERS, ...headers } });
}

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

export function redirect(location, headers = {}) {
  return new Response(null, { status: 303, headers: { Location: location, ...headers } });
}

// Only same-site paths, never an offsite redirect from a crafted parameter.
// A same-site path to go to after sign-in: one leading slash, then no slash or backslash,
// no whitespace or control characters (browsers turn "/\\x" or "/<tab>/x" into another site).
export function safePath(value, fallback = '/app') {
  return typeof value === 'string' && /^\/(?![\/\\])[^\s\\\x00-\x1f]*$/.test(value) && value.length < 500 ? value : fallback;
}
