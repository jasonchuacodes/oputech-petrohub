import { describe, expect, it } from 'vitest'
import {
  parseReportsDateRange,
  reportDetailHref,
  reportsListHref,
} from './reports-route'

describe('reports routes', () => {
  const range = { startDate: '2026-11-02', endDate: '2026-11-08' }

  it('parses a complete ordered date range', () => {
    expect(parseReportsDateRange({ start: range.startDate, end: range.endDate })).toEqual(range)
  })

  it('rejects incomplete and reversed date ranges', () => {
    expect(parseReportsDateRange({ start: range.startDate })).toBeUndefined()
    expect(parseReportsDateRange({ start: range.endDate, end: range.startDate })).toBeUndefined()
  })

  it('builds hrefs with and without a range', () => {
    expect(reportsListHref()).toBe('/report')
    expect(reportsListHref(range)).toBe('/report?start=2026-11-02&end=2026-11-08')
    expect(reportDetailHref('507f1f77bcf86cd799439011')).toBe('/report/507f1f77bcf86cd799439011')
    expect(reportDetailHref('507f1f77bcf86cd799439011', range)).toBe(
      '/report/507f1f77bcf86cd799439011?start=2026-11-02&end=2026-11-08',
    )
  })
})
