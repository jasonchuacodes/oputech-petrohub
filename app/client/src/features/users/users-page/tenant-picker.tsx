'use client'

import { Building2, Plus } from 'lucide-react'
import { useState } from 'react'
import { Button } from '~/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { Sheet } from '~/components/ui/sheet'
import { useMediaQuery } from '~/hooks/useMediaQuery'

const wideMediaQuery = '(min-width: 75rem)'

export type TenantOption = { id: string; name: string }

/** "+" button that picks one tenant: dropdown on wide screens, nested sheet on narrow ones. */
export function TenantPicker({
  options,
  disabled,
  onSelect,
}: {
  options: readonly TenantOption[]
  disabled?: boolean
  onSelect: (tenantId: string) => void
}) {
  const desktop = useMediaQuery(wideMediaQuery)
  const [sheetOpen, setSheetOpen] = useState(false)

  const trigger = (
    <Button
      type="button"
      variant="outline"
      size="icon"
      className="size-8 wide:size-8 rounded-full"
      disabled={disabled}
      aria-label="Add tenant"
      onClick={() => {
        if (!desktop) setSheetOpen(true)
      }}
    >
      <Plus aria-hidden="true" />
    </Button>
  )

  if (desktop) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent align="start" aria-label="Add tenant">
          {options.map((option) => (
            <DropdownMenuItem key={option.id} onSelect={() => onSelect(option.id)}>
              {option.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  return (
    <>
      {trigger}
      {sheetOpen && (
        <Sheet
          open
          layer="nested"
          title="Add tenant"
          description="Choose a tenant this administrator can access."
          icon={Building2}
          manageFocus
          onClose={() => setSheetOpen(false)}
        >
          <ul className="min-h-0 flex-1 overflow-y-auto px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
            {options.map((option) => (
              <li key={option.id} className="border-b border-border/60 last:border-0">
                <button
                  type="button"
                  className="flex min-h-12 w-full items-center text-left text-base outline-none hover:bg-surface-hover focus-visible:ring-3 focus-visible:ring-ring/30"
                  onClick={() => {
                    onSelect(option.id)
                    setSheetOpen(false)
                  }}
                >
                  {option.name}
                </button>
              </li>
            ))}
          </ul>
        </Sheet>
      )}
    </>
  )
}
