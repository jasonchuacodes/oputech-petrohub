import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  addTenant,
  availableTenants,
  hasTenantChanges,
  removeTenant,
  TenantPills,
} from './admin-tenants-section'

const options = [
  { id: 'a', name: 'Alpha Station' },
  { id: 'b', name: 'Bravo Station' },
  { id: 'c', name: 'Charlie Station' },
]

describe('TenantPills', () => {
  it('renders removable pills and an add button for unassigned tenants', () => {
    const html = renderToStaticMarkup(
      <TenantPills options={options} value={['a', 'b']} onRemove={vi.fn()} onAdd={vi.fn()} />,
    )
    expect(html).toContain('Alpha Station')
    expect(html).toContain('Bravo Station')
    expect(html).toContain('aria-label="Remove Alpha Station"')
    expect(html).toContain('aria-label="Add tenant"')
  })

  it('disables removing the last tenant', () => {
    const html = renderToStaticMarkup(
      <TenantPills options={options} value={['a']} onRemove={vi.fn()} onAdd={vi.fn()} />,
    )
    expect(html).toMatch(/aria-label="Remove Alpha Station"[^>]*disabled=""/)
  })

  it('hides the add button when every tenant is assigned', () => {
    const html = renderToStaticMarkup(
      <TenantPills options={options} value={['a', 'b', 'c']} onRemove={vi.fn()} onAdd={vi.fn()} />,
    )
    expect(html).not.toContain('Add tenant')
  })

  it('renders read-only pills without controls', () => {
    const html = renderToStaticMarkup(<TenantPills options={options} value={['a', 'b']} readOnly />)
    expect(html).toContain('Alpha Station')
    expect(html).not.toContain('Remove')
    expect(html).not.toContain('Add tenant')
  })
})

describe('tenant draft helpers', () => {
  it('offers only unassigned tenants', () => {
    expect(availableTenants(options, ['a']).map((option) => option.id)).toEqual(['b', 'c'])
  })

  it('adds without duplicates and never removes the last tenant', () => {
    expect(addTenant(['a'], 'b')).toEqual(['a', 'b'])
    expect(addTenant(['a'], 'a')).toEqual(['a'])
    expect(removeTenant(['a', 'b'], 'a')).toEqual(['b'])
    expect(removeTenant(['a'], 'a')).toEqual(['a'])
  })

  it('detects changes regardless of order', () => {
    expect(hasTenantChanges(['a', 'b'], ['b', 'a'])).toBe(false)
    expect(hasTenantChanges(['a', 'b'], ['a'])).toBe(true)
    expect(hasTenantChanges(['a'], ['b'])).toBe(true)
  })
})
