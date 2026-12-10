import { z } from 'zod'

const localDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

const dateRangeSchema = z
  .object({
    startDate: localDateSchema,
    endDate: localDateSchema,
  })
  .refine(({ startDate, endDate }) => startDate <= endDate)

export type ReportsDateRange = z.infer<typeof dateRangeSchema>

type SearchParams = Record<string, string | string[] | undefined>

export function parseReportsDateRange(searchParams: SearchParams): ReportsDateRange | undefined {
  const result = dateRangeSchema.safeParse({
    startDate: searchParams.start,
    endDate: searchParams.end,
  })
  return result.success ? result.data : undefined
}

function withDateRange(path: string, range?: ReportsDateRange): string {
  if (!range) return path
  const searchParams = new URLSearchParams({ start: range.startDate, end: range.endDate })
  return `${path}?${searchParams.toString()}`
}

export function reportsListHref(range?: ReportsDateRange): string {
  return withDateRange('/report', range)
}

export function reportDetailHref(reportId: string, range?: ReportsDateRange): string {
  return withDateRange(`/report/${reportId}`, range)
}
