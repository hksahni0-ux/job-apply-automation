import { cn } from '@/lib/utils'

// The JobBot robot (public/brand, cut from the logo artwork) and the wordmark.
export function Robot({ size = 32, className }: { size?: number; className?: string }) {
  return <img src={size > 64 ? '/brand/mascot-192.png' : '/brand/mascot-64.png'} width={size} height={size} alt="" className={cn('shrink-0 select-none', className)} draggable={false} />
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn('font-heading text-xl font-extrabold tracking-tight', className)}>
      Job<span className="text-primary">Bot</span>
    </span>
  )
}

export function Brand({ tagline = true, className }: { tagline?: boolean; className?: string }) {
  return (
    <span className={cn('flex items-center gap-2.5', className)}>
      <Robot size={36} />
      <span className="leading-tight">
        <Wordmark />
        {tagline && <span className="block text-xs text-muted-foreground">Your CV. More opportunities.</span>}
      </span>
    </span>
  )
}
