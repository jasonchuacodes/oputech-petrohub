import { z } from 'zod'
import { objectIdSchema } from '~/utils/object-id'
export const reportDetailParamsSchema = z.object({
  reportId: objectIdSchema,
})

const moneyInputSchema = z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/, 'Use up to 2 decimal places')
const meterInputSchema = z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,3})?$/, 'Use up to 3 decimal places')

export const reportRemarksSchema = z.string().trim().max(1000, 'Remarks must be 1,000 characters or fewer')

const reportEntryBaseSchema = z.object({
  id: z.string().min(1),
  recurringIncomeFieldId: z.string().nullable(),
  description: z.string().trim().min(1, 'Description is required').max(120),
  notes: z.string().max(240),
})

export const reportEntrySchema = reportEntryBaseSchema.extend({
  amount: moneyInputSchema.refine((value) => Number(value) > 0, 'Amount must be greater than zero'),
})

export const reportIncomeEntrySchema = reportEntryBaseSchema.extend({
  amount: z.union([z.literal(''), moneyInputSchema]),
}).superRefine((entry, context) => {
  if (!entry.recurringIncomeFieldId && (!entry.amount || Number(entry.amount) <= 0)) {
    context.addIssue({ code: 'custom', message: 'Amount must be greater than zero', path: ['amount'] })
  }
})

export const disposalReadingSchema = z.object({
  meterId: z.string().min(1),
  closingReading: z.union([z.literal(''), meterInputSchema]),
  calibration: meterInputSchema,
})

export const lubricantSaleSchema = z.object({
  id: z.string().min(1),
  productId: objectIdSchema,
  productName: z.string().trim().min(1).max(80),
  unit: z.string().trim().min(1).max(40),
  quantity: z.string().regex(/^[1-9]\d*$/, 'Quantity must be a whole number greater than zero'),
  unitPrice: moneyInputSchema,
  amount: moneyInputSchema,
})

export const reportDetailFormSchema = z.object({
  incomeEntries: z.array(reportIncomeEntrySchema).max(100),
  expenseEntries: z.array(reportEntrySchema).max(100),
  lubricantSales: z.array(lubricantSaleSchema).max(100),
  disposalReadings: z.array(disposalReadingSchema).max(100),
  assigneeIds: z.array(objectIdSchema).max(50),
})

export type ReportDetailFormValues = z.infer<typeof reportDetailFormSchema>
