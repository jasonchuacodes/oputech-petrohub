'use client'

import { Check, ChevronDown, ListFilter } from 'lucide-react'
import { useState } from 'react'
import { useMediaQuery } from '~/hooks/useMediaQuery'
import { cn } from '~/utils/cn'
import { Button } from './button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from './dropdown-menu'
import { Sheet } from './sheet'

const wideMediaQuery = '(min-width: 75rem)'

export type SheetMultiSelectOption<Value extends string> = { value: Value; label: string }

type SheetMultiSelectProps<Value extends string> = {
  label: string
  title: string
  options: readonly SheetMultiSelectOption<Value>[]
  value: readonly Value[]
  onValueChange: (value: Value[]) => void
  disabled?: boolean
}

export function SheetMultiSelect<Value extends string>({
  label,
  title,
  options,
  value,
  onValueChange,
  disabled,
}: SheetMultiSelectProps<Value>) {
  const desktop = useMediaQuery(wideMediaQuery)
  const [sheetOpen, setSheetOpen] = useState(false)
  const summary = summarize(options, value)

  const trigger = (
    <button
      type="button"
      disabled={disabled}
      aria-label={`${label}: ${summary}`}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-sm px-1 whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50"
      onClick={() => {
        if (!desktop) setSheetOpen(true)
      }}
    >
      <span className="text-xs text-text-tertiary">{label}</span>
      <span className="text-sm font-medium text-text-heading">{summary}</span>
      <ChevronDown aria-hidden="true" className="size-4 text-text-secondary" />
    </button>
  )

  if (desktop) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent align="start" aria-label={title}>
          {options.map((option) => {
            const checked = value.includes(option.value)
            return (
              <DropdownMenuCheckboxItem
                key={option.value}
                checked={checked}
                disabled={checked && value.length === 1}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={() => onValueChange(toggle(options, value, option.value))}
              >
                {option.label}
              </DropdownMenuCheckboxItem>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  return (
    <>
      {trigger}
      {sheetOpen && (
        <MultiSelectSheet
          title={title}
          options={options}
          value={value}
          onClose={() => setSheetOpen(false)}
          onApply={(next) => {
            onValueChange(next)
            setSheetOpen(false)
          }}
        />
      )}
    </>
  )
}

function MultiSelectSheet<Value extends string>({
  title,
  options,
  value,
  onClose,
  onApply,
}: {
  title: string
  options: readonly SheetMultiSelectOption<Value>[]
  value: readonly Value[]
  onClose: () => void
  onApply: (value: Value[]) => void
}) {
  const [draft, setDraft] = useState<Value[]>([...value])

  return (
    <Sheet open title={title} icon={ListFilter} manageFocus showCloseButton={false} onClose={onClose}>
      <div role="group" aria-label={title} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-2">
        {options.map((option) => {
          const checked = draft.includes(option.value)
          const locked = checked && draft.length === 1
          return (
            <button
              key={option.value}
              type="button"
              role="checkbox"
              aria-checked={checked}
              aria-disabled={locked}
              className="flex min-h-12 items-center gap-3 border-b border-border/60 text-left text-base outline-none last:border-0 focus-visible:ring-3 focus-visible:ring-ring/30 aria-disabled:opacity-60"
              onClick={() => {
                if (!locked) setDraft(toggle(options, draft, option.value))
              }}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'flex size-5 shrink-0 items-center justify-center rounded-sm border',
                  checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border',
                )}
              >
                {checked && <Check className="size-4" />}
              </span>
              {option.label}
            </button>
          )
        })}
      </div>
      <footer className="flex shrink-0 gap-3 border-t border-border p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
        <Button type="button" variant="outline" size="lg" className="flex-1" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" size="lg" className="flex-1" onClick={() => onApply(draft)}>
          Done
        </Button>
      </footer>
    </Sheet>
  )
}

export function toggle<Value extends string>(
  options: readonly SheetMultiSelectOption<Value>[],
  value: readonly Value[],
  target: Value,
): Value[] {
  const next = value.includes(target)
    ? value.filter((item) => item !== target)
    : [...value, target]
  if (next.length === 0) return [...value]
  return options.map((option) => option.value).filter((item) => next.includes(item))
}

export function summarize<Value extends string>(
  options: readonly SheetMultiSelectOption<Value>[],
  value: readonly Value[],
): string {
  if (value.length === options.length) return 'All'
  return options
    .filter((option) => value.includes(option.value))
    .map((option) => option.label)
    .join(', ')
}
