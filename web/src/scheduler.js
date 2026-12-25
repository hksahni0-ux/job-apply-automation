// Starts the bot: a Cloudflare cron trigger (wrangler.toml [triggers]) fires
// hourly and dispatches the GitHub Actions workflow, as the Google Apps Script
// used to (GitHub's own cron is unreliable on this repo). The bot paces
// applications per user and region itself; this only wakes it up.
import { db } from './lib.js';

const WORKFLOW = 'jobbot.yml';

function gh(env, path, init = {}) {
  return fetch(`https://api.github.com/repos/${env.GITHUB_REPO}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`, Accept: 'application/vnd.github+json',
               'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'jobbot-web', ...(init.headers || {}) },
  });
}

async function getMeta(env, key) {
  return (await db(env).one(`select value from meta where scope = 'web' and key = $1`, [key]))?.value ?? null;
}

async function setMeta(env, key, value) {
  await db(env).q(`insert into meta (scope, key, value) values ('web', $1, $2)
                   on conflict (scope, key) do update set value = excluded.value`, [key, value]);
}

export async function activeRun(env) {
  for (const status of ['in_progress', 'queued']) {
    const res = await gh(env, `/actions/workflows/${WORKFLOW}/runs?status=${status}&per_page=1`);
    if (!res.ok) throw new Error(`GitHub ${res.status} listing runs`);
    const run = (await res.json()).workflow_runs?.[0];
    if (run) return run;
  }
  return null;
}

// Start a tick unless one is already running. Returns what happened, also kept for the admin page.
export async function dispatch(env, why) {
  let result;
  try {
    const active = await activeRun(env);
    if (active) {
      result = `skipped: a run is still ${active.status}`;
    } else {
      const res = await gh(env, `/actions/workflows/${WORKFLOW}/dispatches`, {
        method: 'POST', body: JSON.stringify({ ref: 'main', inputs: { args: 'tick' } }) });
      result = res.status === 204 ? 'started' : `failed: GitHub ${res.status} ${(await res.text()).slice(0, 150)}`;
    }
  } catch (err) {
    result = `failed: ${err.message}`;
  }
  await setMeta(env, 'scheduler_last', JSON.stringify({ at: new Date().toISOString(), why, result }));
  return result;
}

export async function onCron(env) {
  // a downgrade queued for when the current plan ends (admin.js decidePayment)
  await db(env).q(`update app_users set plan = next_plan, next_plan = null, plan_switch_at = null
                   where next_plan is not null and plan_switch_at <= now()`).catch((e) => console.error('plan switch', e.message));
  await tidy(env).catch((e) => console.error('tidy', e.message));
  if ((await getMeta(env, 'scheduler_paused')) === '1') return;
  await dispatch(env, 'hourly');
}

// Old sign-in records go: codes after a day, ended sessions after 30 days (once a day, at 03:00 UTC).
async function tidy(env) {
  if (new Date().getUTCHours() !== 3) return;
  const d = db(env);
  await d.q("delete from login_codes where created_at < now() - interval '1 day'");
  await d.q("delete from web_sessions where (revoked_at is not null or expires_at < now()) and created_at < now() - interval '30 days'");
}

export async function status(env) {
  const [paused, last] = await Promise.all([getMeta(env, 'scheduler_paused'), getMeta(env, 'scheduler_last')]);
  return { paused: paused === '1', last: last ? JSON.parse(last) : null };
}

export async function setPaused(env, paused) {
  await setMeta(env, 'scheduler_paused', paused ? '1' : '0');
}
