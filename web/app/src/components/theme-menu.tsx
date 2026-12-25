import { useTheme } from 'next-themes'
import { Check, Coffee, Monitor, Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

// Light, Warm (cream and amber, easy on the eyes in the evening), Dark, or the device's setting.
const THEMES = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'warm', label: 'Warm', icon: Coffee },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'Match device', icon: Monitor },
]

export function ThemeMenu() {
  const { theme = 'system', resolvedTheme, setTheme } = useTheme()
  const shown = THEMES.find((t) => t.id === (theme === 'system' ? resolvedTheme : theme)) || THEMES[0]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Choose a colour theme" title="Theme"><shown.icon /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        {THEMES.map((t) => (
          <DropdownMenuItem key={t.id} onSelect={() => setTheme(t.id)}>
            <t.icon /> {t.label}
            {theme === t.id && <Check className="ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
