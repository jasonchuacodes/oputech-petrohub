import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SheetMultiSelect, summarize, toggle } from './sheet-multi-select'

const options = [
  { value: 'draft', label: 'Draft' },
  { value: 'submitted', label: 'Submitted' },
  { value: 'revoked', label: 'Revoked' },
] as const

describe('SheetMultiSelect', () => {
  it('renders the label and a summary of the selection', () => {
    const html = renderToStaticMarkup(
      <SheetMultiSelect
        label="Status"
        title="Filter by status"
        options={options}
        value={['draft', 'submitted']}
        onValueChange={vi.fn()}
      />,
    )

    expect(html).toContain('Status')
    expect(html).toContain('Draft, Submitted')
    expect(html).toContain('aria-label="Status: Draft, Submitted"')
  })

  it('summarizes every option as All', () => {
    expect(summarize(options, ['revoked', 'draft', 'submitted'])).toBe('All')
    expect(summarize(options, ['revoked'])).toBe('Revoked')
  })

  it('toggles values in option order and allows clearing to zero', () => {
    expect(toggle(options, ['submitted'], 'draft')).toEqual(['draft', 'submitted'])
    expect(toggle(options, ['draft', 'submitted'], 'draft')).toEqual(['submitted'])
    expect(toggle(options, ['revoked'], 'revoked')).toEqual([])
  })

  it('count summary and placeholder', () => {
    expect(summarize(options, [], { placeholder: 'None assigned' })).toBe('None assigned')
    expect(summarize(options, ['draft', 'submitted'], { mode: 'count' })).toBe('2 selected')
  })

  it('field variant renders a removable pill per selected option', () => {
    const html = renderToStaticMarkup(
      <SheetMultiSelect
        label="Status"
        title="Filter by status"
        variant="field"
        options={options}
        value={['draft', 'revoked']}
        onValueChange={vi.fn()}
      />,
    )

    expect(html).toContain('>Draft<')
    expect(html).toContain('>Revoked<')
    expect(html).toContain('aria-label="Remove Draft"')
    expect(html).toContain('aria-label="Remove Revoked"')
  })

  it('filter variant renders no pills', () => {
    const html = renderToStaticMarkup(
      <SheetMultiSelect
        label="Status"
        title="Filter by status"
        options={options}
        value={['draft']}
        onValueChange={vi.fn()}
      />,
    )

    expect(html).not.toContain('aria-label="Remove Draft"')
  })
})
