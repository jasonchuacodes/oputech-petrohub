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

  it('toggles values in option order and never empties the selection', () => {
    expect(toggle(options, ['submitted'], 'draft')).toEqual(['draft', 'submitted'])
    expect(toggle(options, ['draft', 'submitted'], 'draft')).toEqual(['submitted'])
    expect(toggle(options, ['revoked'], 'revoked')).toEqual(['revoked'])
  })
})
