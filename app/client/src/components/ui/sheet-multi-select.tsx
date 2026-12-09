'use client'

import { Check, ChevronDown, ListFilter, X } from 'lucide-react'
import { useState } from 'react'
import { useDisclosure } from '~/hooks/useDisclosure'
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
  summary?: 'labels' | 'count'
  placeholder?: string
  variant?: 'filter' | 'field'
}

export function SheetMultiSelect<Value extends string>({
  label,
  title,
  options,
  value,
  onValueChange,
  disabled,
  summary: summaryMode = 'labels',
  placeholder = 'None',
  variant = 'filter',
}: SheetMultiSelectProps<Value>) {
  const desktop = useMediaQuery(wideMediaQuery)
  const sheet = useDisclosure()
  const summary = summarize(options, value, { mode: summaryMode, placeholder })

  const trigger =
    variant === 'field' ? (
      <button
        type="button"
        disabled={disabled}
        aria-label={`${label}: ${summary}`}
        className="inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-sm border border-input bg-card px-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50"
        onClick={() => {
          if (!desktop) sheet.onOpen()
        }}
      >
        <span className="min-w-0 truncate text-sm text-text-heading">{summary}</span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-text-secondary" />
      </button>
    ) : (
      <button
        type="button"
        disabled={disabled}
        aria-label={`${label}: ${summary}`}
        className="inline-flex min-h-11 items-center gap-1.5 rounded-sm px-1 whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50"
        onClick={() => {
          if (!desktop) sheet.onOpen()
        }}
      >
        <span className="text-xs text-text-tertiary">{label}</span>
        <span className="text-sm font-medium text-text-heading">{summary}</span>
        <ChevronDown aria-hidden="true" className="size-4 text-text-secondary" />
      </button>
    )

  const pills =
    variant === 'field' && value.length > 0 ? (
      <SelectedPills
        options={options}
        value={value}
        disabled={disabled}
        onRemove={(target) => onValueChange(value.filter((item) => item !== target))}
      />
    ) : null

  if (desktop) {
    const dropdown = (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent align="start" aria-label={title}>
          {options.map((option) => {
            const checked = value.includes(option.value)
            return (
              <DropdownMenuCheckboxItem
                key={option.value}
                checked={checked}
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
    if (!pills) return dropdown
    return (
      <div className="flex flex-col gap-2">
        {dropdown}
        {pills}
      </div>
    )
  }

  const mobile = (
    <>
      {trigger}
      {sheet.open && (
        <MultiSelectSheet
          title={title}
          options={options}
          value={value}
          onClose={sheet.onClose}
          onApply={(next) => {
            onValueChange(next)
            sheet.onClose()
          }}
        />
      )}
    </>
  )
  if (!pills) return mobile
  return (
    <div className="flex flex-col gap-2">
      {mobile}
      {pills}
    </div>
  )
}

function SelectedPills<Value extends string>({
  options,
  value,
  disabled,
  onRemove,
}: {
  options: readonly SheetMultiSelectOption<Value>[]
  value: readonly Value[]
  disabled?: boolean
  onRemove: (value: Value) => void
}) {
  const labelFor = (target: Value) =>
    options.find((option) => option.value === target)?.label ?? target

  return (
    <ul className="flex flex-wrap gap-1.5">
      {value.map((item) => {
        const label = labelFor(item)
        return (
          <li
            key={item}
            className="inline-flex min-h-7 items-center gap-1 rounded-sm bg-muted pr-1 pl-2 text-xs text-text-heading"
          >
            <span>{label}</span>
            <button
              type="button"
              disabled={disabled}
              aria-label={`Remove ${label}`}
              className="inline-flex size-5 items-center justify-center rounded-sm text-text-secondary outline-none hover:bg-surface-hover focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50"
              onClick={() => onRemove(item)}
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          </li>
        )
      })}
    </ul>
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
          return (
            <button
              key={option.value}
              type="button"
              role="checkbox"
              aria-checked={checked}
              className="flex min-h-12 items-center gap-3 border-b border-border/60 text-left text-base outline-none last:border-0 focus-visible:ring-3 focus-visible:ring-ring/30"
              onClick={() => setDraft(toggle(options, draft, option.value))}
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
  return options.map((option) => option.value).filter((item) => next.includes(item))
}

export function summarize<Value extends string>(
  options: readonly SheetMultiSelectOption<Value>[],
  value: readonly Value[],
  opts: { mode?: 'labels' | 'count'; placeholder?: string } = {},
): string {
  const { mode = 'labels', placeholder = 'None' } = opts
  if (value.length === 0) return placeholder
  if (mode === 'count') return `${value.length} selected`
  if (value.length === options.length) return 'All'
  return options
    .filter((option) => value.includes(option.value))
    .map((option) => option.label)
    .join(', ')
}
