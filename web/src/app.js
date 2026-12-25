// The signed-in customer's data and saves, used by the JSON API (api.js): the
// applications list query, CSV export, apply-yourself files, profile & CV,
// preferences, answers, AI keys, Gmail, photo, billing. Saves answer with a
// redirect carrying ?ok= or ?err=, which api.js turns into JSON.
import plansCfg from '../../config/plans.json';
import starter from '../../config/common_questions.json';
import { db, redirect, norm, UNANSWERED, saveSecret, deleteSecret, toB64, randomToken, getCookie, cookie, html, sha256Hex } from './lib.js';
import { COUNTRIES } from './countries.js';
import { placesSql, placeLabel, isRegion } from './places.js';
import { googleAuthUrl, exchangeGoogleCode, sendEmail } from './auth.js';
import { getRates, eurDue } from './money.js';

const pickCountries = (form, name) => form.getAll(name).map(String).filter((c) => COUNTRIES.includes(c));

export const PLANS = plansCfg.plans;

export const PAID = Object.entries(PLANS).filter(([id, p]) => p.price_monthly > 0);
const MAX_UPLOAD = 3 * 1024 * 1024;

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const list = (v) => String(v || '').split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
const back = (path, msg, isErr = false) => redirect(`${path}?${isErr ? 'err' : 'ok'}=${encodeURIComponent(msg)}`);

// What a plan allows beyond its application caps (config/plans.json "features"; null =
// no limit). Unknown plans get everything (the owner).
const FEATURE_DEFAULTS = { assistant_messages_per_day: null, reply_tracking: null, alerts: true, weekly_summary: true, export: true, skills_report: true,
  only_companies: null, countries: null, job_titles: null, priority: false, setup_call: false, apply_yourself: null };
export function features(planOrUser) {
  let id = typeof planOrUser === 'string' ? planOrUser : planOrUser?.plan;
  // an expired trial or plan keeps only the basics (the bot has stopped anyway)
  if (typeof planOrUser === 'object' && planOrUser && id !== 'owner' && !planStatus(planOrUser).active) id = 'starter';
  return { ...FEATURE_DEFAULTS, ...((PLANS[id] || {}).features || {}) };
}
const UPGRADE = 'Upgrade under Settings → Plan & billing.';

// What a file really is, from its first bytes (the browser's declared type can't be trusted).
function sniff(bytes) {
  const b = (i) => bytes[i];
  if (b(0) === 0x25 && b(1) === 0x50 && b(2) === 0x44 && b(3) === 0x46) return 'application/pdf';
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return 'image/png';
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'image/jpeg';
  if (b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 && b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50) return 'image/webp';
  if (b(0) === 0x50 && b(1) === 0x4b && b(2) === 0x03 && b(3) === 0x04) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  return null;
}

export function planStatus(user) {
  const plan = PLANS[user.plan] || PLANS.trial;
  const now = Date.now();
  if (user.plan === 'owner') return { plan, active: true, text: 'Owner account' };
  if (user.plan === 'trial') {
    const active = new Date(user.trial_ends_at).getTime() > now;
    return { plan, active, text: active ? `Free trial (${plan.applications_total || plan.applications_per_month} applications) until ${fmtDate(user.trial_ends_at)}` : 'Your free trial has ended — choose a plan to keep applying' };
  }
  const active = user.paid_until && new Date(user.paid_until).getTime() > now;
  if (active && user.next_plan && PLANS[user.next_plan]) {
    return { plan, active, text: `${plan.name} plan until ${fmtDate(user.plan_switch_at)}, then ${PLANS[user.next_plan].name} until ${fmtDate(user.paid_until)}` };
  }
  return { plan, active, text: active ? `${plan.name} plan, paid until ${fmtDate(user.paid_until)}` : `${plan.name} plan expired — renew to keep applying` };
}

export async function settingsOf(d, userId) {
  return (await d.one('select profile, facts, preferences, settings, skills from user_settings where user_id = $1', [userId]))
    || { profile: {}, facts: {}, preferences: {}, settings: {}, skills: [] };
}

export async function secretKinds(d, userId) {
  return new Set((await d.q('select kind from user_secrets where user_id = $1', [userId])).map((r) => r.kind));
}

// ------------------------------------------------------------------ dashboard

// The Applications list: one row per job (its latest attempt), grouped by where it stands now.
export const CATS = [
  ['all', 'All', ''], ['submitted', 'Submitted', 'applied'], ['interview', 'Interview or offer', 'info'],
  ['declined', 'Employer said no', 'rejected'], ['yourself', 'Apply yourself', 'warn'], ['answers', 'Needs your answers', 'warn'],
  ['answered', 'Answered, applying soon', 'info'], ['queued', 'In your queue', ''],
  ['retrying', 'Retrying', ''], ['by_you', 'Applied by you', 'applied'], ['other', "Didn't go through", 'rejected'],
];
export const CAT = Object.fromEntries(CATS.map(([id, label, cls]) => [id, { label, cls }]));
const PER_PAGE = 50;
export const FOLLOW_UP_DAYS = 14;

export const JOB_ROWS = `
  with latest as (
    select distinct on (job_id) job_id, created_at, outcome, detail from applications
    where user_id = $1 and mode = 'live' order by job_id, created_at desc)
  select j.job_id, coalesce(l.created_at, j.first_seen) as created_at, l.outcome, l.detail,
         -- the job's latest change: an attempt, a status change, an employer reply or an answer you saved for it
         greatest(l.created_at, j.updated_at, j.response_at,
                  (select max(s.saved_at) from saved_answers s where s.user_id = $1 and s.job_id = j.job_id)) as updated_at,
         p.company, p.title, p.location, p.url, p.apply_url, p.ats, j.status, j.fit_score, j.ats_before, j.ats_after, j.missing_keywords, j.work_mode, coalesce(j.job_country, '') as job_country,
         -- for the filters. Older jobs were screened before work mode was stored: their screening note
         -- ("[role type; remote=yes] ...") and the posting's location say it instead.
         coalesce(nullif(j.work_mode, ''),
                  case when j.screen_reason ~ '^\\[[^]]*remote=yes' or p.location ~* 'remote|home.based|anywhere|worldwide' then 'remote'
                       when p.location ~* 'hybrid' then 'hybrid' when p.location ~* 'in.office|on.?site' then 'onsite' end, 'unknown') as wm,
         ${placesSql("(coalesce(p.location, '') || ' ' || coalesce(nullif(j.job_country, 'any'), ''))")} as places,
         coalesce(nullif(btrim(lower(substring(j.screen_reason from '^\\[([^;\\]]+)'))), ''), 'unknown') as role,
         j.response, j.response_at, j.response_subject,
         m.reason, m.job_id is not null as has_materials, m.letter_pdf is not null as has_letter,
         case when j.response in ('interview', 'offer') then 'interview'
              when j.response = 'rejected' then 'declined'
              when j.status = 'applied' then 'submitted'
              when j.status = 'applied_self' then 'by_you'
              when j.status = 'skipped' and m.job_id is not null then 'yourself'
              -- every question it stopped on is answered: the bot re-queues it on its next run
              when (j.status = 'needs_manual' and exists (select 1 from pending_questions q where q.user_id = $1 and q.job_id = j.job_id)
                    and not exists (select 1 from pending_questions q where q.user_id = $1 and q.job_id = j.job_id and ${UNANSWERED}))
                   or (j.status = 'queued' and j.status_reason like 're-queued: you answered%') then 'answered'
              when j.status = 'needs_manual' and exists (select 1 from pending_questions q where q.user_id = $1 and q.job_id = j.job_id) then 'answers'
              when j.status = 'queued' and l.job_id is null then 'queued'
              when j.status = 'queued' then 'retrying'
              else 'other' end as cat
  from user_jobs j left join latest l on l.job_id = j.job_id
  left join postings p on p.id = j.job_id
  left join job_materials m on m.user_id = $1 and m.job_id = j.job_id
  where j.user_id = $1 and (l.job_id is not null or j.status = 'queued')`;

// The dashboard's number cards each open the list on one view of it.
export const VIEWS = {
  today: "cat = 'submitted' and created_at >= date_trunc('day', now())",
  month: "cat = 'submitted' and created_at >= date_trunc('month', now())",
  queue: "status = 'queued'",
  replies: 'response is not null',
};
const ORDERS = {
  recent: 'updated_at desc', oldest: 'updated_at asc', company: 'lower(company) asc, updated_at desc',
  status: `array_position(array[${CATS.map(([id]) => `'${id}'`).join(', ')}], cat), updated_at desc`,
};

export function listFilter(url) {
  const sp = url.searchParams;
  const list = (k, ok, max = 20) => (sp.get(k) || '').split(',').map((x) => x.trim()).filter((x) => x && ok(x)).slice(0, max);
  const date = (k) => (/^\d{4}-\d{2}-\d{2}$/.test(sp.get(k) || '') ? sp.get(k) : '');
  // old links used ?f=<one status>
  const st = list('st', (x) => CAT[x] && x !== 'all');
  if (!st.length && CAT[sp.get('f')] && sp.get('f') !== 'all') st.push(sp.get('f'));
  return { st, wm: list('wm', (x) => WORK_MODES.some(([id]) => id === x)), c: list('c', (x) => x.length <= 60), rt: list('rt', (x) => x.length <= 60),
           q: (sp.get('q') || '').trim().slice(0, 80), s: (sp.get('s') || '').slice(0, 30),
           from: date('from'), to: date('to'), tz: Math.max(-840, Math.min(840, parseInt(sp.get('tz'), 10) || 0)),
           v: VIEWS[sp.get('v')] ? sp.get('v') : '', o: ORDERS[sp.get('o')] ? sp.get('o') : 'recent',
           page: Math.min(10000, Math.max(1, parseInt(sp.get('p'), 10) || 1)) };
}

export const WORK_MODES = [['remote', 'Remote'], ['hybrid', 'Hybrid'], ['onsite', 'On-site'], ['unknown', 'Not stated']];

// The WHERE clause for the Applications list's filters; parameters are numbered from $first.
// skip leaves one filter out (each filter's own counts ignore it, so its other choices stay visible).
export function filterSql(fl, first, skip = '') {
  const params = [];
  const p = (v) => { params.push(v); return `$${first + params.length - 1}`; };
  const w = [];
  if (fl.st?.length && skip !== 'st') w.push(`cat = any(${p(fl.st)}::text[])`);
  if (fl.wm?.length && skip !== 'wm') w.push(`wm = any(${p(fl.wm)}::text[])`);
  if (fl.c?.length && skip !== 'c') w.push(`places && ${p(fl.c)}::text[]`);
  if (fl.rt?.length && skip !== 'rt') w.push(`role = any(${p(fl.rt)}::text[])`);
  if (fl.q) w.push(`(company ilike '%' || ${p(fl.q)} || '%' or title ilike '%' || $${first + params.length - 1} || '%')`);
  if (fl.s) w.push(`ats = ${p(fl.s)}`);
  // dates are the viewer's calendar days (tz = their offset from UTC in minutes)
  if (fl.from || fl.to) {
    const day = `(updated_at + make_interval(mins => ${p(fl.tz || 0)}::int))::date`;
    if (fl.from) w.push(`${day} >= ${p(fl.from)}::date`);
    if (fl.to) w.push(`${day} <= ${p(fl.to)}::date`);
  }
  if (VIEWS[fl.v]) w.push(VIEWS[fl.v]);
  return { sql: w.join(' and ') || 'true', params };
}

export async function jobRows(d, userId, fl, limit, offset) {
  const { sql, params } = filterSql(fl, 2);
  const n = params.length + 2;
  return d.q(`select * from (${JOB_ROWS}) r where ${sql}
              order by ${ORDERS[fl.o] || ORDERS.recent} limit $${n} offset $${n + 1}`, [userId, ...params, limit, offset]);
}

// "software/ai engineering" -> "Software/AI engineering"
const roleLabel = (id) => (id === 'unknown' ? 'Not stated'
  : id.replace(/\b(ai|ml|pm|qa|it|ui|ux|api)\b/g, (m) => m.toUpperCase()).replace(/^./, (m) => m.toUpperCase()));

// Counts for each filter's choices, given the other filters.
export async function jobFacets(d, userId, fl) {
  const { sql, params } = filterSql({ ...fl, st: [], wm: [], c: [], rt: [] }, 2);
  const groups = await d.q(`select cat, wm, role, places, count(*)::int as n from (${JOB_ROWS}) r where ${sql} group by 1, 2, 3, 4`, [userId, ...params]);
  const keep = (g, skip) => (skip === 'st' || !fl.st?.length || fl.st.includes(g.cat))
    && (skip === 'wm' || !fl.wm?.length || fl.wm.includes(g.wm))
    && (skip === 'rt' || !fl.rt?.length || fl.rt.includes(g.role))
    && (skip === 'c' || !fl.c?.length || g.places.some((x) => fl.c.includes(x)));
  const count = (skip, ids) => {
    const m = {};
    for (const g of groups) if (keep(g, skip)) for (const id of ids(g)) m[id] = (m[id] || 0) + g.n;
    return m;
  };
  const st = count('st', (g) => [g.cat]), wm = count('wm', (g) => [g.wm]), rt = count('rt', (g) => [g.role]), c = count('c', (g) => g.places);
  const total = groups.filter((g) => keep(g, '')).reduce((a, g) => a + g.n, 0);
  // countries A–Z, then regions, then jobs whose posting names no place; "Not stated" last everywhere
  const placeRank = (id) => (id === 'unknown' ? 2 : isRegion(id) ? 1 : 0);
  const ids = (key) => [...new Set(groups.flatMap((g) => (key === 'places' ? g.places : [g[key]])))];
  return {
    total,
    status: CATS.filter(([id]) => id !== 'all').map(([id, lbl]) => ({ id, label: lbl, n: st[id] || 0 })),
    workMode: WORK_MODES.map(([id, lbl]) => ({ id, label: lbl, n: wm[id] || 0 })),
    role: ids('role').sort((x, y) => (x === 'unknown') - (y === 'unknown') || x.localeCompare(y))
      .map((id) => ({ id, label: roleLabel(id), n: rt[id] || 0 })),
    country: ids('places').sort((x, y) => placeRank(x) - placeRank(y) || x.localeCompare(y))
      .map((id) => ({ id, label: placeLabel(id), n: c[id] || 0 })),
  };
}

// Why a queued job's last attempt didn't go through, in plain words (it is retried automatically).
export function retryReason(r) {
  const d = `${r.outcome || ''} ${r.detail || ''}`;
  if (/llm_down|all models failed/i.test(d)) return 'The AI service was busy during the last attempt';
  if (/spam|captcha/i.test(d)) return 'The job site blocked the last automated attempt';
  if (/timeout|locator|selector/i.test(d)) return "The job site's form was slow to load or laid out differently";
  if (/form errors|needs corrections|required/i.test(d)) return 'The form rejected one of the answers';
  return "The last attempt didn't go through";
}

export function whyNot(r) {
  if (r.status === 'closed' || r.outcome === 'closed') return 'The job closed before the bot could apply';
  if (r.status === 'dismissed') return 'You marked it not interested';
  return selfReason(r.detail);
}

const daysSince = (d) => Math.floor((Date.now() - new Date(d).getTime()) / 86400000);

export async function setPaused(env, user, paused) {
  await db(env).q(`update app_users set status = $2 where id = $1 and status <> 'cancelled'`, [user.id, paused ? 'paused' : 'active']);
  return back('/app', paused ? 'Applying paused.' : 'Applying resumed.');
}

// Every application as a CSV file (opens in Excel or Google Sheets).
export async function applicationsCsv(request, env, user) {
  if (!features(user).export) return html(`<p>Spreadsheet export is part of the Pro and Max plans. ${UPGRADE}</p>`, 403);
  const rows = await jobRows(db(env), user.id, listFilter(new URL(request.url)), 100000, 0);
  const cell = (v) => {
    const t = String(v ?? '');
    const formula = /^[=+\-@\t\r]/.test(t);  // spreadsheet apps would run these as formulas
    return /[",\n\r]/.test(t) || formula ? `"${(formula ? "'" : '') + t.replace(/"/g, '""')}"` : t;
  };
  const pct = (v) => (v == null ? '' : `${v}%`);
  const head = ['Date', 'Company', 'Job title', 'Location', 'Work mode', 'Country', 'Fit score', 'Keyword match before', 'Keyword match after', 'Result', 'Details', 'Job link'];
  const lines = rows.map((r) => [new Date(r.created_at).toISOString().slice(0, 16).replace('T', ' '), r.company, r.title, r.location,
    r.work_mode, r.job_country, r.fit_score, pct(r.ats_before), pct(r.ats_after), CAT[r.cat].label + (r.cat === 'yourself' ? ` (${selfReasonParts(r.reason)[0]})` : ''), r.cat === 'yourself' ? selfReason(r.reason) : r.detail, r.url].map(cell).join(','));
  return new Response('\ufeff' + [head.join(','), ...lines].join('\r\n'), { headers: {
    'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="applications-${new Date().toISOString().slice(0, 10)}.csv"` } });
}

// Why the bot couldn't submit a job itself: [short tag, one-line explanation].
const SELF_REASONS = [
  [/captcha/i, 'CAPTCHA', 'The site asks for a CAPTCHA, which only a person should answer'],
  [/spam/i, 'Blocks bots', 'The site blocks automated applications'],
  [/gmail access not set up/i, 'Email code', 'The site emails a code first — connect Gmail (Email page) and the bot can do these itself'],
  [/account|sign.?in|log.?in|regist/i, 'Account needed', 'The site needs you to create an account or sign in'],
  [/demographic/i, 'Personal question', 'Asks a personal question the bot leaves to you'],
  [/sections the bot can't fill|unsupported/i, 'Unusual form', 'The form has sections the bot can\'t fill'],
];
export function selfReasonParts(r) {
  const hit = SELF_REASONS.find(([re]) => re.test(r || ''));
  return hit ? hit.slice(1) : ['Form problem', "The bot couldn't complete this form"];
}
const selfReason = (r) => selfReasonParts(r)[1];

export async function selfFile(request, env, user) {
  const url = new URL(request.url);
  const col = url.searchParams.get('kind') === 'letter' ? 'letter_pdf' : 'cv_pdf';
  const row = await db(env).one(`select encode(${col}, 'base64') as b64, p.company from job_materials m join postings p on p.id = m.job_id
                                 where m.user_id = $1 and m.job_id = $2`, [user.id, url.searchParams.get('job') || '']);
  if (!row || !row.b64) return html('Not found', 404);
  const name = `${col === 'cv_pdf' ? 'CV' : 'Cover_letter'}_${String(row.company || 'job').replace(/[^A-Za-z0-9]+/g, '_')}.pdf`;
  return new Response(Uint8Array.from(atob(row.b64), (c) => c.charCodeAt(0)),
                      { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}"` } });
}

export async function selfAction(request, env, user) {
  const f = await request.formData();
  const job = String(f.get('job') || '');
  const d = db(env);
  if (f.get('do') === 'applied') {
    // only a job on this user's own list, and only once
    const done = await d.one(`update user_jobs set status = 'applied_self', status_reason = 'applied by you from the dashboard', updated_at = now()
                              where user_id = $1 and job_id = $2 and status <> 'applied_self' returning job_id`, [user.id, job]);
    if (!done) return back('/app', 'That job is not on your list.', true);
    await d.q(`insert into applications (user_id, job_id, mode, outcome, detail) values ($1, $2, 'live', 'applied_self', 'applied by you from the dashboard')`, [user.id, job]);
    return back('/app', 'Marked as applied.');
  }
  await d.q(`update user_jobs set status = 'dismissed', status_reason = 'not interested', updated_at = now() where user_id = $1 and job_id = $2`, [user.id, job]);
  await d.q('delete from job_materials where user_id = $1 and job_id = $2', [user.id, job]);
  return back('/app', 'Removed.');
}

// ------------------------------------------------------------------ profile & CV

export async function saveProfile(request, env, user) {
  const form = await request.formData();
  const d = db(env);
  const s = await settingsOf(d, user.id);
  const get = (k) => String(form.get(k) || '').trim().slice(0, 300);
  const fullName = get('full_name');
  const [first, ...rest] = fullName.split(/\s+/);
  const city = get('city');
  const country = get('country');
  const personal = { ...(s.profile.personal || {}), full_name: fullName, first_name: first || '', last_name: rest.join(' '),
    email: get('email').toLowerCase(), phone: get('phone'), city, country, location: [city, country].filter(Boolean).join(', '),
    linkedin: get('linkedin'), github: get('github'), website: get('website') };
  const citizenships = pickCountries(form, 'citizenships');
  const facts = { citizenships, citizenship: citizenships.join(', '), authorized_countries: pickCountries(form, 'authorized_countries') };
  await d.q(`update user_settings set profile = jsonb_set(profile, '{personal}', $2::jsonb), facts = facts || $3::jsonb, updated_at = now()
             where user_id = $1`, [user.id, JSON.stringify(personal), JSON.stringify(facts)]);
  await d.q('update app_users set name = $2 where id = $1', [user.id, fullName || null]);
  return back('/app/profile', 'Details saved.');
}

export async function uploadCv(request, env, user) {
  const file = (await request.formData()).get('cv');
  if (!file || typeof file === 'string') return back('/app/profile', 'Choose a file first.', true);
  const name = file.name || 'cv';
  if (!/\.(pdf|docx)$/i.test(name)) return back('/app/profile', 'Upload a Word (.docx) or PDF file.', true);
  if (file.size > MAX_UPLOAD) return back('/app/profile', 'That file is over 3 MB.', true);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniff(bytes);
  if (kind !== (/\.pdf$/i.test(name) ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')) {
    return back('/app/profile', "That file isn't a real PDF or Word document — export it again and upload that.", true);
  }
  await db(env).q(`insert into user_files (user_id, kind, filename, content_type, data) values ($1, 'cv', $2, $3, decode($4, 'base64'))
                   on conflict (user_id, kind) do update set filename = excluded.filename, content_type = excluded.content_type,
                   data = excluded.data, uploaded_at = now(), processed_at = null, error = null`,
                  [user.id, name.slice(0, 200), kind, toB64(bytes)]);
  return back('/app/profile', 'CV uploaded. It is read on the next run (within the hour).');
}

export async function deleteAccount(request, env, user) {
  if (String((await request.formData()).get('confirm') || '').trim() !== 'DELETE') return back('/app/account', 'Type DELETE to confirm.', true);
  if (user.plan === 'owner') return back('/app/account', 'The owner account cannot be deleted here.', true);
  await db(env).q('delete from app_users where id = $1', [user.id]);  // cascades to everything the user owns
  return redirect('/', { 'Set-Cookie': cookie('session', '', 0) });
}

// ------------------------------------------------------------------ settings: account and photo

const MAX_PHOTO = 1024 * 1024;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export async function uploadPhoto(request, env, user) {
  const file = (await request.formData()).get('photo');
  if (!file || typeof file === 'string' || !file.size) return back('/app/account', 'Choose an image first.', true);
  if (!PHOTO_TYPES.includes(file.type)) return back('/app/account', 'Use a JPG, PNG or WebP image.', true);
  if (file.size > MAX_PHOTO) return back('/app/account', 'That image is over 1 MB — try a smaller one.', true);
  const d = db(env);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniff(bytes);
  if (!PHOTO_TYPES.includes(kind)) return back('/app/account', "That file isn't a real JPG, PNG or WebP image.", true);
  await d.q(`insert into user_files (user_id, kind, filename, content_type, data) values ($1, 'photo', $2, $3, decode($4, 'base64'))
             on conflict (user_id, kind) do update set filename = excluded.filename, content_type = excluded.content_type, data = excluded.data, uploaded_at = now()`,
            [user.id, String(file.name || 'photo').slice(0, 200), kind, toB64(bytes)]);
  await d.q('update app_users set photo_at = now() where id = $1', [user.id]);
  return back('/app/account', 'Photo updated.');
}

export async function deletePhoto(request, env, user) {
  const d = db(env);
  await d.q("delete from user_files where user_id = $1 and kind = 'photo'", [user.id]);
  await d.q('update app_users set photo_at = null where id = $1', [user.id]);
  return back('/app/account', 'Photo removed.');
}

export async function photo(request, env, user) {
  const row = await db(env).one("select content_type, encode(data, 'base64') as b64 from user_files where user_id = $1 and kind = 'photo'", [user.id]);
  if (!row) return html('Not found', 404);
  return new Response(Uint8Array.from(atob(row.b64), (c) => c.charCodeAt(0)),
                      { headers: { 'Content-Type': row.content_type, 'Cache-Control': 'private, max-age=31536000, immutable',
                                   'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'" } });
}

// ------------------------------------------------------------------ preferences

export async function savePreferences(request, env, user) {
  const f = await request.formData();
  const st = planStatus(user);
  const num = (k, lo, hi, dflt) => Math.max(lo, Math.min(hi, Number(f.get(k)) || dflt));
  const prefs = {
    work_modes: f.getAll('work_modes').filter((v) => ['remote', 'hybrid', 'onsite'].includes(v)),
    employment_types: f.getAll('employment_types').filter((v) => ['full-time', 'part-time', 'contract', 'internship', 'temporary'].includes(v)),
    seniority: f.getAll('seniority').filter((v) => ['entry', 'mid', 'senior', 'lead', 'executive'].includes(v)),
    abroad: ['unless_ruled_out', 'offered_only', 'no'].includes(f.get('abroad')) ? f.get('abroad') : 'unless_ruled_out',
    abroad_countries: pickCountries(f, 'abroad_countries'), include_keywords: list(f.get('include_keywords')),
    exclude_keywords: list(f.get('exclude_keywords')), exclude_companies: list(f.get('exclude_companies')),
    only_companies: list(f.get('only_companies')).map((c) => c.slice(0, 80)).slice(0, 100),
    posted_within_days: num('posted_within_days', 1, 120, 30), min_salary_usd: num('min_salary_usd', 0, 1e7, 0),
    min_fit_score: num('min_fit_score', 50, 90, 65), applications_per_day: num('applications_per_day', 1, st.plan.applications_per_day, st.plan.applications_per_day),
  };
  if (!prefs.work_modes.length) return back('/app/preferences', 'Tick at least one work mode.', true);
  const fx = features(user);
  const over = [['only_companies', prefs.only_companies, 'companies to apply to'], ['countries', prefs.abroad_countries, 'countries'],
                ['job_titles', prefs.include_keywords, 'job titles']]
    .find(([k, v]) => fx[k] !== null && v.length > fx[k]);
  if (over) return back('/app/preferences', `You can choose up to ${fx[over[0]]} ${over[2]}. Remove some and save again.`, true);
  await db(env).q('update user_settings set preferences = $2::jsonb, updated_at = now() where user_id = $1', [user.id, JSON.stringify(prefs)]);
  return back('/app/preferences', 'Preferences saved. They apply from the next run.');
}

// ------------------------------------------------------------------ questions & answers

async function upsertAnswer(d, userId, { question, answer, jobId = null, key = null, company = null, source }) {
  await d.q(`insert into saved_answers (user_id, question, question_norm, answer, job_id, field_key, company, source)
             values ($1, $2, $3, $4, $5, $6, $7, $8)
             on conflict (user_id, question_norm, (coalesce(job_id, ''))) do update set answer = excluded.answer, saved_at = now()`,
            [userId, question.slice(0, 1000), norm(question), answer.slice(0, 4000), jobId, key, company, source]);
}

export async function saveJobAnswers(request, env, user) {
  const f = await request.formData();
  const d = db(env);
  if (await answersFull(d, user.id)) return back('/app/answers', `You have ${MAX_ANSWERS} saved answers — delete some old ones on this page first.`, true);
  // one statement for all of them (a request may only make a limited number of database calls)
  const rows = new Map();
  for (let i = 0; i < Math.min(Number(f.get('count')) || 0, 500); i++) {
    const answer = String(f.get(`answer_${i}`) || '').trim();
    const question = String(f.get(`label_${i}`) || '').slice(0, 1000);
    const jobId = String(f.get(`job_${i}`) || '');
    if (!answer || !question) continue;
    rows.set(`${norm(question)}|${jobId}`, [question, norm(question), answer.slice(0, 4000), jobId, String(f.get(`key_${i}`) || ''), String(f.get(`company_${i}`) || '')]);
  }
  const cols = [0, 1, 2, 3, 4, 5].map((c) => [...rows.values()].map((r) => r[c]));
  if (rows.size) {
    await d.q(`insert into saved_answers (user_id, question, question_norm, answer, job_id, field_key, company, source)
               select $1, q, qn, a, j, k, c, 'job' from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[]) as t(q, qn, a, j, k, c)
               on conflict (user_id, question_norm, (coalesce(job_id, ''))) do update set answer = excluded.answer, saved_at = now()`,
              [user.id, ...cols]);
  }
  const n = rows.size;
  return back('/app/answers', n ? `${n} answer(s) saved. Those jobs are applied to on the next run.` : 'Nothing to save.');
}

export async function saveCommonAnswers(request, env, user) {
  const f = await request.formData();
  const d = db(env);
  for (const [i, q] of starter.questions.entries()) {
    const answer = String(f.get(`c_${i}`) || '').trim();
    if (answer) await upsertAnswer(d, user.id, { question: q.question, answer, source: 'common' });
    else await d.q('delete from saved_answers where user_id = $1 and job_id is null and question_norm = $2', [user.id, norm(q.question)]);
  }
  return back('/app/answers', 'Answers saved.');
}

// Saved answers per user (each is reused on later forms; the list stays manageable).
const MAX_ANSWERS = 500;
async function answersFull(d, userId) {
  return Number((await d.one('select count(*)::int as n from saved_answers where user_id = $1', [userId])).n) >= MAX_ANSWERS;
}

export async function saveOwnAnswer(request, env, user) {
  const f = await request.formData();
  const question = String(f.get('question') || '').trim();
  const answer = String(f.get('answer') || '').trim();
  if (!question || !answer) return back('/app/answers', 'Enter both a question and an answer.', true);
  if (await answersFull(db(env), user.id)) return back('/app/answers', `You have ${MAX_ANSWERS} saved answers — delete some old ones first.`, true);
  await upsertAnswer(db(env), user.id, { question, answer, source: 'own' });
  return back('/app/answers', 'Saved.');
}

export async function deleteAnswer(request, env, user) {
  await db(env).q('delete from saved_answers where user_id = $1 and id = $2', [user.id, Number((await request.formData()).get('id')) || 0]);
  return back('/app/answers', 'Deleted.');
}

export async function saveSkills(request, env, user) {
  const skills = [...new Set(list((await request.formData()).get('skills')).map((s) => s.slice(0, 80)))].slice(0, 200);
  await db(env).q('update user_settings set skills = $2, updated_at = now() where user_id = $1', [user.id, skills]);
  return back('/app/answers', `${skills.length} skill(s) saved.`);
}

// "Skills employers keep asking for" (Pro and Max): the job keywords most often missing from the
// user's tailored CVs over the last 90 days, leaving out skills they've since added.
export async function skillGaps(d, userId, ownSkills) {
  const rows = await d.q(`select missing_keywords from user_jobs where user_id = $1 and ats_after is not null
                          and updated_at > now() - interval '90 days'`, [userId]);
  const have = new Set((ownSkills || []).map((x) => String(x).toLowerCase()));
  const count = new Map();
  for (const r of rows) {
    const seen = new Set();
    for (const k of list(r.missing_keywords)) {
      const key = k.toLowerCase();
      if (have.has(key) || seen.has(key)) continue;
      seen.add(key);
      const c = count.get(key) || { skill: k, n: 0 };
      c.n += 1;
      count.set(key, c);
    }
  }
  const top = [...count.values()].filter((c) => c.n >= 2).sort((a, b) => b.n - a.n).slice(0, 8);
  return { jobs: rows.length, top };
}

// One skill from the dashboard ("I have this" on a job's missing keywords): future CVs may list it.
export async function addSkill(request, env, user) {
  const skill = String((await request.formData()).get('skill') || '').trim().slice(0, 80);
  if (!skill) return back('/app', 'No skill given.', true);
  const d = db(env);
  const s = await settingsOf(d, user.id);
  const have = (s.skills || []).map(String);
  if (have.some((x) => x.toLowerCase() === skill.toLowerCase())) return back('/app', `${skill} is already in your skills.`);
  if (have.length >= 200) return back('/app', 'You have 200 skills saved, the most there can be.', true);
  await d.q('update user_settings set skills = $2, updated_at = now() where user_id = $1', [user.id, [...have, skill]]);
  return back('/app', `${skill} added to your skills. Your next CVs can list it.`);
}

// ------------------------------------------------------------------ API keys

export const KEYS = {
  nvidia_api_key: { label: 'NVIDIA API key', required: true, get: 'https://build.nvidia.com/settings/api-keys',
                    help: 'Free. Sign in at build.nvidia.com, open "API Keys", create one and paste it here. It starts with nvapi-.' },
  groq_api_key: { label: 'Groq API key', required: false, get: 'https://console.groq.com/keys',
                  help: 'Optional backup, also free: used when NVIDIA is busy. Starts with gsk_.' },
};

async function testKey(kind, key) {
  try {
    const res = kind === 'nvidia_api_key'
      ? await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
          method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'nvidia/nemotron-3-super-120b-a12b', messages: [{ role: 'user', content: 'Say OK' }], max_tokens: 2 }) })
      : await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${key}` } });
    if (res.status === 401 || res.status === 403) return 'bad';
    return res.ok ? 'ok' : 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function saveKey(request, env, user) {
  const f = await request.formData();
  const kind = String(f.get('kind') || '');
  if (!KEYS[kind]) return back('/app/keys', 'Unknown key.', true);
  if (f.get('remove')) {
    await deleteSecret(env, user.id, kind);
    return back('/app/keys', `${KEYS[kind].label} removed.`);
  }
  const key = String(f.get('key') || '').trim();
  if (key.length < 20 || /\s/.test(key)) return back('/app/keys', 'That doesn\'t look like a key — copy the whole key and paste it again.', true);
  const result = await testKey(kind, key);
  if (result === 'bad') return back('/app/keys', `${KEYS[kind].label} was rejected by the provider — check you copied all of it.`, true);
  await saveSecret(env, user.id, kind, key);
  return back('/app/keys', result === 'ok' ? `${KEYS[kind].label} works and is saved.` : `${KEYS[kind].label} saved (the provider couldn't be reached to test it right now).`);
}

// ------------------------------------------------------------------ email (Gmail)

const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

export async function saveAlerts(request, env, user) {
  const f = await request.formData();
  const on = f.get('alerts') === '1';
  const replies = f.get('track_replies') === '1';
  if (on && !features(user).alerts) return back('/app/email', `Email alerts and the weekly summary are part of the Pro and Max plans. ${UPGRADE}`, true);
  if (replies && features(user).reply_tracking === 0) return back('/app/email', `Spotting employers' replies is part of the Pro and Max plans. ${UPGRADE}`, true);
  await db(env).q(`update user_settings set settings = settings || jsonb_build_object('alerts', $2::boolean, 'track_replies', $3::boolean) where user_id = $1`,
                  [user.id, on, replies]);
  return back('/app/email', 'Saved.');
}

export async function gmailConnect(request, env, user) {
  const url = new URL(request.url);
  const s = await settingsOf(db(env), user.id);
  // The state names the account that started connecting, so the callback can't attach this
  // Gmail to anyone else (say, another person who signed in on the same browser meanwhile).
  const state = `${randomToken(16)}.${await sha256Hex(`${user.id}:gmail`)}`;
  const location = googleAuthUrl(env, url.origin, { redirectPath: '/app/email/callback', scope: `openid email ${GMAIL_SCOPE}`, state,
    extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', login_hint: (s.profile.personal || {}).email || user.email } });
  return new Response(null, { status: 302, headers: { Location: location, 'Set-Cookie': cookie('gmail_state', state, 600) } });
}

export async function gmailCallback(request, env, user) {
  const url = new URL(request.url);
  if (url.searchParams.get('error')) return back('/app/email', 'Gmail was not connected.', true);
  const state = url.searchParams.get('state') || '';
  if (!url.searchParams.get('code') || state !== getCookie(request, 'gmail_state') || state.split('.')[1] !== await sha256Hex(`${user.id}:gmail`)) {
    return back('/app/email', 'That link expired — try connecting again.', true);
  }
  try {
    const tokens = await exchangeGoogleCode(env, url.origin, '/app/email/callback', url.searchParams.get('code'));
    if (!String(tokens.scope || '').includes(GMAIL_SCOPE)) return back('/app/email', 'Tick the Gmail permission on Google\'s screen to connect.', true);
    if (!tokens.refresh_token) return back('/app/email', 'Google did not grant lasting access — try again.', true);
    const prof = await (await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { Authorization: `Bearer ${tokens.access_token}` } })).json();
    await saveSecret(env, user.id, 'gmail_refresh_token', tokens.refresh_token);
    await db(env).q(`update user_settings set settings = settings || jsonb_build_object('gmail_address', $2::text) where user_id = $1`,
                    [user.id, prof.emailAddress || '']);
    const done = back('/app/email', 'Gmail connected.');
    done.headers.set('Set-Cookie', cookie('gmail_state', '', 0));  // used once
    return done;
  } catch (err) {
    console.error('gmail connect', err.message);
    return back('/app/email', 'Gmail was not connected — please try again.', true);
  }
}

export async function gmailDisconnect(request, env, user) {
  await deleteSecret(env, user.id, 'gmail_refresh_token');
  await db(env).q(`update user_settings set settings = settings - 'gmail_address' where user_id = $1`, [user.id]);
  return back('/app/email', 'Gmail disconnected.');
}

// ------------------------------------------------------------------ plan & billing

export async function submitPayment(request, env, user) {
  const f = await request.formData();
  const [planId, term] = String(f.get('choice') || '').split(':');
  const plan = PLANS[planId];
  if (!plan || !(plan.price_monthly > 0) || !['monthly', 'quarterly'].includes(term)) return back('/app/billing', 'Choose a plan.', true);
  const file = f.get('proof');
  if (!file || typeof file === 'string') return back('/app/billing', 'Attach the payment screenshot or receipt.', true);
  if (file.size > MAX_UPLOAD) return back('/app/billing', 'That file is over 3 MB.', true);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const proofType = sniff(bytes);
  if (!['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(proofType)) {
    return back('/app/billing', 'Attach the receipt as an image (PNG, JPG, WebP) or a PDF.', true);
  }
  const price = term === 'monthly' ? plan.price_monthly : plan.price_quarterly;
  const d = db(env);
  const open = await d.one(`select 1 from payments where user_id = $1 and status = 'pending'`, [user.id]);
  if (open) return back('/app/billing', 'Your last payment is still being checked — it will be confirmed shortly.', true);
  const due = eurDue(price, await getRates());
  await d.q(`insert into payments (user_id, plan, term, amount, currency, price, price_currency, reference, note, proof, proof_type, payer_email)
             values ($1, $2, $3, $4, 'EUR', $5, $6, $7, $8, decode($9, 'base64'), $10, $11)`,
            [user.id, planId, term, due, price, plansCfg.currency || 'USD',
             String(f.get('reference') || '').slice(0, 200), String(f.get('note') || '').slice(0, 500), toB64(bytes),
             proofType, user.email]);
  // Tell the owner (CONTACT_EMAIL) there's a transfer to check; a failed email never blocks the customer.
  const base = env.CANONICAL_URL || new URL(request.url).origin;
  const ref = String(f.get('reference') || '').slice(0, 200);
  await sendEmail(env, env.CONTACT_EMAIL, `New payment to check: €${due} from ${user.email}`,
    `${user.email} says they have paid for ${plan.name}, ${term === 'quarterly' ? '3 months' : '1 month'}.\n\nAmount due: €${due} (${price} ${plansCfg.currency || 'USD'})\nReference: ${ref}\n\nCheck your AIB account, then approve or reject it: ${base}/admin`).catch(() => {});
  return back('/app/billing', 'Thanks — your payment is being checked. Your plan starts as soon as it is confirmed.');
}

// ------------------------------------------------------------------ admin check

export function isAdmin(env, user) {
  return !!user && (env.ADMIN_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).includes(String(user.email).toLowerCase());
}

export { html };
