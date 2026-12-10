import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { ReportDetailPage } from '~/features/reports/report-detail'
import { reportDetailParamsSchema } from '~/features/reports/report-detail/report-detail.schema'
import { parseReportsDateRange } from '~/features/reports/reports-route'

export const metadata: Metadata = { title: 'Shift report' }

export default async function ReportDetailRoute({
  params,
  searchParams,
}: {
  params: Promise<{ reportId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const result = reportDetailParamsSchema.safeParse(await params)
  if (!result.success) redirect('/report')

  return (
    <ReportDetailPage
      reportId={result.data.reportId}
      initialRange={parseReportsDateRange(await searchParams)}
    />
  )
}
