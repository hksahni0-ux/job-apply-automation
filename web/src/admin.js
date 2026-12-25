// Admin (accounts in ADMIN_EMAILS): confirm bank-transfer payments against the
// bank statement, set the bank details customers see, and manage users.
import { db, esc, redirect, html } from './lib.js';
import { PLANS, planStatus } from './app.js';
import * as scheduler from './scheduler.js';

const fmt = (d) => (d ? new Date(d).toISOString().slice(0, 16).replace('T', ' ') : '');
const back = (msg) => redirect(`/admin?ok=${encodeURIComponent(msg)}`);
const backErr = (msg) => redirect(`/admin?err=${encodeURIComponent(msg)}`);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function decidePayment(request, env) {
  const f = await request.formData();
  const d = db(env);
  const id = String(f.get('id') || '');
  if (!UUID.test(id)) return backErr('Unknown payment.');
  const p = await d.one(`select * from payments where id = $1 and status = 'pending'`, [id]);
  if (!p) return back('Already decided.');
  if (f.get('decision') !== 'approve') {
    await d.q(`update payments set status = 'rejected', decided_at = now() where id = $1 and status = 'pending'`, [p.id]);
    return back('Payment rejected.');
  }
  // What actually arrived, from the bank statement: a short payment needs an explicit "approve anyway".
  const received = Number(String(f.get('received') || '').replace(/[^0-9.]/g, ''));
  if (!(received > 0)) return backErr('Enter the amount that arrived in your bank before approving.');
  if (received + 0.005 < Number(p.amount) && f.get('short_ok') !== '1') {
    return backErr(`Only €${received.toFixed(2)} arrived but €${Number(p.amount).toFixed(2)} was due (€${(Number(p.amount) - received).toFixed(2)} short). Ask the customer for the rest, or tick "approve anyway".`);
  }
  // Claim the payment first: a second click (or tab) finds it no longer pending and changes nothing.
  const claimed = await d.one(`update payments set status = 'approved', decided_at = now(), received = $2
                               where id = $1 and status = 'pending' returning user_id, plan, term`, [p.id, received]);
  if (!claimed) return back('Already decided.');
  const days = claimed.term === 'quarterly' ? 91 : 30;
  const cur = await d.one('select id, email, plan, paid_until, next_plan from app_users where id = $1', [claimed.user_id]);
  if (!cur) return back('Approved, but the account no longer exists.');
  const price = (id) => Number(PLANS[id]?.price_monthly || 0);
  const running = cur.plan !== 'trial' && cur.plan !== 'owner' && cur.paid_until && new Date(cur.paid_until) > new Date();
  let u, how;
  if (!running || cur.plan === claimed.plan) {
    // new, lapsed or same plan: a renewal adds to what's left; otherwise it starts today
    u = await d.one(`update app_users set plan = $2, status = 'active', next_plan = null, plan_switch_at = null,
                       paid_until = greatest(now(), coalesce(paid_until, now())) + make_interval(days => $3)
                     where id = $1 returning paid_until, email`, [cur.id, claimed.plan, days]);
    how = `is on ${PLANS[claimed.plan]?.name} until ${fmt(u.paid_until).slice(0, 10)}`;
  } else if (price(claimed.plan) > price(cur.plan)) {
    // upgrade: starts now; the days left on the cheaper plan are converted at the two prices
    const left = (new Date(cur.paid_until) - Date.now()) / 86400000;
    const credit = Math.max(0, left * price(cur.plan) / price(claimed.plan));
    u = await d.one(`update app_users set plan = $2, status = 'active', next_plan = null, plan_switch_at = null,
                       paid_until = now() + make_interval(secs => $3)
                     where id = $1 returning paid_until, email`, [cur.id, claimed.plan, Math.round((credit + days) * 86400)]);
    how = `upgraded to ${PLANS[claimed.plan]?.name} now (${Math.round(credit)} days carried over), until ${fmt(u.paid_until).slice(0, 10)}`;
  } else {
    // downgrade: the current plan runs to its end, then the cheaper one starts
    u = await d.one(`update app_users set status = 'active', next_plan = $2, plan_switch_at = paid_until,
                       paid_until = paid_until + make_interval(days => $3)
                     where id = $1 returning paid_until, plan_switch_at, email`, [cur.id, claimed.plan, days]);
    how = `keeps ${PLANS[cur.plan]?.name} until ${fmt(u.plan_switch_at).slice(0, 10)}, then ${PLANS[claimed.plan]?.name} until ${fmt(u.paid_until).slice(0, 10)}`;
  }
  await d.q('update payments set period_end = $2 where id = $1', [p.id, u.paid_until]);
  return back(`Approved: ${u.email} ${how}.`);
}

export async function paymentProof(env, id) {
  const p = await db(env).one(`select encode(proof, 'base64') as b64, proof_type from payments where id = $1`, [id]);
  if (!p || !p.b64) return html('Not found', 404);
  const bytes = Uint8Array.from(atob(p.b64), (c) => c.charCodeAt(0));
  // Images are shown in the browser, sandboxed; PDFs and anything else download (Chrome won't show a
  // PDF under a sandbox, and a downloaded file never runs on this site).
  const viewable = ['image/png', 'image/jpeg', 'image/webp'].includes(p.proof_type);
  return new Response(bytes, { headers: { 'Content-Type': viewable || p.proof_type === 'application/pdf' ? p.proof_type : 'application/octet-stream',
                                          'Content-Disposition': viewable ? 'inline' : `attachment; filename="receipt${p.proof_type === 'application/pdf' ? '.pdf' : ''}"`, 'X-Content-Type-Options': 'nosniff',
                                          'Content-Security-Policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'" } });
}

export async function saveBank(request, env) {
  const value = String((await request.formData()).get('bank') || '').slice(0, 2000);
  await db(env).q(`insert into meta (scope, key, value) values ('web', 'bank_details', $1)
                   on conflict (scope, key) do update set value = excluded.value`, [value]);
  return back('Bank details saved.');
}

export async function updateUser(request, env) {
  const f = await request.formData();
  const id = String(f.get('id') || '');
  const plan = String(f.get('plan') || '');
  const status = String(f.get('status') || '');
  const days = Math.max(0, Math.min(3650, Number(f.get('days')) || 0));
  if (!UUID.test(id) || !PLANS[plan] || !['active', 'paused', 'cancelled'].includes(status)) return back('Nothing changed.');
  const d = db(env);
  await d.q('update app_users set plan = $2, status = $3 where id = $1', [id, plan, status]);
  if (days) {
    const col = plan === 'trial' ? 'trial_ends_at' : 'paid_until';
    await d.q(`update app_users set ${col} = greatest(now(), coalesce(${col}, now())) + make_interval(days => $2) where id = $1`, [id, days]);
  }
  return back('User updated.');
}

export async function schedulerAction(request, env) {
  const action = String((await request.formData()).get('do') || '');
  if (action === 'run') return back(`Run now: ${await scheduler.dispatch(env, 'run now')}.`);
  if (action === 'pause' || action === 'resume') {
    await scheduler.setPaused(env, action === 'pause');
    return back(action === 'pause' ? 'Schedule paused.' : 'Schedule resumed.');
  }
  return back('Nothing changed.');
}
