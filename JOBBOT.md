# Job bot -- running and operating it

The bot runs on GitHub Actions (`.github/workflows/jobbot.yml`). The web app's Cloudflare cron (`web/src/scheduler.js`) starts it every hour from 03:00 to 22:00 UTC, because GitHub's own cron schedule fired late or not at all on this repo; the Admin page has **Run now** and **Pause schedule**. All state is in Neon Postgres (`JOBBOT_DATABASE_URL`); without that variable the bot falls back to a single-user SQLite file (`output/jobbot.db`) for local tests.

## How a run works

1. **Discover** (once a day): new company boards from job sites and searches, saved to the shared `boards` table.
2. **Fetch** (every 3 hours, shared by all users): each board's open jobs from its system's free public API, within a 2-minute budget, rotating through the ~16,000 boards.
3. **Per user**, in fair turns (whoever applied least recently first), for users with a running trial or paid plan:
   - a newly uploaded CV is read into their profile with their own AI key; users missing a key, CV, contact details or job titles are skipped, and their dashboard says what to add
   - new postings pass a free title/location/preference filter; up to 25 a run get the AI check (fit score 0-100; 65+ by default, or the user's own minimum) and an ATS keyword gate
   - one job a run is applied to, if the plan's daily cap and the job region's working hours allow (India/APAC, Europe, Americas: 09:00-18:00 local), at most two per company per 30 days. For each job the bot answers the form from the CV, details and saved answers (asking the user for anything else), tailors and fact-checks the CV, writes a cover letter, fills the form in Chrome and counts it as applied only when the site confirms it.
4. **Record**: applications, runs and questions in the database; reports and the generated CVs/letters on the `bot-state` branch; form screenshots as run artifacts.

## Setup (once)

1. GitHub: Settings > Secrets and variables > Actions:
   - `JOBBOT_DATABASE_URL` (Neon, direct connection) and `JOBBOT_MASTER_KEY` (encrypts users' keys; same value as the web app's)
   - `JOBBOT_GOOGLE_CLIENT_ID` / `JOBBOT_GOOGLE_CLIENT_SECRET` (the web app's Google client, for users' Gmail)
   - the owner's AI keys: `NVIDIA_API_KEY` (required), `GROQ_API_KEY`, `OPENROUTER_API_KEY`
2. Settings > Actions > General > Workflow permissions: "Read and write permissions" (reports go to the `bot-state` branch).
3. Database schema: `python3 scripts/migrate.py` (reads `.env.local`; direct connection string).
4. Web app: `cd web && npx wrangler deploy`, with the secrets listed in `web/wrangler.toml`.

## Where things are

| What | Where |
|---|---|
| Users, settings, answers, jobs, applications, runs | Neon Postgres (`db/migrations/`) |
| Reports, generated CVs/letters | `bot-state` branch (`output/`), one force-pushed commit |
| Form screenshots | each workflow run's artifacts (kept 14 days) |
| Bot-wide settings: caps, pacing, working hours, filters | `config/jobbot.json` |
| Plans and prices | `config/plans.json` |
| Model chain | `config/llm.json` |
| Starter questions shown to users | `config/common_questions.json` |

## Commands

```bash
python3 run_daily.py tick             # what the workflow runs
python3 run_daily.py plan             # would a tick apply right now?
python3 run_daily.py run --dry-run    # one full cycle, ignore pacing, don't submit
python3 run_daily.py run --no-apply   # just find + screen
python3 run_daily.py requeue          # retry jobs stuck on a form question
python3 run_daily.py mark <job_id> queued --last-outcome failed --note "..."   # correct a record
python3 run_daily.py status           # pipeline counts, top queued, recent applications
python3 run_daily.py export           # output/jobbot_applications.csv
python3 run_daily.py gmailcheck       # can the bot read the owner's Gmail?
```

With the database configured, commands other than `tick` and `plan` act for the owner account. From GitHub: Actions > job-bot > Run workflow, with any of these arguments (e.g. `status`, `run --no-apply`).

## What it won't do

- solve CAPTCHAs, or get past Cloudflare/bot checks (the job is marked `needs_manual`)
- apply through LinkedIn/Indeed, which ban automation
- invent skills, or answer a required question it has no facts for
- one-off sign-ups like Mercor, Toptal and Crossover (do these by hand, once each)
