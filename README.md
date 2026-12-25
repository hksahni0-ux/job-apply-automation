# Job Agent: automated job applications, as a service

An AI agent that finds jobs that fit each user's CV, tailors a CV and cover letter to each one, fills in and submits the application form, and tracks every application. Users sign in to a web app, upload their CV, choose the jobs they want and bring their own free AI key; the bot applies for them every day.

[![Product video (sample data)](marketing/customer-promo/jobbot-promo-thumbnail.png)](marketing/customer-promo/jobbot-promo.mp4)

## What it does

| Step | How |
|---|---|
| **Find** | ~16,000 company job boards on Greenhouse, Lever, Ashby, Workable, Recruitee, Breezy, Pinpoint and Personio, read through each system's free public API, plus daily discovery of new boards. No scraping, no logins. |
| **Screen** | Per user: a title/location/preference filter, then an LLM check (remote and open to where they live, or in a country they can work in, or abroad unless the posting rules out visa sponsorship; fit score 0-100), then an ATS keyword gate. |
| **Tailor** | Rewrites the CV in the job's own wording using only what the CV and portfolio back up; every changed line is fact-checked. |
| **Write** | A cover letter for the company, citing the most relevant experience. |
| **Apply** | Fills the form in Chrome with Playwright from the user's CV, details and saved answers; reads emailed security codes through Gmail; counts an application only when the site confirms it. |
| **Track** | Everything in Postgres (Neon). The dashboard lists one row per job with filters (status, country, job site); jobs the bot can't submit (CAPTCHA, account needed) wait under "Apply yourself" with their tailored CV and cover letter. With Gmail connected (opt-in), employers' replies are spotted (`jobbot/replies.py`) and a weekly summary lands in the inbox (`jobbot/alerts.py`). |

It never invents a skill or an answer: a question it has no facts for goes to the user's **Questions** page, and the job is applied to once they answer. CAPTCHAs and bot checks are skipped, never bypassed. It doesn't apply through LinkedIn or Indeed.

## Architecture

```
Web app (Cloudflare Worker, web/)                    GitHub Actions: job-bot (jobbot.yml)
  sign-in, setup, dashboard, plans, admin             shared board fetch, then a turn per user:
  hourly cron ──(workflow_dispatch)───────────────▶   screen → tailor → apply (their own AI key)
          │                                                     │
          └──────────────── Neon Postgres (shared) ◀────────────┘
```

- **Users:** Google sign-in; a free trial of 10 applications within 3 days (5 sent automatically, 5 prepared to send yourself; no card), then Starter / Pro / Max (3 / 6 / 10 applications a day), paid by bank transfer and confirmed on the admin page.
- **Per-user data:** CV profile, contact details and right to work, preferences, saved answers, encrypted API keys and Gmail token (`user_settings`, `saved_answers`, `user_secrets`). Job postings are shared; each user has their own verdicts (`user_jobs`).
- **Pacing:** one application per run per user, during the job's region's working hours, within the plan's daily cap and two per company per 30 days.
- **Models:** each user's own NVIDIA key (Groq optional), with a fallback chain (`config/llm.json`).

## Repository map

| Path | What |
|---|---|
| `run_daily.py` | The command-line tool (`tick`, `run`, `status`, `requeue`, `retry`, `import-cv`, …) |
| `jobbot/` | Discovery, screening, the candidate's countries (`candidate.py`), tailoring, form filling (`apply/`), Gmail, pacing, the database (`pg.py`, `db.py`), per-user context (`context.py`) |
| `web/` | The customer web app on Cloudflare: `web/app` is the React front end (Vite, Tailwind, shadcn/ui; `npm run dev` there), `web/src` the Worker — JSON API (`api.js`), Google sign-in, Gmail connect, legal pages, the hourly scheduler. Deploy with `npm run deploy` in `web/` (builds the app, then deploys). |
| `db/migrations/` | The Postgres schema, applied with `scripts/migrate.py` |
| `config/` | Bot settings, plans, the model chain, starter questions; the owner's CV and facts |
| `scripts/` | `migrate.py`, `import_sqlite.py`, `sync_portfolio.py`, `gmail_auth.py` |
| `marketing/customer-promo/` | The JobBot product video (sample data only) and its sources |

## Setup and operation

- **Run, configure and troubleshoot:** [JOBBOT.md](JOBBOT.md)
- **Web app secrets:** listed in [web/wrangler.toml](web/wrangler.toml)

## Privacy

This repository is private: it holds a real CV, contact details and application history. The marketing video in `marketing/` uses invented sample data only.
