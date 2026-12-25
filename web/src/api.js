// The JSON API behind the React app (web/app). Reads are written here; saves reuse
// the existing form handlers in app.js / admin.js, whose "redirect with ?ok= or
// ?err=" answers are turned into JSON by asJson().
import { db, html, UNANSWERED } from './lib.js';
import { COUNTRIES } from './countries.js';
import starter from '../../config/common_questions.json';
import plansCfg from '../../config/plans.json';
import * as app from './app.js';
import * as admin from './admin.js';
import * as scheduler from './scheduler.js';
import { getRates, visitorCurrency, localEstimate, usd, eurDue, eur } from './money.js';
import { emailCodesEnabled } from './auth.js';
import { publicChat, appChat } from './chat.js';

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

// A legacy handler's redirect ("/app/x?ok=Saved.") as { ok, message } (plus redirect
// when it leaves the page, e.g. after deleting the account). Cookies pass through.
async function asJson(res) {
  const loc = res.headers.get('Location');
  const headers = {};
  const cookie = res.headers.get('Set-Cookie');
  if (cookie) headers['Set-Cookie'] = cookie;
  if (!loc) return res;
  const u = new URL(loc, 'https://x');
  if (u.searchParams.has('err')) return json({ ok: false, message: u.searchParams.get('err') }, 200, headers);
  if (u.searchParams.has('ok')) return json({ ok: true, message: u.searchParams.get('ok') }, 200, headers);
  return json({ ok: true, redirect: u.pathname + u.search }, 200, headers);
}

const plural = (n, w) => `${n} ${w}${Number(n) === 1 ? '' : 's'}`;

// ------------------------------------------------------------------ public

async function publicInfo(request, env) {
  const [rates, local] = [await getRates(), visitorCurrency(request)];
  return json({
    appName: env.APP_NAME, tagline: env.TAGLINE || '', contact: env.CONTACT_EMAIL || '', currency: local, emailCodes: emailCodesEnabled(env), turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
    plans: planCards(local, rates), trial: trialInfo(), everyPlan: plansCfg.included_in_every_plan || [],
  });
}

// What each paid plan is shown with on the pricing pages: prices and what it includes.
// The core of every plan, spelled out on the first (cheapest) card; the others start
// "Everything in <previous plan>, plus:" and list only what they add.
const CORE = ['A CV and cover letter tailored to every job, written for ATS keyword searches', 'Honest answers, never made up',
  'Employers\' own career sites, any field or country', 'Gmail security codes entered for you',
  'A keyword-match score on every CV, before and after tailoring'];

function planCards(local, rates) {
  return app.PAID.map(([id, p], i) => {
    const f = app.features(id);
    const prev = i > 0 ? app.PAID[i - 1] : null;
    const pf = prev ? app.features(prev[0]) : null;
    const more = (k) => !pf || f[k] !== pf[k];  // only what this plan adds over the one before
    const replies = f.reply_tracking === 0 ? null : `Spots employers' replies on ${f.reply_tracking === null ? 'all your' : `your ${f.reply_tracking} latest`} applications`;
    return {
      id, name: p.name, price: usd(p.price_monthly), priceQuarter: usd(p.price_quarterly),
      local: localEstimate(p.price_monthly, local, rates) || '', perDay: p.applications_per_day, perMonth: p.applications_per_month,
      features: f, save: quarterSaving(p),
      lead: prev ? `Everything in ${prev[1].name}, plus:` : null,
      highlights: [
        `${p.applications_per_day} applications a day (up to ${p.applications_per_month} a month)`,
        ...(prev ? [] : CORE),
        more('apply_yourself') ? (f.apply_yourself === null ? '"Apply yourself": unlimited' : `"Apply yourself": up to ${f.apply_yourself} jobs a month, CV and cover letter ready`) : null,
        more('alerts') && f.alerts ? 'Email alerts and a weekly summary' : null,
        more('reply_tracking') ? replies : null,
        more('export') && f.export ? 'Spreadsheet export' : null,
        more('skills_report') && f.skills_report ? 'Skills report: what employers keep asking for that your CV doesn\'t show yet' : null,
        more('priority') && f.priority ? 'Priority: your applications go out first each hour' : null,
        more('setup_call') && f.setup_call ? 'A one-to-one setup call to get you started' : null,
        more('assistant_messages_per_day') ? `AI assistant: ${f.assistant_messages_per_day === null ? 'unlimited' : f.assistant_messages_per_day} messages a day` : null,
      ].filter(Boolean),
    };
  });
}

// How much cheaper 3 months paid once is than three single months, as a whole percent.
const quarterSaving = (p) => (p.price_quarterly ? Math.round((1 - p.price_quarterly / (3 * p.price_monthly)) * 100) : 0);

function trialInfo() {
  const t = app.PLANS.trial || {};
  const auto = t.applications_total || t.applications_per_month || 5;
  const self = (t.features || {}).apply_yourself || 0;
  return { days: t.days || 3, auto, self, applications: auto + self };
}

// ------------------------------------------------------------------ signed in

async function me(request, env, user) {
  const st = app.planStatus(user);
  const waiting = await db(env).one(`select count(distinct q.job_id)::int as n from pending_questions q join user_jobs j
    on j.user_id = q.user_id and j.job_id = q.job_id where q.user_id = $1 and j.status = 'needs_manual' and ${UNANSWERED}`, [user.id]);
  return json({
    appName: env.APP_NAME, tagline: env.TAGLINE || '',
    user: { email: user.email, name: user.name || '', status: user.status, plan: user.plan,
            photo: user.photo_at ? `/api/photo?v=${new Date(user.photo_at).getTime()}` : null },
    plan: { name: st.plan.name, text: st.text, active: st.active, perDay: st.plan.applications_per_day, perMonth: st.plan.applications_per_month },
    admin: app.isAdmin(env, user), waiting: waiting?.n || 0, features: app.features(user),
  });
}

async function dashboard(request, env, user) {
  const d = db(env);
  const url = new URL(request.url);
  const filter = app.listFilter(url);
  const PER = 25;
  const [s, kinds, cv, stats, facets, activity, now] = await Promise.all([
    app.settingsOf(d, user.id), app.secretKinds(d, user.id),
    d.one('select uploaded_at, processed_at, error from user_files where user_id = $1 and kind = $2', [user.id, 'cv']),
    d.one(`select
       (select count(*)::int from applications where user_id = $1 and mode = 'live' and outcome = 'applied' and created_at >= date_trunc('day', now())) as today,
       (select count(*)::int from applications where user_id = $1 and mode = 'live' and outcome = 'applied' and created_at >= date_trunc('month', now())) as month,
       (select count(*)::int from applications where user_id = $1 and mode = 'live' and outcome = 'applied') as total,
       (select count(*)::int from user_jobs where user_id = $1 and status = 'queued') as queued,
       (select count(distinct q.job_id)::int from pending_questions q join user_jobs j on j.user_id = q.user_id and j.job_id = q.job_id
         where q.user_id = $1 and j.status = 'needs_manual' and ${UNANSWERED}) as waiting,
       (select count(*)::int from saved_answers where user_id = $1 and job_id is null and source = 'common') as starter_done,
       (select count(*)::int from user_jobs where user_id = $1 and response is not null) as replies,
       (select count(*)::int from usage_events where user_id = $1 and kind = 'apply_yourself'
          and ($2 or created_at >= date_trunc('month', now()))) as self_used`, [user.id, !!app.PLANS[user.plan]?.applications_total]),
    app.jobFacets(d, user.id, filter),
    d.q(`select to_char(created_at, 'YYYY-MM-DD') as day, count(*) filter (where outcome in ('applied', 'applied_self'))::int as sent,
                count(*) filter (where outcome not in ('applied', 'applied_self'))::int as other
         from applications where user_id = $1 and mode = 'live' and created_at > now() - interval '30 days' group by 1`, [user.id]),
    // the job a run is applying to right now (jobbot/pg.py set_activity); ignored once stale
    d.one("select value from meta where scope = $1 and key = 'now_applying'", [String(user.id)]),
  ]);
  const rows = await app.jobRows(d, user.id, filter, PER + 1, (filter.page - 1) * PER);
  const gaps = app.features(user).skills_report ? await app.skillGaps(d, user.id, s.skills) : null;
  const personal = s.profile.personal || {};
  const steps = [
    { done: !!(s.profile.work_experience || []).length, label: 'Upload your CV', href: '/app/profile',
      hint: cv && cv.error ? `Couldn't read it: ${cv.error}` : cv && !cv.processed_at ? 'Uploaded — read on the next run (within the hour).' : 'The bot reads your experience from it.' },
    { done: !!(personal.full_name && personal.email && personal.phone && personal.country), label: 'Add your contact details and country', href: '/app/profile', hint: '' },
    { done: user.plan === 'owner' || kinds.has('nvidia_api_key') || kinds.has('groq_api_key'), label: 'Add your free NVIDIA AI key', href: '/app/keys', hint: 'Two minutes, no card.' },
    { done: Object.keys(s.preferences || {}).length > 0, label: 'Choose the jobs you want', href: '/app/preferences', hint: '' },
    { done: stats.starter_done >= 8, label: 'Answer the common application questions', href: '/app/answers', hint: `${stats.starter_done} of ${starter.questions.length} answered` },
    { done: kinds.has('gmail_refresh_token'), label: 'Connect your Gmail (optional)', href: '/app/email', hint: 'Some job sites email a code before they accept an application.' },
  ];
  const st = app.planStatus(user);
  const days = (dt) => Math.floor((Date.now() - new Date(dt).getTime()) / 86400000);
  return json({
    first: personal.first_name || '', plan: { text: st.text, active: st.active, perDay: st.plan.applications_per_day, perMonth: st.plan.applications_per_month },
    status: user.status, botNote: st.active ? user.bot_note || '' : '', stats, activity, steps, ready: steps.slice(0, 3).every((x) => x.done),
    facets,
    now: (() => {
      try {
        const a = now && JSON.parse(now.value);
        return a && Date.now() - new Date(a.started_at).getTime() < 25 * 60000 ? { company: a.company, title: a.title, startedAt: a.started_at } : null;
      } catch { return null; }
    })(),
    // runs start on the hour, 03:00-22:00 UTC (wrangler.toml crons), unless applying is paused
    nextRun: (() => {
      const t = new Date(); t.setUTCMinutes(0, 0, 0); t.setUTCHours(t.getUTCHours() + 1);
      if (t.getUTCHours() > 22 || t.getUTCHours() < 3) { if (t.getUTCHours() > 22) t.setUTCDate(t.getUTCDate() + 1); t.setUTCHours(3); }
      return t.toISOString();
    })(),
    filter: { st: filter.st, wm: filter.wm, c: filter.c, rt: filter.rt, q: filter.q, from: filter.from, to: filter.to, v: filter.v, o: filter.o, page: filter.page }, more: rows.length > PER,
    gaps: gaps ? { locked: false, ...gaps } : { locked: true, jobs: 0, top: [] },
    selfCap: app.features(user).apply_yourself, selfUsed: stats.self_used, selfPeriod: app.PLANS[user.plan]?.applications_total ? 'trial' : 'month',
    rows: rows.slice(0, PER).map((r) => ({
      id: r.job_id, at: r.updated_at, cat: r.cat, label: r.cat === 'interview' && r.response === 'offer' ? 'Offer' : app.CAT[r.cat].label,
      tag: r.cat === 'yourself' ? app.selfReasonParts(r.reason)[0] : '', company: r.company || '', title: r.title || '', location: r.location || '', url: r.url || '', applyUrl: r.apply_url || r.url || '',
      hasCv: r.has_materials, hasLetter: r.has_letter,
      info: r.cat === 'yourself' ? app.selfReasonParts(r.reason)[1] : r.cat === 'other' ? app.whyNot(r) : r.cat === 'retrying' ? app.retryReason(r) : '',
      fit: r.fit_score ?? null, sentAt: r.outcome === 'applied' || r.status === 'applied_self' ? r.created_at : null,
      match: r.ats_after == null ? null : { before: r.ats_before ?? r.ats_after, after: r.ats_after,
               missing: (r.missing_keywords || '').split(',').map((k) => k.trim()).filter(Boolean).slice(0, 12) },
      response: r.response, responseAt: r.response_at, responseSubject: r.response_subject || '',
      followUp: (r.cat === 'submitted' || r.cat === 'by_you') && !r.response && days(r.created_at) >= app.FOLLOW_UP_DAYS ? days(r.created_at) : 0,
    })),
  });
}

async function profile(request, env, user) {
  const d = db(env);
  const [s, cv] = await Promise.all([app.settingsOf(d, user.id),
    d.one('select filename, uploaded_at, processed_at, error from user_files where user_id = $1 and kind = $2', [user.id, 'cv'])]);
  const f = s.facts || {};
  return json({
    personal: s.profile.personal || {}, citizenships: f.citizenships || [], authorized: f.authorized_countries || [],
    cv: cv ? { filename: cv.filename, uploadedAt: cv.uploaded_at, read: !!cv.processed_at && cv.processed_at >= cv.uploaded_at, error: cv.error || '' } : null,
    roles: (s.profile.work_experience || []).map((r) => ({ title: r.title || '', company: r.company || '', start: r.start || '', end: r.end || '' })),
    education: (s.profile.education || []).map((e) => ({ degree: e.degree || '', institution: e.institution || '' })),
    countries: COUNTRIES,
  });
}

async function preferences(request, env, user) {
  const s = await app.settingsOf(db(env), user.id);
  const f = app.features(user);
  return json({ prefs: s.preferences || {}, perDay: app.planStatus(user).plan.applications_per_day, countries: COUNTRIES,
                limits: { only_companies: f.only_companies, countries: f.countries, job_titles: f.job_titles }, planName: app.planStatus(user).plan.name });
}

async function answers(request, env, user) {
  const d = db(env);
  const [pending, saved, s] = await Promise.all([
    d.q(`select q.job_id, q.qkey, q.label, q.type, q.options, q.description, p.company, p.title, p.url
         from pending_questions q join user_jobs j on j.user_id = q.user_id and j.job_id = q.job_id join postings p on p.id = q.job_id
         where q.user_id = $1 and j.status = 'needs_manual' and ${UNANSWERED} order by q.created_at, q.job_id`, [user.id]),
    d.q(`select a.id, a.question, a.question_norm, a.answer, a.job_id, a.company, a.source, j.status = 'needs_manual' as next_run
         from saved_answers a left join user_jobs j on j.user_id = a.user_id and j.job_id = a.job_id
         where a.user_id = $1 order by a.saved_at desc`, [user.id]),
    app.settingsOf(d, user.id),
  ]);
  const common = new Map(saved.filter((a) => !a.job_id).map((a) => [a.question_norm, a.answer]));
  const norm = (t) => (t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const opts = (o) => (o || []).map((x) => (typeof x === 'string' ? x : x.label || x.value || '')).filter(Boolean);
  return json({
    pending: pending.map((q) => ({ job: q.job_id, key: q.qkey, label: q.label, type: q.type, options: opts(q.options), description: q.description || '',
                                   company: q.company, title: q.title, url: q.url })),
    common: starter.questions.map((q, i) => ({ i, section: q.section, question: q.question, type: q.type, options: opts(q.options), answer: common.get(norm(q.question)) || '' })),
    own: saved.filter((a) => a.job_id || a.source === 'own').map((a) => ({ id: a.id, question: a.question, answer: a.answer, company: a.company || '',
                                                                       nextRun: !!a.next_run })),
    skills: s.skills || [],
  });
}

async function keys(request, env, user) {
  const kinds = await app.secretKinds(db(env), user.id);
  return json({ keys: Object.entries(app.KEYS).map(([kind, k]) => ({ kind, label: k.label, required: k.required, get: k.get, help: k.help, saved: kinds.has(kind) })),
                owner: user.plan === 'owner' });
}

async function email(request, env, user) {
  const d = db(env);
  const [kinds, s] = await Promise.all([app.secretKinds(d, user.id), app.settingsOf(d, user.id)]);
  const st = s.settings || {};
  return json({ connected: kinds.has('gmail_refresh_token'), gmail: st.gmail_address || '', appEmail: (s.profile.personal || {}).email || '',
                alerts: st.alerts !== false && app.features(user).alerts, trackReplies: st.track_replies === true,
                plan: { alerts: app.features(user).alerts, replyTracking: app.features(user).reply_tracking, name: app.planStatus(user).plan.name } });
}

async function billing(request, env, user) {
  const d = db(env);
  const [bank, payments, rates] = await Promise.all([
    d.one(`select value from meta where scope = 'web' and key = 'bank_details'`),
    d.q('select created_at, plan, term, amount, currency, status, period_end from payments where user_id = $1 order by created_at desc limit 20', [user.id]),
    getRates(),
  ]);
  const local = visitorCurrency(request);
  const st = app.planStatus(user);
  return json({
    text: st.text, active: st.active, current: user.plan, bank: bank?.value || '', contact: env.CONTACT_EMAIL || '',
    plans: planCards(local, rates), everyPlan: plansCfg.included_in_every_plan || [],
    options: app.PAID.flatMap(([id, p]) => [['monthly', '1 month', p.price_monthly], ['quarterly', '3 months', p.price_quarterly]]
      .map(([term, label, price]) => ({ value: `${id}:${term}`, label: `${p.name}, ${label}${term === 'quarterly' && quarterSaving(p) ? ` (save ${quarterSaving(p)}%)` : ''}`, eur: eur(eurDue(price, rates)), usd: usd(price) }))),
    payments: payments.map((p) => ({ at: p.created_at, plan: app.PLANS[p.plan]?.name || p.plan, term: p.term, amount: `${p.currency} ${p.amount}`, status: p.status, until: p.period_end })),
  });
}

async function adminData(request, env) {
  const d = db(env);
  const [pending, users, bank, sched] = await Promise.all([
    d.q(`select p.id, p.created_at, p.plan, p.term, p.amount, p.currency, p.price, p.price_currency, p.reference, p.note, u.email
         from payments p join app_users u on u.id = p.user_id where p.status = 'pending' order by p.created_at`),
    d.q(`select u.id, u.email, u.name, u.plan, u.status, u.created_at, u.trial_ends_at, u.paid_until, u.bot_note,
                (select count(*)::int from applications a where a.user_id = u.id and a.mode = 'live' and a.outcome = 'applied'
                 and a.created_at >= date_trunc('month', now())) as month_applied
         from app_users u order by u.created_at desc limit 500`),
    d.one(`select value from meta where scope = 'web' and key = 'bank_details'`),
    scheduler.status(env),
  ]);
  return json({
    plans: Object.entries(app.PLANS).map(([id, p]) => ({ id, name: p.name })), bank: bank?.value || '', repo: env.GITHUB_REPO,
    schedule: { paused: !!sched.paused, last: sched.last || null },
    pending: pending.map((p) => ({ ...p, planName: app.PLANS[p.plan]?.name || p.plan })),
    users: users.map((u) => ({ ...u, planText: app.planStatus(u).text })),
  });
}

// ------------------------------------------------------------------ routing

const GET = {
  '/api/me': me, '/api/dashboard': dashboard, '/api/profile': profile, '/api/preferences': preferences, '/api/answers': answers,
  '/api/keys': keys, '/api/email': email, '/api/billing': billing,
  '/api/applications.csv': app.applicationsCsv, '/api/self/file': app.selfFile, '/api/photo': app.photo, '/api/email/connect': app.gmailConnect,
};
const POST = {
  '/api/pause': (r, e, u) => app.setPaused(e, u, true), '/api/resume': (r, e, u) => app.setPaused(e, u, false),
  '/api/self': app.selfAction, '/api/profile': app.saveProfile, '/api/profile/cv': app.uploadCv, '/api/delete': app.deleteAccount,
  '/api/account/photo': app.uploadPhoto, '/api/account/photo/delete': app.deletePhoto, '/api/preferences': app.savePreferences,
  '/api/answers/jobs': app.saveJobAnswers, '/api/answers/common': app.saveCommonAnswers, '/api/answers/own': app.saveOwnAnswer,
  '/api/answers/delete': app.deleteAnswer, '/api/answers/skills': app.saveSkills, '/api/skills/add': app.addSkill, '/api/keys': app.saveKey,
  '/api/email/disconnect': app.gmailDisconnect, '/api/email/alerts': app.saveAlerts, '/api/billing': app.submitPayment,
};
const ADMIN_POST = {
  '/api/admin/payment': admin.decidePayment, '/api/admin/bank': admin.saveBank, '/api/admin/user': admin.updateUser, '/api/admin/scheduler': admin.schedulerAction,
};

export async function handle(request, env, user) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  if (path === '/api/public' && request.method === 'GET') return publicInfo(request, env);
  if (path === '/api/chat/public' && request.method === 'POST') return publicChat(request, env);
  if (!user) return json({ ok: false, error: 'signed_out' }, 401);
  if (path === '/api/chat' && request.method === 'POST') return appChat(request, env, user);
  if (request.method === 'GET' && GET[path]) return GET[path](request, env, user);
  if (request.method === 'POST' && POST[path]) return asJson(await POST[path](request, env, user));
  if (app.isAdmin(env, user)) {
    if (request.method === 'GET' && path === '/api/admin') return adminData(request, env);
    if (request.method === 'POST' && ADMIN_POST[path]) return asJson(await ADMIN_POST[path](request, env, user));
    const proof = path.match(/^\/api\/admin\/proof\/([0-9a-f-]{36})$/);
    if (proof && request.method === 'GET') return admin.paymentProof(env, proof[1]);
  }
  return json({ ok: false, error: 'not_found' }, 404);
}

export { plural, html };
