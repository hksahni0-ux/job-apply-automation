# Video brief: JobBot customer promo (landscape)

A product video for job seekers. It sells JobBot, the web app at jobbotapp.pages.dev, not the story of how it was built. The look and the pipeline are the same as the walkthrough in `../linkedin-wide`: paper-and-marker editing, the same voice, the same music bed and the same captions.

- `script.json` holds the voiceover.
- `tts.py` makes the voice and word timings. It is the same as in the walkthrough.
- `music.mjs` makes the music bed. It is the same as in the walkthrough.
- `video.html` holds the scenes.
- `serve.py` serves the real web app with sample data.
- `demo_api.py` holds that sample data.
- `render.py` renders the MP4 and the thumbnail.

```
python tts.py
OUT=build/music.wav node music.mjs <duration> <setup start> <trial start>   # from build/timing.json
python render.py --stills 0 25 57      # preview frames
python render.py                       # jobbot-promo.mp4 + jobbot-promo-thumbnail.png
```

Build the app first with `npm run build` in `web/`. The render uses `web/dist`.

## Format
- **Size and length:** 1920×1080, about 94 s, 30 fps, H.264, with the voice and a quiet music bed (AAC).
- **Voice:** `en-US-AndrewMultilingualNeural` at +4% speed.

## What's real and what's a copy
**Real:** the app scenes are the actual JobBot web app (`web/dist`) in iframes. `serve.py` answers its API from `demo_api.py`. Every app scene is driven through the real page:
- **Profile & CV:** a real file goes into the CV input, and the page shows what it "read".
- **Job preferences:** the page scrolls through work mode, countries and job titles.
- **Dashboard:**
  - the rows show their keyword-match chips;
  - the "Senior Data Analyst" row is clicked and opens the real detail panel, with the match block and the CV / Cover letter buttons;
  - the "Skills employers keep asking for" card is shown.
- **Hook:** the screenshot of the real dashboard.

**Copies:**
- the job ad beside the tailored CV and cover letter;
- the employer's application form with the Gmail security-code notification.

## Sample data
Every person, company and number is made up, and none comes from the real bot:
- **Candidate:** Alex Morgan, a data analyst in Dublin, on the Pro plan.
- **Applications:** 112 this month, out of 150; 1 of 6 today; 48 in the queue; 5 replies, 4 of them about interviews.
- **Keyword match:** 48% → 79% for Lumen Analytics, Senior Data Analyst. The other rows are in the 39–55 → 71–86 range. These numbers are the same as the website's example data.
- **Skills report:** dbt in 21 of 40 jobs, Snowflake in 17, A/B testing in 12, Looker in 9, Airflow in 7.
- **Free trial:** 10 applications in 3 days, no card (config/plans.json).

## Scenes
| # | Screen | Voiceover |
|---|---|---|
| 0 | Hook card (the first frame and thumbnail): headline, a tilted shot of the real dashboard with "This month 112/150" circled, a "112 sent" sticky note, the creator's byline | Job hunting is a full-time job… |
| 1 | A stack of application forms dealt one by one, the counter running to 50, a "2 replies" sticky note | Every application means rewriting your CV… |
| 2 | Slam card: "Set it up once. It applies for you." | So set JobBot up once… |
| 3 | 01/04: the real Profile & CV page (the CV is uploaded and read), then Job preferences | Upload your CV… |
| 4 | 02/04: the job ad and the tailored CV (48 → 79%, A/B testing struck out as "not added"), then the cover letter typed | For every job that fits… |
| 5 | 03/04: the form filled in, the Gmail code, a SUBMITTED stamp, the thank-you page | It fills in the form… |
| 6 | 04/04: the real dashboard; the match chip underlined; the row opened; the CV and cover-letter buttons circled | Every application lands on your dashboard… |
| 7 | The real skills report card, with a "Pro & Max" sticky note | On Pro, it even shows… |
| 8 | Paper checklist: never makes things up / skills you lack stay off / unsure? it asks you | And it never makes things up… |
| 9 | **New outro frame:** "Try JobBot free", jobbotapp.pages.dev, 10 applications · 3 days · no card, a QR code to the app | Try it free at JobBotApp dot pages dot dev… |
| 10–11 | Standard outro: Book a live demo, then the creator card with QR (see the memory note on the standard outro) | Or book a live demo… / Designed and built by… |
