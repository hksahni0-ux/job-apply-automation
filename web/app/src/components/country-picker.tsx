// Country pickers: a searchable multi-select (chosen countries shown as removable badges)
// and a single-select combobox for "country you live in". Both take the server's country list.
import { useState } from 'react'
import { ChevronsUpDown, Globe2, Plus, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

type MultiProps = {
  countries: string[]
  value: string[]
  onChange: (v: string[]) => void
  placeholder?: string
  emptyText?: string
  disabled?: boolean
  id?: string
}

export function CountryMultiPicker({ countries, value, onChange, placeholder = 'Add countries', emptyText = 'None chosen', disabled, id }: MultiProps) {
  const [open, setOpen] = useState(false)
  const chosen = new Set(value)
  const toggle = (c: string) => onChange(chosen.has(c) ? value.filter((x) => x !== c) : [...value, c])
  return (
    <div className={cn('space-y-2.5', disabled && 'pointer-events-none opacity-50')}>
      <div className="flex min-h-9 flex-wrap items-center gap-1.5">
        {value.map((c) => (
          <Badge key={c} variant="secondary" className="h-7 gap-1 rounded-md pr-1 pl-2.5 text-[13px]">
            {c}
            <button type="button" onClick={() => toggle(c)} aria-label={`Remove ${c}`}
              className="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground">
              <X className="size-3" />
            </button>
          </Badge>
        ))}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button id={id} type="button" variant="outline" size="sm" className="h-7 gap-1 border-dashed text-muted-foreground hover:text-foreground" disabled={disabled}>
              <Plus className="size-3.5" />{placeholder}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-72 p-0" align="start">
            <Command>
              <CommandInput placeholder="Search countries…" />
              <CommandList>
                <CommandEmpty>No country found.</CommandEmpty>
                {value.length > 0 && (
                  <CommandGroup heading={`Chosen · ${value.length}`}>
                    {value.map((c) => (
                      <CommandItem key={`sel-${c}`} value={`chosen ${c}`} data-checked onSelect={() => toggle(c)}>{c}</CommandItem>
                    ))}
                  </CommandGroup>
                )}
                <CommandGroup heading="All countries">
                  {countries.filter((c) => !chosen.has(c)).map((c) => (
                    <CommandItem key={c} value={c} onSelect={() => toggle(c)}>{c}</CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        {!value.length && <span className="text-sm text-muted-foreground">{emptyText}</span>}
        {value.length > 1 && (
          <button type="button" onClick={() => onChange([])} className="ml-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            Clear all
          </button>
        )}
      </div>
    </div>
  )
}

type SingleProps = {
  countries: string[]
  value: string
  onChange: (v: string) => void
  placeholder?: string
  id?: string
  className?: string
}

export function CountrySelect({ countries, value, onChange, placeholder = 'Choose a country', id, className }: SingleProps) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open}
          className={cn('w-full justify-between font-normal', !value && 'text-muted-foreground', className)}>
          <span className="flex min-w-0 items-center gap-2"><Globe2 className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{value || placeholder}</span></span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search countries…" />
          <CommandList>
            <CommandEmpty>No country found.</CommandEmpty>
            <CommandGroup>
              {value && !countries.includes(value) && (
                <CommandItem value={value} data-checked onSelect={() => setOpen(false)}>{value}</CommandItem>
              )}
              {countries.map((c) => (
                <CommandItem key={c} value={c} data-checked={c === value} onSelect={() => { onChange(c === value ? '' : c); setOpen(false) }}>{c}</CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
