'use client'

import { Gauge, MoreVertical, Pencil, SlidersHorizontal, Trash2, Truck, type LucideIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { ConfirmationDialog } from '~/components/ui/confirmation-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '~/components/ui/dropdown-menu'
import { Spinner } from '~/components/ui/spinner'
import type { FuelDeliveryFieldsFragment, FuelProductFieldsFragment, FuelTankFieldsFragment } from '~/generated/graphql'
import {
  fuelDeliveriesInput,
  fuelDeliveryPageSize,
  useDeleteFuelDeliveryMutation,
  useDeleteTankReadingMutation,
  useFuelDeliveriesQuery,
} from './tanks.queries'
import { FuelDeliverySheet } from './fuel-delivery-sheet'
import { TankReadingSheet } from './tank-reading-sheet'

export type TankReadingHistoryFilter = 'all' | 'delivery' | 'reading'

export function TankReadingHistory({
  tenantId,
  timezone,
  products,
  tanks,
  filter = 'all',
}: {
  tenantId: string
  timezone: string
  products: FuelProductFieldsFragment[]
  tanks: FuelTankFieldsFragment[]
  filter?: TankReadingHistoryFilter
}) {
  const [offset, setOffset] = useState(0)
  const deliveries = useFuelDeliveriesQuery(
    tenantId,
    fuelDeliveriesInput(offset, filter === 'all' ? undefined : filter),
  )
  const deleteDelivery = useDeleteFuelDeliveryMutation(tenantId)
  const deleteReading = useDeleteTankReadingMutation(tenantId)
  const [deliveryEditor, setDeliveryEditor] = useState<FuelDeliveryFieldsFragment>()
  const [readingEditor, setReadingEditor] = useState<FuelDeliveryFieldsFragment>()
  const [deleting, setDeleting] = useState<FuelDeliveryFieldsFragment>()

  const items = deliveries.data?.items ?? []
  const totalFromServer = deliveries.data?.totalCount ?? 0
  const deletingPending = deleteDelivery.isPending || deleteReading.isPending

  const remove = async () => {
    if (!deleting) return
    try {
      if (deleting.eventType === 'reading') {
        await deleteReading.mutateAsync({ readingId: deleting.id, expectedRevision: deleting.revision })
        toast.success('Tank reading deleted')
      } else {
        await deleteDelivery.mutateAsync({ deliveryId: deleting.id, expectedRevision: deleting.revision })
        toast.success('Fuel delivery deleted')
      }
      setDeleting(undefined)
    } catch {
      toast.error('Unable to delete. Refresh and try again.')
    }
  }

  const openEditor = (item: FuelDeliveryFieldsFragment) => {
    if (item.eventType === 'reading') setReadingEditor(item)
    else if (item.eventType === 'delivery') setDeliveryEditor(item)
  }

  return (
    <section aria-label="Tank reading history" className="space-y-3">
      {deliveries.isPending ? (
        <div className="flex min-h-40 items-center justify-center rounded-md bg-card shadow-card"><Spinner className="size-5" /></div>
      ) : deliveries.isError && !deliveries.data ? (
        <div className="rounded-md bg-card p-5 shadow-card"><p className="text-sm text-destructive">Unable to load tank reading history.</p><Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => deliveries.refetch()}>Try again</Button></div>
      ) : deliveries.data ? (
        <>
          {deliveries.isRefetchError && (
            <p className="text-sm text-status-warning">
              Unable to refresh. Showing the last available history.
            </p>
          )}
          <div className="overflow-hidden rounded-md bg-card shadow-card md:hidden">
            {items.map((item) => {
              const meta = eventMeta(item.eventType)
              return (
                <article key={item.id} className="border-b border-border/60 p-4 last:border-0">
                  <div className="flex items-start gap-3">
                    <span className={`flex size-10 shrink-0 items-center justify-center rounded-md ${meta.iconClass}`}><meta.Icon aria-hidden="true" className="size-5" /></span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <p className="font-medium text-text-heading">{formatDate(item.deliveryDate)}</p>
                        <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide ${meta.badgeClass}`}>{meta.label}</span>
                      </div>
                      <p className="mt-1 text-sm text-text-secondary">{summary(item)}</p>
                    </div>
                    {item.canManage && item.eventType !== 'manual_override' && (
                      <HistoryActions item={item} onEdit={() => openEditor(item)} onDelete={() => setDeleting(item)} />
                    )}
                  </div>
                  <div className="mt-3 space-y-1 border-t border-border/60 pt-3">
                    {item.readings.map((reading) => <p key={reading.tankId} className="text-sm"><span className="font-medium text-text-heading">{reading.tankLabel}</span><span className="text-text-secondary">: {formatReadingLine(item.eventType, reading)}</span></p>)}
                    {item.notes && <p className="pt-1 text-sm text-text-secondary">{item.notes}</p>}
                    <p className="pt-1 text-xs text-text-tertiary">Recorded by {item.createdByName}{item.updatedByName ? ` · Updated by ${item.updatedByName}` : ''}</p>
                  </div>
                </article>
              )
            })}
            {items.length === 0 && <EmptyState filter={filter} />}
          </div>

          <div className="hidden overflow-x-auto rounded-md bg-card shadow-card md:block">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-border/70"><th className="h-11 px-4 text-left text-xs font-medium text-text-secondary">Date</th><th className="h-11 px-4 text-left text-xs font-medium text-text-secondary">Event</th><th className="h-11 px-4 text-left text-xs font-medium text-text-secondary">Tank readings</th><th className="h-11 px-4 text-left text-xs font-medium text-text-secondary">Notes</th><th className="h-11 px-4 text-left text-xs font-medium text-text-secondary">Recorded by</th><th className="w-14" /></tr></thead>
              <tbody>
                {items.map((item) => {
                  const meta = eventMeta(item.eventType)
                  return (
                    <tr key={item.id} className="border-b border-border/60 last:border-0">
                      <td className="whitespace-nowrap px-4 py-3 align-top font-medium text-text-heading">{formatDate(item.deliveryDate)}</td>
                      <td className="px-4 py-3 align-top text-text-secondary">
                        <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide ${meta.badgeClass}`}>{meta.label}</span>
                        {item.eventType === 'delivery' && item.lines.length > 0 && (
                          <div className="mt-1 space-y-0.5">
                            {item.lines.map((line) => <div key={line.productId} className="text-text-secondary">{line.productName}: <span className="tabular-nums">{formatNumber(line.quantity)} L</span></div>)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top">{item.readings.map((reading) => <div key={reading.tankId}><span className="font-medium text-text-heading">{reading.tankLabel}</span>: <span className="whitespace-nowrap tabular-nums text-text-secondary">{formatReadingLine(item.eventType, reading)}</span></div>)}</td>
                      <td className="max-w-64 px-4 py-3 align-top text-text-secondary">{item.notes || '—'}</td>
                      <td className="px-4 py-3 align-top text-text-secondary">{item.createdByName}{item.updatedByName && <span className="block text-xs text-text-tertiary">Updated by {item.updatedByName}</span>}</td>
                      <td className="px-2 py-2 align-top">{item.canManage && item.eventType !== 'manual_override' && <HistoryActions item={item} onEdit={() => openEditor(item)} onDelete={() => setDeleting(item)} />}</td>
                    </tr>
                  )
                })}
                {items.length === 0 && <tr><td colSpan={6}><EmptyState filter={filter} /></td></tr>}
              </tbody>
            </table>
          </div>

          {(offset > 0 || offset + fuelDeliveryPageSize < totalFromServer) && (
            <nav aria-label="Tank reading history pagination" className="flex items-center justify-between gap-3">
              <Button type="button" size="sm" variant="outline" disabled={offset === 0 || deliveries.isFetching} onClick={() => setOffset((value) => Math.max(0, value - fuelDeliveryPageSize))}>Newer</Button>
              <span className="text-sm text-text-secondary">{offset + 1}–{Math.min(offset + fuelDeliveryPageSize, totalFromServer)} of {totalFromServer}</span>
              <Button type="button" size="sm" variant="outline" disabled={offset + fuelDeliveryPageSize >= totalFromServer || deliveries.isFetching} onClick={() => setOffset((value) => value + fuelDeliveryPageSize)}>Older</Button>
            </nav>
          )}
        </>
      ) : null}

      {deliveryEditor && <FuelDeliverySheet key={deliveryEditor.id} tenantId={tenantId} timezone={timezone} products={products} tanks={tanks} delivery={deliveryEditor} onClose={() => setDeliveryEditor(undefined)} />}
      {readingEditor && <TankReadingSheet key={readingEditor.id} tenantId={tenantId} timezone={timezone} products={products} tanks={tanks} reading={readingEditor} onClose={() => setReadingEditor(undefined)} />}
      <ConfirmationDialog
        open={Boolean(deleting)}
        title={deleting?.eventType === 'reading' ? 'Delete tank reading?' : 'Delete fuel delivery?'}
        description={deleting ? formatDate(deleting.deliveryDate) : undefined}
        icon={Trash2}
        variant="danger"
        confirmText="Delete"
        loading={deletingPending}
        onClose={() => setDeleting(undefined)}
        onConfirm={() => void remove()}
      >
        <p className="text-sm text-text-secondary">
          {deleting?.eventType === 'reading'
            ? 'Removes the tank reading and recalculates the current reading. Deletion stays auditable.'
            : 'Removes the delivery and recalculates tank readings. Deletion stays auditable.'}
        </p>
      </ConfirmationDialog>
    </section>
  )
}

function HistoryActions({ item, onEdit, onDelete }: { item: FuelDeliveryFieldsFragment; onEdit: () => void; onDelete: () => void }) {
  const label = item.eventType === 'reading' ? 'reading' : 'delivery'
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={`Actions for ${label} on ${item.deliveryDate}`} className="inline-flex size-9 items-center justify-center rounded-sm text-text-secondary outline-none hover:bg-surface-hover focus-visible:ring-3 focus-visible:ring-ring/30"><MoreVertical aria-hidden="true" className="size-4" /></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onEdit}><Pencil aria-hidden="true" /> Edit {label}</DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 aria-hidden="true" /> Delete {label}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function EmptyState({ filter }: { filter: TankReadingHistoryFilter }) {
  const copy =
    filter === 'reading'
      ? { title: 'No tank readings', body: 'Record the first dip reading.', Icon: Gauge }
      : filter === 'delivery'
        ? { title: 'No fuel deliveries', body: 'Record the first tanker delivery and tank readings.', Icon: Truck }
        : { title: 'No history yet', body: 'Readings and deliveries will appear here.', Icon: Gauge }
  return (
    <div className="flex min-h-40 flex-col items-center justify-center p-6 text-center">
      <copy.Icon aria-hidden="true" className="mb-3 size-7 text-text-tertiary" />
      <p className="font-medium text-text-heading">{copy.title}</p>
      <p className="mt-1 text-sm text-text-secondary">{copy.body}</p>
    </div>
  )
}

type EventMeta = { label: string; badgeClass: string; iconClass: string; Icon: LucideIcon }

function eventMeta(eventType: FuelDeliveryFieldsFragment['eventType']): EventMeta {
  if (eventType === 'reading') {
    return {
      label: 'Reading',
      badgeClass: 'bg-primary/10 text-primary',
      iconClass: 'bg-primary/10 text-primary',
      Icon: Gauge,
    }
  }
  if (eventType === 'manual_override') {
    return {
      label: 'Override',
      badgeClass: 'bg-status-warning/15 text-status-warning',
      iconClass: 'bg-status-warning/10 text-status-warning',
      Icon: SlidersHorizontal,
    }
  }
  return {
    label: 'Delivery',
    badgeClass: 'bg-status-info/15 text-status-info',
    iconClass: 'bg-status-info/10 text-status-info',
    Icon: Truck,
  }
}

function summary(item: FuelDeliveryFieldsFragment) {
  if (item.eventType === 'manual_override') return 'Manual reading override'
  if (item.eventType === 'reading') {
    const first = item.readings[0]
    if (!first) return 'Tank reading'
    const base = `${first.tankLabel}: ${formatNumber(first.afterReading)}`
    return item.readings.length > 1 ? `${base} · +${item.readings.length - 1} more` : base
  }
  return item.lines.map((line) => `${line.productName}: ${formatNumber(line.quantity)} L`).join(' · ')
}

function formatReadingLine(
  eventType: FuelDeliveryFieldsFragment['eventType'],
  reading: FuelDeliveryFieldsFragment['readings'][number],
) {
  if (eventType === 'reading') return formatNumber(reading.afterReading)
  return `${formatReading(reading.beforeReading)} → ${formatReading(reading.afterReading)}`
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(`${value}T00:00:00`))
}

function formatNumber(value: string) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(Number(value))
}

function formatReading(value: string | null | undefined) {
  return value === null || value === undefined ? '—' : formatNumber(value)
}
