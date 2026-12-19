import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FuelPriceHistoryEntryFieldsFragment, FuelProductFieldsFragment } from '~/generated/graphql'
import { FuelProductPriceHistorySheet } from './fuel-product-price-history-sheet'

const product: FuelProductFieldsFragment = {
  id: 'product-1',
  name: 'ADO',
  color: 'orange',
  unitPrice: '60.00',
  status: 'active',
  revision: 3,
  nextPriceChange: null,
}

const entries: FuelPriceHistoryEntryFieldsFragment[] = [
  {
    id: 'change-2',
    productId: 'product-1',
    unitPrice: '61.5',
    effectiveDate: '2099-01-02',
    effectiveHour: 9,
    effectiveAt: '2099-01-02T01:00:00.000Z',
    revision: 1,
    status: 'scheduled',
    recordedByName: 'Ana Admin',
    updatedByName: 'Ben Admin',
  },
  {
    id: 'change-1',
    productId: 'product-1',
    unitPrice: '60',
    effectiveDate: '2020-01-02',
    effectiveHour: 0,
    effectiveAt: '2020-01-01T16:00:00.000Z',
    revision: 0,
    status: 'applied',
    recordedByName: 'Ana Admin',
    updatedByName: null,
  },
]

const mutation = { isPending: false, mutateAsync: vi.fn() }
let history: { data?: FuelPriceHistoryEntryFieldsFragment[]; isPending: boolean; isError: boolean; refetch: () => void }

vi.mock('../fuel-setup.queries', () => ({
  useFuelSetupQuery: () => ({ isPending: false, data: { products: [product], meters: [], tanks: [] } }),
  useFuelPriceHistoryQuery: () => history,
  useDeleteFuelPriceChangeMutation: () => mutation,
  useUpdateFuelPriceChangeMutation: () => mutation,
}))

vi.mock('./setup-sheet', () => ({
  SetupSheet: ({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      <p>{description}</p>
      {children}
    </section>
  ),
}))

function render() {
  return renderToStaticMarkup(
    <FuelProductPriceHistorySheet tenantId="tenant-1" timezone="Asia/Manila" productId="product-1" onClose={vi.fn()} />,
  )
}

describe('FuelProductPriceHistorySheet', () => {
  beforeEach(() => {
    history = { data: entries, isPending: false, isError: false, refetch: vi.fn() }
  })

  it('renders mobile cards and a desktop table with the product name', () => {
    const html = render()

    expect(html).toContain('Price history')
    expect(html).toContain('ADO')
    expect(html).toContain('md:hidden')
    expect(html).toContain('<table')
    expect(html).toContain('₱61.50')
    expect(html).toContain('₱60.00')
  })

  it('shows scheduled and applied statuses with audit names', () => {
    const html = render()

    expect(html).toContain('Scheduled')
    expect(html).toContain('Applied')
    expect(html).toContain('Updated by Ben Admin')
    expect(html).toContain('Recorded by Ana Admin')
  })

  it('offers edit and delete actions for every entry, including applied ones', () => {
    const html = render()

    expect(html.match(/aria-label="Actions for price change on/g)).toHaveLength(entries.length * 2)
  })

  it('shows an empty state when no price changes exist', () => {
    history = { data: [], isPending: false, isError: false, refetch: vi.fn() }

    expect(render()).toContain('No price changes recorded.')
  })

  it('shows a retry affordance when history fails to load', () => {
    history = { isPending: false, isError: true, refetch: vi.fn() }
    const html = render()

    expect(html).toContain('Unable to load price history.')
    expect(html).toContain('Try again')
  })
})
