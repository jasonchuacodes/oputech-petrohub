import { zodResolver } from '@hookform/resolvers/zod'
import { Fuel } from 'lucide-react'
import { useRef, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { DateTimePicker } from '~/components/ui/date-time-picker'
import { Input } from '~/components/ui/input'
import { Spinner } from '~/components/ui/spinner'
import type { FuelPriceHistoryEntryFieldsFragment, FuelProductFieldsFragment } from '~/generated/graphql'
import { useUpdateFuelPriceChangeMutation } from '../fuel-setup.queries'
import { fuelProductFormSchema } from './fuel-setup.schema'
import { formatPrice, toDateTimeValue } from './fuel-price-format'
import { SetupSheet } from './setup-sheet'

const priceFormSchema = fuelProductFormSchema.pick({ unitPrice: true })
type PriceFormValues = { unitPrice: string }

export function FuelPriceChangeSheet({
  tenantId,
  timezone,
  product,
  entry,
  onClose,
}: {
  tenantId: string
  timezone: string
  product: FuelProductFieldsFragment
  entry: FuelPriceHistoryEntryFieldsFragment
  onClose: () => void
}) {
  const updateChange = useUpdateFuelPriceChangeMutation(tenantId)
  const priceInputRef = useRef<HTMLInputElement>(null)
  const initialPrice = formatPrice(entry.unitPrice)
  const initialAt = toDateTimeValue(entry.effectiveDate, entry.effectiveHour)
  const [effectiveAt, setEffectiveAt] = useState(initialAt)
  const form = useForm<PriceFormValues>({
    resolver: zodResolver(priceFormSchema),
    defaultValues: { unitPrice: initialPrice },
    mode: 'onChange',
  })
  const priceField = form.register('unitPrice')
  const pending = updateChange.isPending
  const unitPrice = useWatch({ control: form.control, name: 'unitPrice' })
  const changed = unitPrice !== initialPrice || effectiveAt !== initialAt

  const close = () => {
    if (!pending) onClose()
  }
  const submit = form.handleSubmit(async (values) => {
    const [effectiveDate = '', time = ''] = effectiveAt.split('T')
    try {
      await updateChange.mutateAsync({
        productId: product.id,
        priceChangeId: entry.id,
        expectedPriceChangeRevision: entry.revision,
        expectedProductRevision: product.revision,
        unitPrice: values.unitPrice,
        effectiveDate,
        effectiveHour: Number(time.slice(0, 2)),
      })
      toast.success('Price change updated')
      onClose()
    } catch {
      form.setError('root', {
        message: 'Unable to save the price change. A submitted report may depend on it, or it was updated. Refresh and try again.',
      })
    }
  })

  return (
    <SetupSheet
      open
      layer="nested"
      title="Edit price change"
      description={product.name}
      icon={Fuel}
      onClose={close}
      escapeDisabled={pending}
      manageFocus
      initialFocusRef={priceInputRef}
    >
      <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-5">
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Unit price</span>
            <Input
              {...priceField}
              ref={(element) => {
                priceField.ref(element)
                priceInputRef.current = element
              }}
              inputMode="decimal"
              placeholder="0.00"
              disabled={pending}
              aria-invalid={Boolean(form.formState.errors.unitPrice)}
            />
            {form.formState.errors.unitPrice?.message && (
              <p className="text-sm text-destructive">{form.formState.errors.unitPrice.message}</p>
            )}
          </label>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Effective</span>
            <DateTimePicker
              value={effectiveAt}
              timezone={timezone}
              hourOnly
              disabled={pending}
              onChange={(value) => {
                setEffectiveAt(value)
                form.clearErrors('root')
              }}
            />
          </div>
          {form.formState.errors.root?.message && (
            <p role="alert" className="text-sm text-destructive">{form.formState.errors.root.message}</p>
          )}
        </div>
        <footer className="flex shrink-0 gap-3 border-t border-border p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          <Button type="button" variant="outline" className="flex-1" disabled={pending} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" className="flex-1" disabled={!form.formState.isValid || !effectiveAt || !changed || pending}>
            {pending && <Spinner className="size-4" />}
            {pending ? 'Saving…' : 'Save changes'}
          </Button>
        </footer>
      </form>
    </SetupSheet>
  )
}
