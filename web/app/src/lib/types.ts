export type Me = {
  appName: string; tagline: string; admin: boolean; waiting: number
  features?: { export?: boolean; alerts?: boolean; weekly_summary?: boolean; skills_report?: boolean; priority?: boolean; assistant_messages_per_day?: number | null; reply_tracking?: number | null; only_companies?: number | null; countries?: number | null; job_titles?: number | null }
  user: { email: string; name: string; status: string; plan: string; photo: string | null }
  plan: { name: string; text: string; active: boolean; perDay: number; perMonth: number }
}
