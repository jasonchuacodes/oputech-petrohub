import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose'
import { HydratedDocument, Types } from 'mongoose'
import { UserDeactivationReason } from '../../users/schemas/user-tenant-deactivation.schema'

@Schema({ _id: false })
export class TenantAccessDeactivation {
  @Prop({ required: true, enum: UserDeactivationReason, type: String })
  reason!: UserDeactivationReason

  @Prop({ trim: true, maxlength: 500, type: String })
  details?: string

  @Prop({ required: true, type: String })
  effectiveDate!: string

  @Prop({ required: true, type: String })
  timezone!: string

  @Prop({ required: true, type: Date })
  effectiveAt!: Date

  @Prop({ required: true, type: Date })
  recordedAt!: Date

  @Prop({ required: true, type: Types.ObjectId })
  recordedById!: Types.ObjectId

  @Prop({ required: true, trim: true, type: String })
  recordedByName!: string
}

export const TenantAccessDeactivationSchema = SchemaFactory.createForClass(TenantAccessDeactivation)

/**
 * Grants a non-superadmin user access to a tenant. One record per access period:
 * re-granting after a deactivation supersedes the previous record (isCurrent: false)
 * so deactivation history is preserved.
 */
@Schema({ collection: 'tenantAccess', timestamps: true })
export class TenantAccess {
  @Prop({ required: true, type: Types.ObjectId })
  userId!: Types.ObjectId

  @Prop({ required: true, type: Types.ObjectId })
  tenantId!: Types.ObjectId

  @Prop({ required: true, type: Types.ObjectId })
  accountHolderId!: Types.ObjectId

  @Prop({ required: true, default: true, type: Boolean })
  isCurrent!: boolean

  @Prop({ required: true, type: Date })
  grantedAt!: Date

  @Prop({ type: Types.ObjectId })
  grantedById?: Types.ObjectId

  @Prop({ type: TenantAccessDeactivationSchema })
  deactivation?: TenantAccessDeactivation

  createdAt!: Date
  updatedAt!: Date
}

export type TenantAccessDocument = HydratedDocument<TenantAccess>
export type TenantAccessRecord = TenantAccess & { _id: Types.ObjectId }
export const TenantAccessSchema = SchemaFactory.createForClass(TenantAccess)

TenantAccessSchema.index(
  { userId: 1, tenantId: 1 },
  { unique: true, partialFilterExpression: { isCurrent: true } },
)
TenantAccessSchema.index({ tenantId: 1, isCurrent: 1, 'deactivation.effectiveAt': 1 })
TenantAccessSchema.index({ userId: 1, isCurrent: 1 })
