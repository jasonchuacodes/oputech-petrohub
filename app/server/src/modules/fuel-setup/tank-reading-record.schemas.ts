import { Types } from 'mongoose'
import { z } from 'zod'

const decimalSchema = z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,3})?$/)
const positiveDecimalSchema = decimalSchema.refine((value) => Number(value) >= 0)
const localDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
})
const optionalNotesSchema = z.preprocess(
  (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
  z.string().trim().max(1000).nullish(),
).transform((value) => value ?? undefined)

export const tankReadingRecordsInputSchema = z.object({
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(100).default(20),
  kind: z.enum(['delivery', 'dipped', 'manual_override']).optional(),
}).strict()
export type TankReadingRecordsInput = z.infer<typeof tankReadingRecordsInputSchema>

const deliveryLineSchema = z.object({
  productId: z.instanceof(Types.ObjectId),
  quantity: positiveDecimalSchema,
}).strict()

const deliveryReadingSchema = z.object({
  tankId: z.instanceof(Types.ObjectId),
  beforeReading: decimalSchema,
  afterReading: decimalSchema,
}).strict()

const deliveryValuesSchema = z.object({
  readingDate: localDateSchema,
  lines: z.array(deliveryLineSchema).min(1).max(50),
  tankReadings: z.array(deliveryReadingSchema).min(1).max(100),
  notes: optionalNotesSchema,
})

export const createDeliveryInputSchema = deliveryValuesSchema.extend({
  idempotencyKey: z.string().trim().min(8).max(100),
}).strict()
export type CreateDeliveryInput = z.infer<typeof createDeliveryInputSchema>

export const updateDeliveryInputSchema = deliveryValuesSchema.extend({
  recordId: z.instanceof(Types.ObjectId),
  expectedRevision: z.number().int().min(0),
}).strict()
export type UpdateDeliveryInput = z.infer<typeof updateDeliveryInputSchema>

export const deleteDeliveryInputSchema = z.object({
  recordId: z.instanceof(Types.ObjectId),
  expectedRevision: z.number().int().min(0),
}).strict()
export type DeleteDeliveryInput = z.infer<typeof deleteDeliveryInputSchema>

const tankReadingEntrySchema = z.object({
  tankId: z.instanceof(Types.ObjectId),
  reading: positiveDecimalSchema,
}).strict()

export const createTankReadingInputSchema = z.object({
  readingDate: localDateSchema,
  tankReadings: z.array(tankReadingEntrySchema).min(1).max(100),
  notes: optionalNotesSchema,
  idempotencyKey: z.string().trim().min(8).max(100),
}).strict()
export type CreateTankReadingInput = z.infer<typeof createTankReadingInputSchema>

export const updateTankReadingInputSchema = z.object({
  recordId: z.instanceof(Types.ObjectId),
  expectedRevision: z.number().int().min(0),
  readingDate: localDateSchema,
  tankReadings: z.array(tankReadingEntrySchema).min(1).max(100),
  notes: optionalNotesSchema,
}).strict()
export type UpdateTankReadingInput = z.infer<typeof updateTankReadingInputSchema>

export const deleteTankReadingInputSchema = z.object({
  recordId: z.instanceof(Types.ObjectId),
  expectedRevision: z.number().int().min(0),
}).strict()
export type DeleteTankReadingInput = z.infer<typeof deleteTankReadingInputSchema>
