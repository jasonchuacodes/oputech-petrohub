'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Button } from '~/components/ui/button';
import { PageHeader } from '~/components/ui/page-header';
import { SectionTabs, type SectionTabOption } from '~/components/ui/section-tabs';
import { Spinner } from '~/components/ui/spinner';
import { useActiveTenant } from '../layout/use-active-tenant';
import { useFuelSetupQuery } from '../tenants/fuel-setup.queries';
import { FuelDeliverySheet } from './fuel-delivery-sheet';
import { TankReadingHistory } from './tank-reading-history';
import { TankReadingSheet } from './tank-reading-sheet';

type TanksTab = 'readings' | 'deliveries';

const tanksTabs = [
  { value: 'readings', label: 'Readings', id: 'tanks-readings-tab', panelId: 'tanks-readings-panel' },
  { value: 'deliveries', label: 'Deliveries', id: 'tanks-deliveries-tab', panelId: 'tanks-deliveries-panel' },
] as const satisfies readonly SectionTabOption<TanksTab>[];

export function TanksPage() {
  const access = useActiveTenant();
  const setup = useFuelSetupQuery(access.tenant.id);
  const [tab, setTab] = useState<TanksTab>('readings');
  const [creatingReading, setCreatingReading] = useState(false);
  const [creatingDelivery, setCreatingDelivery] = useState(false);

  const hasActiveProducts = setup.data?.products.some((product) => product.status === 'active') ?? false;
  const hasActiveTanks = setup.data?.tanks.some((tank) => tank.status === 'active') ?? false;
  const deliveryDisabled = !hasActiveProducts || !hasActiveTanks;
  const readingDisabled = !hasActiveTanks;

  return (
    <div className="mx-auto flex w-full flex-col gap-5 px-5 py-5 md:max-w-5xl md:p-6 wide:max-w-7xl">
      <PageHeader
        title="Tanks"
        description="Record tank readings and tanker deliveries."
        action={
          setup.data ? (
            tab === 'readings' ? (
              <Button
                type="button"
                size="sm"
                className="hidden md:inline-flex"
                disabled={readingDisabled}
                onClick={() => setCreatingReading(true)}
              >
                <Plus aria-hidden="true" />
                Record readings
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                className="hidden md:inline-flex"
                disabled={deliveryDisabled}
                onClick={() => setCreatingDelivery(true)}
              >
                <Plus aria-hidden="true" />
                Record delivery
              </Button>
            )
          ) : undefined
        }
      />
      {setup.isPending ? (
        <div className="flex min-h-64 items-center justify-center">
          <Spinner className="size-6" />
        </div>
      ) : setup.isError && !setup.data ? (
        <div className="rounded-md bg-card p-5 shadow-card">
          <p className="text-sm text-destructive">Unable to load tanks and fuel products.</p>
          <Button
            type="button"
            className="mt-3"
            size="sm"
            variant="outline"
            onClick={() => setup.refetch()}
          >
            Try again
          </Button>
        </div>
      ) : setup.data ? (
        <>
          {setup.isRefetchError && (
            <p className="text-sm text-status-warning">
              Unable to refresh. Showing the last available fuel setup.
            </p>
          )}
          <SectionTabs ariaLabel="Tanks sections" tabs={tanksTabs} value={tab} onValueChange={setTab} />
          {tab === 'readings' ? (
            <section id="tanks-readings-panel" role="tabpanel" aria-labelledby="tanks-readings-tab" className="space-y-4">
              <Button
                type="button"
                size="sm"
                className="w-full md:hidden"
                disabled={readingDisabled}
                onClick={() => setCreatingReading(true)}
              >
                <Plus aria-hidden="true" />
                Record readings
              </Button>
              <TankReadingHistory
                tenantId={access.tenant.id}
                timezone={access.tenant.timezone}
                products={setup.data.products}
                tanks={setup.data.tanks}
                filter="reading"
              />
            </section>
          ) : (
            <section id="tanks-deliveries-panel" role="tabpanel" aria-labelledby="tanks-deliveries-tab" className="space-y-4">
              <Button
                type="button"
                size="sm"
                className="w-full md:hidden"
                disabled={deliveryDisabled}
                onClick={() => setCreatingDelivery(true)}
              >
                <Plus aria-hidden="true" />
                Record delivery
              </Button>
              <TankReadingHistory
                tenantId={access.tenant.id}
                timezone={access.tenant.timezone}
                products={setup.data.products}
                tanks={setup.data.tanks}
                filter="delivery"
              />
            </section>
          )}
          {creatingReading && (
            <TankReadingSheet
              tenantId={access.tenant.id}
              timezone={access.tenant.timezone}
              products={setup.data.products}
              tanks={setup.data.tanks}
              onClose={() => setCreatingReading(false)}
            />
          )}
          {creatingDelivery && (
            <FuelDeliverySheet
              tenantId={access.tenant.id}
              timezone={access.tenant.timezone}
              products={setup.data.products}
              tanks={setup.data.tanks}
              onClose={() => setCreatingDelivery(false)}
            />
          )}
        </>
      ) : null}
    </div>
  );
}
