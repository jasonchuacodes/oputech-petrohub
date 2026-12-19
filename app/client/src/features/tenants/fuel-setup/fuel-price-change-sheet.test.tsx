import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { FuelPriceHistoryEntryFieldsFragment, FuelProductFieldsFragment } from '~/generated/graphql'
import { FuelPriceChangeSheet } from './fuel-price-change-sheet'

const mutation = { isPending: false, mutateAsync: vi.fn() }

vi.mock('../fuel-setup.queries', () => ({
  useUpdateFuelPriceChangeMutation: () => mutation,
}))

vi.mock('./setup-sheet', () => ({
  SetupSheet: ({ title, layer, children }: { title: string; layer?: string; children: ReactNode }) => (
    <section data-layer={layer}>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}))

const product: FuelProductFieldsFragment = {
  id: 'product-1',
  name: 'ADO',
  color: 'orange',
  unitPrice: '60.00',
  status: 'active',
  revision: 3,
  nextPriceChange: null,
}

const entry: FuelPriceHistoryEntryFieldsFragment = {
  id: 'change-1',
  productId: 'product-1',
  unitPrice: '61.5',
  effectiveDate: '2099-01-02',
  effectiveHour: 9,
  effectiveAt: '2099-01-02T01:00:00.000Z',
  revision: 1,
  status: 'scheduled',
  recordedByName: 'Ana Admin',
  updatedByName: null,
}

describe('FuelPriceChangeSheet', () => {
  it('opens as a nested sheet seeded with the saved effective hour', () => {
    const html = renderToStaticMarkup(
      <FuelPriceChangeSheet tenantId="tenant-1" timezone="Asia/Manila" product={product} entry={entry} onClose={vi.fn()} />,
    )

    expect(html).toContain('Edit price change')
    expect(html).toContain('data-layer="nested"')
    expect(html).toContain('name="unitPrice"')
    expect(html).toContain('Jan 2, 2099')
    expect(html).toContain('Save changes')
  })

  it('keeps save disabled until something changes', () => {
    const html = renderToStaticMarkup(
      <FuelPriceChangeSheet tenantId="tenant-1" timezone="Asia/Manila" product={product} entry={entry} onClose={vi.fn()} />,
    )

    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/)
  })
})
