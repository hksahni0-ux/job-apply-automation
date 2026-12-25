import type { ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import { Settings } from 'lucide-react'
import { PageHeader } from '@/components/page'
import { SETTINGS } from '@/components/app-shell'
import { cn } from '@/lib/utils'

// The shared top of every Settings page: one title, then a row of tabs (one per page).
export function SettingsNav({ description, actions }: { description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="space-y-5">
      <PageHeader icon={Settings} eyebrow="Your account" title="Settings" description={description ?? 'Your account, AI keys, inbox and plan.'} actions={actions} />
      <nav className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0" aria-label="Settings">
        <div className="flex min-w-max gap-1 border-b">
          {SETTINGS.map((s) => (
            <NavLink key={s.to} to={s.to} end
              className={({ isActive }) => cn(
                'relative -mb-px inline-flex items-center gap-2 border-b-2 px-3 pt-1 pb-2.5 text-sm font-medium transition-colors',
                isActive ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
              )}>
              <s.icon className="size-4" />{s.label}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  )
}
