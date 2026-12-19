import { FuelSetupPage } from '~/features/tenants/fuel-setup'

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { priceHistoryProductId } = await searchParams
  return (
    <FuelSetupPage
      initialPriceHistoryProductId={typeof priceHistoryProductId === 'string' ? priceHistoryProductId : undefined}
    />
  )
}
