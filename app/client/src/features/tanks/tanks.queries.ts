import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CreateDeliveryDocument,
  CreateTankReadingDocument,
  DeleteDeliveryDocument,
  DeleteTankReadingDocument,
  TankReadingRecordsDocument,
  UpdateDeliveryDocument,
  UpdateTankReadingDocument,
  type CreateDeliveryInput,
  type CreateTankReadingInput,
  type DeleteDeliveryInput,
  type DeleteTankReadingInput,
  type TankReadingRecordsInput,
  type UpdateDeliveryInput,
  type UpdateTankReadingInput,
} from '~/generated/graphql'
import { graphqlClient } from '~/lib/graphql'

export const tankReadingRecordKeys = {
  all: (tenantId: string) => ['tank-reading-records', tenantId] as const,
  list: (tenantId: string, input: TankReadingRecordsInput) => ['tank-reading-records', tenantId, input] as const,
}

export const tankReadingRecordPageSize = 20

export function tankReadingRecordsInput(
  offset = 0,
  kind?: TankReadingRecordsInput['kind'],
): TankReadingRecordsInput {
  return { offset, limit: tankReadingRecordPageSize, kind }
}

export function tankReadingRecordsQueryOptions(tenantId: string, input: TankReadingRecordsInput) {
  return queryOptions({
    queryKey: tankReadingRecordKeys.list(tenantId, input),
    queryFn: async () => (await graphqlClient.request(TankReadingRecordsDocument, { input }, { tenantId })).tankReadingRecords,
  })
}

export function useTankReadingRecordsQuery(tenantId: string, input: TankReadingRecordsInput) {
  return useQuery(tankReadingRecordsQueryOptions(tenantId, input))
}

function useTankReadingRecordMutation<T>(tenantId: string, mutationFn: (input: T) => Promise<unknown>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tankReadingRecordKeys.all(tenantId) }),
        queryClient.invalidateQueries({ queryKey: ['fuel-setup', tenantId] }),
      ])
    },
  })
}

export function useCreateDeliveryMutation(tenantId: string) {
  return useTankReadingRecordMutation(tenantId, async (input: CreateDeliveryInput) =>
    (await graphqlClient.request(CreateDeliveryDocument, { input }, { tenantId })).createDelivery,
  )
}

export function useUpdateDeliveryMutation(tenantId: string) {
  return useTankReadingRecordMutation(tenantId, async (input: UpdateDeliveryInput) =>
    (await graphqlClient.request(UpdateDeliveryDocument, { input }, { tenantId })).updateDelivery,
  )
}

export function useDeleteDeliveryMutation(tenantId: string) {
  return useTankReadingRecordMutation(tenantId, async (input: DeleteDeliveryInput) =>
    (await graphqlClient.request(DeleteDeliveryDocument, { input }, { tenantId })).deleteDelivery,
  )
}

export function useCreateTankReadingMutation(tenantId: string) {
  return useTankReadingRecordMutation(tenantId, async (input: CreateTankReadingInput) =>
    (await graphqlClient.request(CreateTankReadingDocument, { input }, { tenantId })).createTankReading,
  )
}

export function useUpdateTankReadingMutation(tenantId: string) {
  return useTankReadingRecordMutation(tenantId, async (input: UpdateTankReadingInput) =>
    (await graphqlClient.request(UpdateTankReadingDocument, { input }, { tenantId })).updateTankReading,
  )
}

export function useDeleteTankReadingMutation(tenantId: string) {
  return useTankReadingRecordMutation(tenantId, async (input: DeleteTankReadingInput) =>
    (await graphqlClient.request(DeleteTankReadingDocument, { input }, { tenantId })).deleteTankReading,
  )
}
