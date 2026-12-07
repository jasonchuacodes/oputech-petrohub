import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { ClientSession, FilterQuery, Model, Types } from 'mongoose'
import { User, UserStatus } from '../users/schemas/user.schema'
import {
  TenantAccess,
  TenantAccessDeactivation,
  TenantAccessRecord,
} from './schemas/tenant-access.schema'

export enum TenantUserAvailability {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
}

export type GrantTenantAccessInput = {
  userId: Types.ObjectId
  tenantId: Types.ObjectId
  accountHolderId: Types.ObjectId
  grantedById?: Types.ObjectId
}

export function isTenantAccessActive(
  record: Pick<TenantAccess, 'isCurrent' | 'deactivation'> | null | undefined,
  asOf = new Date(),
): boolean {
  if (!record?.isCurrent) return false
  return !record.deactivation || record.deactivation.effectiveAt.getTime() > asOf.getTime()
}

@Injectable()
export class TenantAccessService {
  constructor(
    @InjectModel(TenantAccess.name) private readonly access: Model<TenantAccess>,
  ) {}

  findCurrent(
    userId: Types.ObjectId,
    tenantId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<TenantAccessRecord | null> {
    return this.access
      .findOne({ userId, tenantId, isCurrent: true })
      .session(session ?? null)
      .lean<TenantAccessRecord>()
      .exec()
  }

  listCurrentForUser(userId: Types.ObjectId, session?: ClientSession): Promise<TenantAccessRecord[]> {
    return this.access
      .find({ userId, isCurrent: true })
      .sort({ grantedAt: 1, _id: 1 })
      .session(session ?? null)
      .lean<TenantAccessRecord[]>()
      .exec()
  }

  async activeTenantIdsForUser(
    userId: Types.ObjectId,
    asOf = new Date(),
    session?: ClientSession,
  ): Promise<Types.ObjectId[]> {
    const records = await this.listCurrentForUser(userId, session)
    return records
      .filter((record) => isTenantAccessActive(record, asOf))
      .map((record) => record.tenantId)
  }

  /** Current access records for a tenant, keyed by user id hex. */
  async currentByUser(
    tenantId: Types.ObjectId,
    userIds?: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<Map<string, TenantAccessRecord>> {
    const records = await this.access
      .find({ tenantId, isCurrent: true, ...(userIds ? { userId: { $in: userIds } } : {}) })
      .session(session ?? null)
      .lean<TenantAccessRecord[]>()
      .exec()
    return new Map(records.map((record) => [record.userId.toHexString(), record]))
  }

  /** Users with a current access record (active or deactivated) for the tenant. */
  async assignedUserIds(tenantId: Types.ObjectId, session?: ClientSession): Promise<Types.ObjectId[]> {
    const ids = await this.access
      .distinct('userId', { tenantId, isCurrent: true })
      .session(session ?? null)
      .exec()
    return ids as Types.ObjectId[]
  }

  /**
   * User filter scoped to a tenant by access availability. Inactive covers users whose
   * tenant access deactivation is due, plus globally disabled users assigned to the tenant.
   */
  async userFilter(
    tenantId: Types.ObjectId,
    availability: TenantUserAvailability,
    asOf = new Date(),
    session?: ClientSession,
  ): Promise<FilterQuery<User>> {
    const records = await this.access
      .find({ tenantId, isCurrent: true })
      .select('userId deactivation isCurrent')
      .session(session ?? null)
      .lean<TenantAccessRecord[]>()
      .exec()
    const active = records.filter((record) => isTenantAccessActive(record, asOf))
    if (availability === TenantUserAvailability.ACTIVE) {
      return { _id: { $in: active.map((record) => record.userId) }, status: UserStatus.ACTIVE }
    }
    const due = records.filter((record) => !isTenantAccessActive(record, asOf))
    return {
      $or: [
        { _id: { $in: records.map((record) => record.userId) }, status: UserStatus.DISABLED },
        { _id: { $in: due.map((record) => record.userId) } },
      ],
    }
  }

  /** Earliest scheduled (future) deactivation for the tenant. */
  async nextTransitionAt(tenantId: Types.ObjectId, asOf = new Date()): Promise<Date | null> {
    const next = await this.access
      .findOne({ tenantId, isCurrent: true, 'deactivation.effectiveAt': { $gt: asOf } })
      .sort({ 'deactivation.effectiveAt': 1 })
      .select('deactivation')
      .lean<TenantAccessRecord>()
      .exec()
    return next?.deactivation?.effectiveAt ?? null
  }

  /**
   * Grants access. Idempotent for an already-active grant; a deactivated (or scheduled)
   * record is superseded by a fresh one so its history is kept.
   */
  async grant(input: GrantTenantAccessInput, session?: ClientSession): Promise<TenantAccessRecord> {
    const current = await this.findCurrent(input.userId, input.tenantId, session)
    if (current && !current.deactivation) return current
    if (current) {
      await this.access.updateOne(
        { _id: current._id, isCurrent: true },
        { $set: { isCurrent: false } },
        { session },
      )
    }
    const [created] = await this.access.create(
      [
        {
          userId: input.userId,
          tenantId: input.tenantId,
          accountHolderId: input.accountHolderId,
          isCurrent: true,
          grantedAt: new Date(),
          ...(input.grantedById ? { grantedById: input.grantedById } : {}),
        },
      ],
      { session },
    )
    if (!created) throw new Error('Tenant access could not be created.')
    return created.toObject<TenantAccessRecord>()
  }

  /** Records a deactivation on the current, not-yet-deactivated access. Returns null on conflict. */
  async deactivate(
    userId: Types.ObjectId,
    tenantId: Types.ObjectId,
    deactivation: TenantAccessDeactivation,
    session?: ClientSession,
  ): Promise<TenantAccessRecord | null> {
    return this.access
      .findOneAndUpdate(
        { userId, tenantId, isCurrent: true, deactivation: { $exists: false } },
        { $set: { deactivation } },
        { new: true, runValidators: true, session },
      )
      .lean<TenantAccessRecord>()
      .exec()
  }

  /**
   * Immediate revoke: deactivates the current access now, replacing a deactivation that is
   * only scheduled for the future. Returns null if access is already inactive.
   */
  async deactivateNow(
    userId: Types.ObjectId,
    tenantId: Types.ObjectId,
    deactivation: TenantAccessDeactivation,
    session?: ClientSession,
  ): Promise<TenantAccessRecord | null> {
    return this.access
      .findOneAndUpdate(
        {
          userId,
          tenantId,
          isCurrent: true,
          $or: [
            { deactivation: { $exists: false } },
            { 'deactivation.effectiveAt': { $gt: deactivation.effectiveAt } },
          ],
        },
        { $set: { deactivation } },
        { new: true, runValidators: true, session },
      )
      .lean<TenantAccessRecord>()
      .exec()
  }

  async deleteForTenant(tenantId: Types.ObjectId, session?: ClientSession): Promise<number> {
    const result = await this.access.deleteMany({ tenantId }, { session })
    return result.deletedCount
  }

  async deleteForUsers(userIds: Types.ObjectId[], session?: ClientSession): Promise<number> {
    if (userIds.length === 0) return 0
    const result = await this.access.deleteMany({ userId: { $in: userIds } }, { session })
    return result.deletedCount
  }
}
