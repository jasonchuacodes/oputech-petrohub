import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose'
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose'

export enum TankReadingKind {
  DELIVERY = 'delivery',
  DIPPED = 'dipped',
  MANUAL_OVERRIDE = 'manual_override',
}

@Schema({ _id: false })
export class DeliveryLine {
  @Prop({ required: true, type: Types.ObjectId })
  productId!: Types.ObjectId

  @Prop({ required: true, trim: true, type: String })
  productName!: string

  @Prop({ required: true, type: MongooseSchema.Types.Decimal128 })
  quantity!: Types.Decimal128
}

const DeliveryLineSchema = SchemaFactory.createForClass(DeliveryLine)

@Schema({ _id: false })
export class TankReading {
  @Prop({ required: true, type: Types.ObjectId })
  tankId!: Types.ObjectId

  @Prop({ required: true, trim: true, type: String })
  tankLabel!: string

  @Prop({ required: true, type: Types.ObjectId })
  productId!: Types.ObjectId

  @Prop({ required: true, trim: true, type: String })
  productName!: string

  @Prop({ type: MongooseSchema.Types.Decimal128 })
  beforeReading?: Types.Decimal128

  @Prop({ required: true, type: MongooseSchema.Types.Decimal128 })
  afterReading!: Types.Decimal128
}

const TankReadingSchema = SchemaFactory.createForClass(TankReading)

@Schema({ collection: 'tankReadingRecords', timestamps: true, versionKey: 'revision' })
export class TankReadingRecord {
  @Prop({ required: true, type: Types.ObjectId, index: true })
  tenantId!: Types.ObjectId

  @Prop({ required: true, trim: true, type: String })
  readingDate!: string

  @Prop({ required: true, enum: TankReadingKind, default: TankReadingKind.DELIVERY, type: String })
  kind!: TankReadingKind

  @Prop({ required: true, type: [DeliveryLineSchema] })
  lines!: DeliveryLine[]

  @Prop({ required: true, type: [TankReadingSchema] })
  tankReadings!: TankReading[]

  @Prop({ trim: true, type: String })
  notes?: string

  @Prop({ required: true, type: Types.ObjectId })
  createdById!: Types.ObjectId

  @Prop({ required: true, trim: true, type: String })
  createdByName!: string

  @Prop({ type: Types.ObjectId })
  updatedById?: Types.ObjectId

  @Prop({ trim: true, type: String })
  updatedByName?: string

  @Prop({ type: Date })
  deletedAt?: Date

  @Prop({ type: Types.ObjectId })
  deletedById?: Types.ObjectId

  @Prop({ trim: true, type: String })
  deletedByName?: string

  @Prop({ required: true, trim: true, type: String })
  idempotencyKey!: string

  revision!: number
  createdAt!: Date
  updatedAt!: Date
}

export type TankReadingRecordDocument = HydratedDocument<TankReadingRecord>
export const TankReadingRecordSchema = SchemaFactory.createForClass(TankReadingRecord)
TankReadingRecordSchema.index({ tenantId: 1, readingDate: -1, createdAt: -1, _id: -1 })
TankReadingRecordSchema.index({ tenantId: 1, idempotencyKey: 1 }, { unique: true })
TankReadingRecordSchema.index({ tenantId: 1, 'tankReadings.tankId': 1, createdAt: -1, _id: -1 })
