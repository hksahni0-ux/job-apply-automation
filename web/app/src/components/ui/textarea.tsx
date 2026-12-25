import * as React from "react"
import { cn } from "cn"

// Starts at its normal height and grows with what's typed, up to about 14 lines, then
// scrolls (sized in script, so it behaves the same in every browser).
function Textarea({ className, onInput, ...props }: React.ComponentProps<"textarea">) {
  const ref = React.useRef<HTMLTextAreaElement>(null)
  const fit = React.useCallback(() => {
    const el = ref.current
    if (!el) return
    el.style.height = "auto"
    const max = 320
    el.style.height = `${Math.min(el.scrollHeight + 2, max)}px`
    el.style.overflowY = el.scrollHeight + 2 > max ? "auto" : "hidden"
  }, [])
  React.useLayoutEffect(fit, [fit, props.value])
  return (
    <textarea
      ref={ref}
      data-slot="textarea"
      onInput={(e) => { fit(); onInput?.(e) }}
      className={cn(
        "flex min-h-16 w-full resize-none rounded-lg border border-input bg-transparent px-2.5 py-2 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
