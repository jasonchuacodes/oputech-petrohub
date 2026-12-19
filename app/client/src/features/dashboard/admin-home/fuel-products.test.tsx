import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { FuelProductFieldsFragment } from '~/generated/graphql'
import { FuelProducts } from './fuel-products'

const products: FuelProductFieldsFragment[] = [
  { id: 'product-1', name: 'ADO', color: 'orange', unitPrice: '60.00', status: 'active', revision: 1, nextPriceChange: null },
]

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('../../tenants/fuel-setup.queries', () => ({
  useFuelSetupQuery: () => ({ isPending: false, isError: false, isRefetchError: false, data: { products, meters: [], tanks: [] } }),
}))
vi.mock('../../tenants/fuel-setup/fuel-product-sheet', () => ({ FuelProductSheet: () => null }))

describe('FuelProducts', () => {
  it('links the section header to fuel setup', () => {
    const html = renderToStaticMarkup(<FuelProducts tenantId="tenant-1" timezone="Asia/Manila" />)

    expect(html).toContain('Fuel prices today')
    expect(html).toContain('href="/fuel-setup"')
    expect(html).toContain('Manage prices')
  })

  it('keeps the per-product quick price edit', () => {
    const html = renderToStaticMarkup(<FuelProducts tenantId="tenant-1" timezone="Asia/Manila" />)

    expect(html).toContain('aria-label="Edit price for ADO"')
  })
})
