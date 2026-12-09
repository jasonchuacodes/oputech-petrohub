import { describe, expect, it } from 'vitest'
import type { ReportDetailRecord } from '../reports.queries'
import { calculatePreview, formatDisposalVolume } from './utils'

const report = {
  incomeEntries: [],
  expenseEntries: [],
  lubricantSales: [],
  disposals: {
    readings: [{ openingReading: '100.000', unitPrice: '10.00' }],
  },
} as unknown as ReportDetailRecord

describe('disposal preview', () => {
  it('deducts calibration from the reading difference', () => {
    const preview = calculatePreview(report, {
      disposalReadings: [{ closingReading: '110.000', calibration: '2.000' }],
    })

    expect(preview.readings).toEqual([{ net: '8.000', sales: '80.00' }])
    expect(preview.disposalsComplete).toBe(true)
  })

  it('keeps a zero net disposal complete', () => {
    const preview = calculatePreview(report, {
      disposalReadings: [{ closingReading: '110.000', calibration: '10.000' }],
    })

    expect(preview.readings[0]?.net).toBe('0.000')
    expect(preview.disposalsComplete).toBe(true)
  })

  it.each([
    { closingReading: '', calibration: '0' },
    { closingReading: '99', calibration: '0' },
    { closingReading: '110', calibration: '11' },
    { closingReading: '110', calibration: '-1' },
    { closingReading: 'Infinity', calibration: '0' },
  ])('marks invalid disposal values unavailable', (reading) => {
    const preview = calculatePreview(report, { disposalReadings: [reading] })

    expect(preview.readings).toEqual([{}])
    expect(preview.disposalsComplete).toBe(false)
  })

  it('flags assignees and lubricant sales presence', () => {
    const empty = calculatePreview(report, {})
    expect(empty.hasAssignees).toBe(false)
    expect(empty.hasLubricantSales).toBe(false)

    const populated = calculatePreview(report, {
      assigneeIds: ['user-1'],
      lubricantSales: [{ amount: '150.00' }],
    })
    expect(populated.hasAssignees).toBe(true)
    expect(populated.hasLubricantSales).toBe(true)
  })

  it('formats net volume in liters', () => {
    expect(formatDisposalVolume('30')).toBe('30.000 L')
    expect(formatDisposalVolume('0')).toBe('0.000 L')
    expect(formatDisposalVolume(undefined)).toBe('—')
  })
})
