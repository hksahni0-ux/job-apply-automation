import { motion } from 'motion/react'
import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'

// A page's header: the page's icon, title, one line, and its main actions on the right.
// Its look (jb-hero*) is set in index.css.
export function PageHeader({ title, description, actions, eyebrow, icon: Icon }: {
  title: ReactNode; description?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode; icon?: LucideIcon
}) {
  return (
    <div className="jb-hero">
      <div className="relative flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 items-start gap-4">
          {Icon && <span className="jb-hero-icon"><Icon /></span>}
          <div className="min-w-0">
            {eyebrow && <div className="jb-hero-eyebrow mb-1 text-sm">{eyebrow}</div>}
            <h1 className="font-heading text-3xl font-bold tracking-tight">{title}</h1>
            {description && <p className="jb-hero-desc mt-1.5 max-w-2xl">{description}</p>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  )
}

// Children fade and rise in one after another.
export function Stagger({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <motion.div className={className} initial="hidden" animate="show" variants={{ show: { transition: { staggerChildren: 0.06 } } }}>
      {children}
    </motion.div>
  )
}

export function Rise({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <motion.div className={className} variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0, transition: { duration: 0.35, ease: [0.2, 0.7, 0.2, 1] } } }}>
      {children}
    </motion.div>
  )
}

// What a page shows when its data couldn't be loaded (server or network trouble): never an endless skeleton.
export function LoadFailed({ retry }: { retry: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-14 text-center">
      <p className="font-medium">This page didn't load</p>
      <p className="max-w-sm text-sm text-muted-foreground">The connection or the server had a hiccup. Your data is safe — try again.</p>
      <button type="button" onClick={retry} className="mt-1 rounded-md border px-4 py-2 text-sm font-medium hover:bg-muted">Try again</button>
    </div>
  )
}

export function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-10 w-64" />
      <div className="grid gap-4 md:grid-cols-3"><Skeleton className="h-32" /><Skeleton className="h-32" /><Skeleton className="h-32" /></div>
      <Skeleton className="h-72" />
    </div>
  )
}

export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('mx-auto w-full max-w-6xl space-y-6 px-4 py-6 md:px-8 md:py-8', className)}>{children}</div>
}
