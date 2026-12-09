import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import {
  CreateReportDocument,
  DeleteReportDocument,
  FinancialSummaryDocument,
  ReportCreationContextDocument,
  ReportDocument,
  ReportsDocument,
  SaveReportDraftDocument,
  SubmitReportDocument,
  UpdateReportRemarksDocument,
  UpdateSubmittedReportDocument,
  type CreateReportInput,
  type DeleteReportInput,
  type FinancialSummaryInput,
  type ReportFieldsFragment,
  type ReportDetailFieldsFragment,
  type ReportsInput,
  type ReportStatus,
  type ReportTransitionInput,
  type SaveReportDraftInput,
  type UpdateReportRemarksInput,
  type UpdateSubmittedReportInput,
} from '~/generated/graphql'
import { graphqlClient } from '~/lib/graphql'
import { inventoryKeys } from '../inventory/inventory.queries'

export type ReportRecord = ReportFieldsFragment
export type ReportDetailRecord = ReportDetailFieldsFragment

export const reportKeys = {
  all: (tenantId: string) => ['reports', tenantId] as const,
  contexts: (tenantId: string) => ['reports', tenantId, 'creation-context'] as const,
  context: (tenantId: string, businessDate?: string) =>
    [...reportKeys.contexts(tenantId), businessDate ?? 'today'] as const,
  lists: (tenantId: string) => ['reports', tenantId, 'list'] as const,
  list: (tenantId: string, input: ReportsInput) =>
    [...reportKeys.lists(tenantId), input] as const,
  detail: (tenantId: string, reportId: string) => ['reports', tenantId, reportId] as const,
  financialSummaries: (tenantId: string) => [...reportKeys.all(tenantId), 'financial-summary'] as const,
  financialSummary: (tenantId: string, input: FinancialSummaryInput) =>
    [...reportKeys.financialSummaries(tenantId), input] as const,
}

export const reportStatuses = ['draft', 'submitted', 'revoked'] as const satisfies readonly ReportStatus[]
export const defaultReportStatuses: readonly ReportStatus[] = ['draft', 'submitted']

export function reportsPageInput(
  range: { startDate: string; endDate: string },
  administrator: boolean,
  statuses: readonly ReportStatus[] = defaultReportStatuses,
): ReportsInput {
  return {
    startDate: administrator ? range.startDate : undefined,
    endDate: administrator ? range.endDate : undefined,
    statuses: [...statuses],
    offset: 0,
    limit: 100,
  }
}

export function submittedReportsInput(date: string): ReportsInput {
  return { startDate: date, endDate: date, submittedOnly: true, offset: 0, limit: 5 }
}

export function reportCreationContextQueryOptions(tenantId: string, businessDate?: string) {
  return queryOptions({
    queryKey: reportKeys.context(tenantId, businessDate),
    queryFn: async () =>
      (
        await graphqlClient.request(
          ReportCreationContextDocument,
          { input: businessDate ? { businessDate } : null },
          { tenantId },
        )
      ).reportCreationContext,
  })
}

export function useReportCreationContextQuery(tenantId: string, businessDate?: string) {
  return useQuery({
    ...reportCreationContextQueryOptions(tenantId, businessDate),
    placeholderData: keepPreviousData,
  })
}

export function reportsQueryOptions(tenantId: string, input: ReportsInput = {}) {
  return queryOptions({
    queryKey: reportKeys.list(tenantId, input),
    queryFn: async () =>
      (await graphqlClient.request(ReportsDocument, { input }, { tenantId }))
        .reports,
  })
}

export function useReportsQuery(tenantId: string, input: ReportsInput = {}) {
  return useQuery(reportsQueryOptions(tenantId, input))
}

export function financialSummaryQueryOptions(tenantId: string, input: FinancialSummaryInput) {
  return queryOptions({
    queryKey: reportKeys.financialSummary(tenantId, input),
    queryFn: async () =>
      (await graphqlClient.request(FinancialSummaryDocument, { input }, { tenantId }))
        .financialSummary,
  })
}

export function useFinancialSummaryQuery(tenantId: string, input: FinancialSummaryInput) {
  return useQuery(financialSummaryQueryOptions(tenantId, input))
}

export function reportQueryOptions(tenantId: string, reportId: string) {
  return queryOptions({
    queryKey: reportKeys.detail(tenantId, reportId),
    queryFn: async () =>
      (await graphqlClient.request(ReportDocument, { input: { reportId } }, { tenantId })).report,
  })
}

export function useReportQuery(tenantId: string, reportId: string) {
  return useQuery(reportQueryOptions(tenantId, reportId))
}

export function useCreateReportMutation(tenantId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: CreateReportInput) =>
      (await graphqlClient.request(CreateReportDocument, { input }, { tenantId })).createReport,
    onSuccess: async ({ report }) => {
      queryClient.setQueryData(reportKeys.detail(tenantId, report.id), report)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: reportKeys.contexts(tenantId) }),
        queryClient.invalidateQueries({ queryKey: reportKeys.lists(tenantId) }),
      ])
    },
  })
}

export function useSubmitReportMutation(tenantId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: ReportTransitionInput) =>
      (await graphqlClient.request(SubmitReportDocument, { input }, { tenantId })).submitReport,
    onSuccess: async (report) => {
      queryClient.setQueryData(reportKeys.detail(tenantId, report.id), report)
      await queryClient.invalidateQueries({ queryKey: reportKeys.all(tenantId) })
      await queryClient.invalidateQueries({ queryKey: inventoryKeys.all(tenantId) })
    },
  })
}

export function useSaveReportDraftMutation(tenantId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: SaveReportDraftInput) =>
      (await graphqlClient.request(SaveReportDraftDocument, { input }, { tenantId })).saveReportDraft,
    onSuccess: (report) => {
      queryClient.setQueryData<ReportDetailRecord>(
        reportKeys.detail(tenantId, report.id),
        (current) => !current || report.revision >= current.revision ? report : current,
      )
      void queryClient.invalidateQueries({ queryKey: reportKeys.lists(tenantId) })
    },
  })
}

export function useUpdateSubmittedReportMutation(tenantId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: UpdateSubmittedReportInput) =>
      (await graphqlClient.request(UpdateSubmittedReportDocument, { input }, { tenantId }))
        .updateSubmittedReport,
    onSuccess: async (report) => {
      queryClient.setQueryData(reportKeys.detail(tenantId, report.id), report)
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: reportKeys.all(tenantId),
          predicate: (query) => query.queryKey[2] !== report.id,
        }),
        queryClient.invalidateQueries({ queryKey: inventoryKeys.all(tenantId) }),
      ])
    },
  })
}

export function useUpdateReportRemarksMutation(tenantId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: UpdateReportRemarksInput) =>
      (await graphqlClient.request(UpdateReportRemarksDocument, { input }, { tenantId })).updateReportRemarks,
    onSuccess: async (report) => {
      queryClient.setQueryData(reportKeys.detail(tenantId, report.id), report)
      await queryClient.invalidateQueries({ queryKey: reportKeys.lists(tenantId) })
    },
  })
}

export function useDeleteReportMutation(tenantId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: DeleteReportInput) =>
      (await graphqlClient.request(DeleteReportDocument, { input }, { tenantId })).deleteReport,
    onSuccess: async (report) => {
      queryClient.setQueryData(reportKeys.detail(tenantId, report.id), report)
      await queryClient.invalidateQueries({ queryKey: reportKeys.all(tenantId) })
      await queryClient.invalidateQueries({ queryKey: inventoryKeys.all(tenantId) })
    },
  })
}
