'use client';

import { ClipboardPenLine, Gauge } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '~/components/ui/button';
import { DatePicker } from '~/components/ui/date-picker';
import { Input } from '~/components/ui/input';
import { Sheet } from '~/components/ui/sheet';
import { Spinner } from '~/components/ui/spinner';
import { Textarea } from '~/components/ui/textarea';
import type {
  FuelDeliveryFieldsFragment,
  FuelProductFieldsFragment,
  FuelTankFieldsFragment,
} from '~/generated/graphql';
import { FuelProductIcon } from '../fuel-products/fuel-product-icon';
import {
  useCreateTankReadingsMutation,
  useUpdateTankReadingMutation,
} from './tanks.queries';

const positiveDecimalPattern = /^(?:0|[1-9]\d*)(?:\.\d{1,3})?$/;

export function TankReadingSheet({
  tenantId,
  timezone,
  products,
  tanks,
  reading,
  onClose,
}: {
  tenantId: string;
  timezone: string;
  products: FuelProductFieldsFragment[];
  tanks: FuelTankFieldsFragment[];
  reading?: FuelDeliveryFieldsFragment;
  onClose: () => void;
}) {
  const createReadings = useCreateTankReadingsMutation(tenantId);
  const updateReading = useUpdateTankReadingMutation(tenantId);
  const idempotencyKey = useRef<string | undefined>(undefined);
  const activeTanks = tanks.filter((tank) => tank.status === 'active');
  const [readingDate, setReadingDate] = useState(reading?.deliveryDate ?? today());
  const [entries, setEntries] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      reading?.readings.map((item) => [item.tankId, item.afterReading]) ?? [],
    ),
  );
  const [notes, setNotes] = useState(reading?.notes ?? '');
  const [error, setError] = useState<string>();
  const pending = createReadings.isPending || updateReading.isPending;

  const editReading = reading?.readings[0];
  const displayedTanks = reading
    ? reading.readings.map((item) => ({
        tankId: item.tankId,
        tankLabel: item.tankLabel,
        productId: item.productId,
        productName: item.productName,
        color:
          products.find((product) => product.id === item.productId)?.color ??
          ('gray' as const),
      }))
    : activeTanks.map((tank) => {
        const product = products.find((item) => item.id === tank.productId);
        return {
          tankId: tank.id,
          tankLabel: tank.label,
          productId: tank.productId,
          productName: product?.name ?? 'Unknown fuel product',
          color: product?.color ?? ('gray' as const),
        };
      });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(undefined);
    if (reading) {
      const nextReading = editReading ? entries[editReading.tankId] : undefined;
      if (!nextReading || !positiveDecimalPattern.test(nextReading)) {
        return setError('Enter a tank reading using up to 3 decimal places.');
      }
      try {
        await updateReading.mutateAsync({
          readingId: reading.id,
          expectedRevision: reading.revision,
          readingDate,
          reading: nextReading,
          notes: notes.trim() || null,
        });
        toast.success('Tank reading updated');
        onClose();
      } catch {
        setError('Unable to update the tank reading. Refresh and try again.');
      }
      return;
    }
    const filled = Object.entries(entries).filter(([, value]) => value.trim().length > 0);
    if (filled.length === 0) return setError('Enter a reading for at least one tank.');
    if (filled.some(([, value]) => !positiveDecimalPattern.test(value))) {
      return setError('Enter tank readings using up to 3 decimal places.');
    }
    idempotencyKey.current ??= `tank-reading:${globalThis.crypto.randomUUID()}`;
    try {
      await createReadings.mutateAsync({
        readingDate,
        entries: filled.map(([tankId, value]) => ({ tankId, reading: value })),
        notes: notes.trim() || null,
        idempotencyKey: idempotencyKey.current,
      });
      toast.success(filled.length === 1 ? 'Tank reading recorded' : 'Tank readings recorded');
      onClose();
    } catch {
      setError('Unable to record the tank readings. Refresh and try again.');
    }
  };

  return (
    <Sheet
      open
      title={reading ? 'Edit tank reading' : 'Record tank readings'}
      description={
        reading
          ? 'Update the dipped reading for this tank.'
          : 'Enter dipped readings for each tank measured on this date.'
      }
      icon={reading ? ClipboardPenLine : Gauge}
      escapeDisabled={pending}
      manageFocus
      panelClassName="wide:max-w-2xl"
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 pb-5">
          <label className="flex flex-col gap-1.5">
            <span className="font-sans text-sm font-semibold uppercase tracking-[0.14em] text-text-heading">
              Reading date
            </span>
            <DatePicker
              value={readingDate}
              timezone={timezone}
              disabled={pending}
              onChange={setReadingDate}
            />
          </label>

          <fieldset>
            <legend className="font-sans text-sm font-semibold uppercase tracking-[0.14em] text-text-heading">
              Tanks
            </legend>
            <p className="mt-1 text-sm text-text-secondary">
              {reading
                ? 'Update the dipped reading for this tank.'
                : 'Enter a reading for each tank you dipped. Leave blank to skip a tank.'}
            </p>
            <div className="mt-3 overflow-hidden rounded-md border border-border/70">
              {displayedTanks.map((tank) => (
                <div
                  key={tank.tankId}
                  className="grid gap-3 border-b border-border/60 p-4 last:border-0 sm:grid-cols-[minmax(0,1fr)_minmax(8rem,14rem)] sm:items-center"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <FuelProductIcon color={tank.color} className="size-4 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-text-heading">{tank.tankLabel}</p>
                      <p className="truncate text-xs text-text-tertiary">{tank.productName}</p>
                    </div>
                  </div>
                  <div className="relative">
                    <Input
                      aria-label={`Reading for ${tank.tankLabel}`}
                      inputMode="decimal"
                      placeholder="0"
                      disabled={pending}
                      className="pr-9 text-right tabular-nums"
                      value={entries[tank.tankId] ?? ''}
                      onChange={(event) =>
                        setEntries((current) => ({
                          ...current,
                          [tank.tankId]: event.target.value,
                        }))
                      }
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-text-tertiary"
                    >
                      L
                    </span>
                  </div>
                </div>
              ))}
              {displayedTanks.length === 0 && (
                <p className="p-4 text-sm text-text-secondary">
                  No active fuel tanks are configured.
                </p>
              )}
            </div>
          </fieldset>

          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">
              Notes <span className="font-normal text-text-tertiary">(optional)</span>
            </span>
            <Textarea
              rows={3}
              maxLength={1000}
              disabled={pending}
              placeholder="Observations from the dip reading"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </label>
          {error && (
            <p
              role="alert"
              className="rounded-md border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive"
            >
              {error}
            </p>
          )}
        </div>
        <div className="flex shrink-0 gap-3 border-t border-border p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="flex-1"
            disabled={pending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button type="submit" size="lg" className="flex-1" disabled={pending}>
            {pending && <Spinner className="size-4" />}
            {reading ? 'Save' : 'Record'}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

function today() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}
