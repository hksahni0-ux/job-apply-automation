# JobBot — Setup Guide

This guide walks you through signing in to JobBot, adding your CV and your free AI key, and choosing the jobs you want. Steps marked **(required)** are needed before JobBot can apply; everything else is optional and can be added later. Setting up takes about ten minutes, once.

You'll need a Google account (a Gmail address is best, because job sites email security codes there) and your CV as a Word (.docx) or PDF file, up to 3 MB. Screenshots use sample data for a made-up candidate, Alex Morgan.

---

## 1. Sign in and start your free trial **(required)**

![Sign-in page](screenshots/login.png)

1. Go to [jobbotapp.pages.dev](https://jobbotapp.pages.dev) and click **Start your free trial** (or **Sign in**). The 1½-minute video on the home page shows what happens next.
2. Click **Continue with Google** and choose your Google account. JobBot asks Google only for your name and email address.
3. You land on your dashboard, and your free trial has started: 10 applications within 3 days, no card needed.

The dashboard shows a setup checklist at the top. Each item links to the page that completes it, and is ticked when it's done.

## 2. Upload your CV and check your profile **(required)**

Open **Profile & CV** in the left menu. Every application is built from what's on this page.

![Profile & CV before an upload](screenshots/profile-upload.png)

1. Under **Your CV**, drop your CV file on the box or click **browse**.
2. JobBot reads it within the hour. **What JobBot read** then lists your roles and education; check that they're right. To change anything, fix your CV and upload it again; a new upload replaces the old one.
3. Under **Contact details**, fill in your full name, the email address employers should reply to, your phone number with its country code, your city and the country you live in. LinkedIn, GitHub and a website are optional.
4. Under **Right to work**, add every country whose passport you hold, and every country where you can already work without a visa. JobBot uses this to answer visa and sponsorship questions truthfully, and to pick jobs you can take.
5. Click **Save details**.

![Profile & CV after the CV is read](screenshots/profile-read.png)

## 3. Add your free NVIDIA AI key **(required)**

JobBot reads job posts, writes your cover letters and fills in forms with AI, using your own key. NVIDIA's key is free and takes about two minutes.

![AI keys page](screenshots/ai-key.png)

1. Open **Settings** (bottom of the left menu), then the **AI keys** tab.
2. Next to **NVIDIA API key**, click **Get a key**. This opens [build.nvidia.com](https://build.nvidia.com/settings/api-keys).
3. Sign in to NVIDIA (or create a free account), open **API Keys** and create a new key.
4. Copy the key; it starts with `nvapi-`.
5. Back in JobBot, paste it into the NVIDIA box and click **Test and save**. A green **Saved** badge shows it works.

A free Groq key (it starts with `gsk_`) can be added the same way, from [console.groq.com](https://console.groq.com/keys), as a backup for when NVIDIA is busy. Your keys are stored encrypted with AES-256.

## 4. Choose the jobs you want **(required)**

Open **Job preferences** in the left menu. Jobs are matched to your CV first; these choices narrow them down, and an empty list means "any".

![Job preferences](screenshots/preferences.png)

1. **Where & how:** pick your work modes (remote, hybrid, on-site), job types and seniority. Leave job type or seniority empty to accept any.
2. **Countries:** choose what to do about hybrid and on-site jobs in other countries — apply unless sponsorship is ruled out, only with sponsorship or relocation, or your own country only — then add the countries you want jobs in (up to 10).
3. **Job titles & companies:** your job titles are filled in from your CV; add or remove them freely (up to 15). A job matches when its title contains all the words of one of them. You can also skip titles containing a word (for example "Intern"), apply only to certain companies (up to 20), or list companies to never apply to, such as your current employer.
4. **Filters:** set how recent a posting must be, a minimum salary, and how many applications a day (up to your plan's limit).
5. Click **Save preferences**. Changes apply from the next run.

![Job titles & companies](screenshots/preferences-titles.png)

## 5. Answer the common application questions

Open **Questions** in the left menu. JobBot never invents an answer: what it can't find in your CV or on this page, it asks you, once.

![Questions page](screenshots/questions.png)

1. Under **Common application questions**, answer the questions most forms ask: years of experience, notice period, salary expectations and similar. There are 24, grouped by topic; answering at least 8 ticks the checklist item. Leave blank anything you'd rather answer job by job.
2. Click **Save answers**. Your answers are reused on every later form.
3. Under **Your skills**, add skills you really have that your CV doesn't spell out, then click **Save skills**. Tailored CVs can then list them, which raises your keyword match.

When a form asks something new later on, the job appears under **Waiting on you** at the top of this page. Answer it and the next run sends that application.

## 6. (Optional) Connect Gmail

Some job sites email a security code before they accept an application. With Gmail connected, JobBot reads that code and finishes the application itself; without it, those jobs go to your "Apply yourself" list.

![Email & alerts page](screenshots/gmail.png)

1. Open **Settings**, then the **Email & alerts** tab.
2. Click **Connect Gmail** and sign in to the Gmail account you entered as your application email in step 2 — the codes are sent there, so the two must match.
3. On Google's permission screen, allow access. You return to JobBot and see **Connected**.
4. Choose what JobBot does with your inbox: **Alerts and a weekly summary** (a short note when jobs wait for your answers, and once a week what went out), and **Spot employers' replies** (marks applications as interview, offer, rejection or reply, keeping only each email's subject line and date). Both depend on your plan.

Each code email is moved to Trash once it's been used, and you can remove JobBot's access at any time in your Google account.

## 7. Let it run, and check your dashboard

Once your CV, contact details and AI key are in, JobBot starts applying. It runs every hour, spaced through the working day of each job's country.

![Dashboard](screenshots/dashboard.png)

- **The four tiles** show applications sent today and this month (against your plan's limits), matched jobs waiting in your queue, and employer replies.
- **The applications list** has tabs for each status (Submitted, Interview or offer, Employer said no, Apply yourself, Needs your answers and more) and a search by company or job title.
- **Open any application** to see its keyword match, the skills it asked for that your CV doesn't show (click one you do have to add it), and to download the CV and cover letter that were sent.

![An application opened](screenshots/application-detail.png)

What needs you:

- **Needs your answers:** answer on the Questions page and the next run sends it.
- **Apply yourself:** the site needs a person (a CAPTCHA or an account). Download the tailored CV and cover letter, apply on the site, then click **I applied** (or **Not interested**).
- **No reply after 14 days:** the application shows a follow-up reminder.

Pause or resume at any time with the **Applying** button at the top right of every page.

## 8. Choose a plan

When your trial ends, or whenever you want more applications, open **Settings**, then **Plan & billing**.

![Plan & billing](screenshots/billing.png)

1. Pick **Starter** ($19 a month), **Pro** ($39) or **Max** ($69, which includes a one-to-one setup call). Paying for 3 months at once saves 15–16%.
2. JobBot shows the exact amount in euros at the day's exchange rate, and the bank details to send it to.
3. Make the bank transfer from your bank, from any country.
4. Upload the transfer receipt on the same page. Your plan starts as soon as the payment is confirmed, typically within one business day.

Nothing renews automatically: a plan simply ends after its month (or 3 months) unless you pay again. To change plan, choose the new one on the same page; an upgrade starts at once, with the days left on your current plan converted at its price, and a downgrade starts when your current plan ends.

## Troubleshooting

- **A red note on the dashboard, "JobBot needs something from you":** it names what's missing (your CV, contact details, AI key or job titles). Fix that item and the next run carries on.
- **"Your CV couldn't be read":** upload it again as a Word (.docx) or PDF file under 3 MB.
- **The NVIDIA key won't save:** copy the whole key, starting with `nvapi-`, with no spaces before or after, then click **Test and save** again.
- **No applications after a few hours:** check that the first three checklist items are ticked and that applying isn't paused. If your queue shows 0, widen your job titles, countries or work modes.
- **"This isn't your application email" on the Email page:** connect the Gmail inbox of the email address on your profile, or change the application email on Profile & CV to the Gmail you connected.

## Need help?

Ask the JobBot assistant (the robot at the bottom right of every page), email [hksahni0@gmail.com](mailto:hksahni0@gmail.com), or book a live demo at [calendly.com/prateeksahni/catchup](https://calendly.com/prateeksahni/catchup).
