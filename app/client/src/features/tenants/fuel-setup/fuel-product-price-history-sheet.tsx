'use client'

import { History, MoreVertical, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { ConfirmationDialog } from '~/components/ui/confirmation-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '~/components/ui/dropdown-menu'
import { Spinner } from '~/components/ui/spinner'
import type { FuelPriceHistoryEntryFieldsFragment } from '~/generated/graphql'
import { cn } from '~/utils/cn'
import { useDeleteFuelPriceChangeMutation, useFuelPriceHistoryQuery, useFuelSetupQuery } from '../fuel-setup.queries'
import { FuelPriceChangeSheet } from './fuel-price-change-sheet'
import { formatEffectiveHour, formatPrice } from './fuel-price-format'
import { SetupSheet } from './setup-sheet'

type Entry = FuelPriceHistoryEntryFieldsFragment

export function FuelProductPriceHistorySheet({
  tenantId,
  timezone,
  productId,
  onClose,
}: {
  tenantId: string
  timezone: string
  productId: string
  onClose: () => void
}) {
  // Read the product live so edits and deletes always send its current revision.
  const setup = useFuelSetupQuery(tenantId)
  const product = setup.data?.products.find((item) => item.id === productId)
  const history = useFuelPriceHistoryQuery(tenantId, productId)
  const deleteChange = useDeleteFuelPriceChangeMutation(tenantId)
  const [editor, setEditor] = useState<Entry>()
  const [deleting, setDeleting] = useState<Entry>()

  const remove = async () => {
    if (!deleting || !product) return
    try {
      await deleteChange.mutateAsync({
        productId: product.id,
        priceChangeId: deleting.id,
        expectedPriceChangeRevision: deleting.revision,
        expectedProductRevision: product.revision,
      })
      toast.success('Price change deleted')
      setDeleting(undefined)
    } catch {
      toast.error('Unable to delete the price change. A submitted report may depend on it, or it was updated. Refresh and try again.')
    }
  }

  const entries = history.data ?? []
  const actions = (entry: Entry) => (
    <PriceChangeActions entry={entry} onEdit={() => setEditor(entry)} onDelete={() => setDeleting(entry)} />
  )

  return (
    <SetupSheet
      open
      title="Price history"
      description={product?.name}
      icon={History}
      manageFocus
      panelClassName="wide:max-w-4xl"
      onClose={onClose}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
        {history.isPending || setup.isPending ? (
          <div className="flex min-h-40 items-center justify-center"><Spinner className="size-5" /></div>
        ) : history.isError || !product ? (
          <div className="space-y-3 py-4">
            <p className="text-sm text-destructive">Unable to load price history.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void history.refetch()}>Try again</Button>
          </div>
        ) : (
          <div className="space-y-4">
            <ul aria-label="Price changes" className="overflow-hidden rounded-md border border-border/70 md:hidden">
              {entries.map((entry) => (
                <li key={entry.id} className="border-b border-border/60 p-4 last:border-0">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-medium tabular-nums text-text-heading">₱{formatPrice(entry.unitPrice)}</span>
                        <StatusPill status={entry.status} />
                      </div>
                      <p className="mt-1 text-sm text-text-secondary">{formatEffectiveHour(entry.effectiveDate, entry.effectiveHour)}</p>
                      <p className="mt-1 text-xs text-text-tertiary">{recordedBy(entry)}</p>
                    </div>
                    {actions(entry)}
                  </div>
                </li>
              ))}
              {entries.length === 0 && <li className="p-4 text-sm text-text-secondary">No price changes recorded.</li>}
            </ul>

            <div className="hidden overflow-x-auto rounded-md border border-border/70 md:block">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-card">
                    <th scope="col" className="h-11 px-4 text-left text-xs font-medium whitespace-nowrap text-text-secondary">Effective</th>
                    <th scope="col" className="h-11 px-4 text-right text-xs font-medium whitespace-nowrap text-text-secondary">Unit price</th>
                    <th scope="col" className="h-11 px-4 text-left text-xs font-medium whitespace-nowrap text-text-secondary">Status</th>
                    <th scope="col" className="h-11 px-4 text-left text-xs font-medium whitespace-nowrap text-text-secondary">Recorded by</th>
                    <th scope="col" className="w-14"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => (
                    <tr key={entry.id} className="border-b border-border/60 bg-card last:border-b-0">
                      <td className="px-4 py-3 align-top whitespace-nowrap text-text-heading">{formatEffectiveHour(entry.effectiveDate, entry.effectiveHour)}</td>
                      <td className="px-4 py-3 text-right align-top font-medium whitespace-nowrap tabular-nums text-text-heading">₱{formatPrice(entry.unitPrice)}</td>
                      <td className="px-4 py-3 align-top"><StatusPill status={entry.status} /></td>
                      <td className="px-4 py-3 align-top text-text-secondary">
                        {entry.recordedByName}
                        {entry.updatedByName && <span className="block text-xs text-text-tertiary">Updated by {entry.updatedByName}</span>}
                      </td>
                      <td className="px-2 py-2 align-top">{actions(entry)}</td>
                    </tr>
                  ))}
                  {entries.length === 0 && (
                    <tr><td colSpan={5} className="h-32 px-4 text-center text-text-secondary">No price changes recorded.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {editor && product && (
        <FuelPriceChangeSheet
          key={editor.id}
          tenantId={tenantId}
          timezone={timezone}
          product={product}
          entry={editor}
          onClose={() => setEditor(undefined)}
        />
      )}
      <ConfirmationDialog
        open={Boolean(deleting)}
        title="Delete price change?"
        description={deleting ? `₱${formatPrice(deleting.unitPrice)} · ${formatEffectiveHour(deleting.effectiveDate, deleting.effectiveHour)}` : undefined}
        icon={Trash2}
        variant="danger"
        confirmText="Delete"
        loading={deleteChange.isPending}
        onClose={() => setDeleting(undefined)}
        onConfirm={() => void remove()}
      >
        <p className="text-sm text-text-secondary">
          The price in effect is recalculated without this change. Reports that depend on it must be reverted first.
        </p>
      </ConfirmationDialog>
    </SetupSheet>
  )
}

function recordedBy(entry: Entry) {
  return `Recorded by ${entry.recordedByName}${entry.updatedByName ? ` · Updated by ${entry.updatedByName}` : ''}`
}

function StatusPill({ status }: { status: Entry['status'] }) {
  return (
    <span
      className={cn(
        'inline-flex rounded-sm px-2 py-0.5 text-xs font-medium',
        status === 'scheduled' ? 'bg-status-warning/10 text-status-warning' : 'bg-status-success/10 text-status-success',
      )}
    >
      {status === 'scheduled' ? 'Scheduled' : 'Applied'}
    </span>
  )
}

function PriceChangeActions({ entry, onEdit, onDelete }: { entry: Entry; onEdit: () => void; onDelete: () => void }) {
  const label = `${formatEffectiveHour(entry.effectiveDate, entry.effectiveHour)}`
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Actions for price change on ${label}`}
        className="inline-flex size-9 items-center justify-center rounded-sm text-text-secondary outline-none hover:bg-surface-hover focus-visible:ring-3 focus-visible:ring-ring/30"
      >
        <MoreVertical aria-hidden="true" className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onEdit}><Pencil aria-hidden="true" /> Edit price change</DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 aria-hidden="true" /> Delete price change</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
