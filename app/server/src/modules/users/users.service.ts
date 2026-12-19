import { Injectable } from '@nestjs/common'
import { InjectConnection, InjectModel } from '@nestjs/mongoose'
import { hash } from 'argon2'
import { ClientSession, Connection, FilterQuery, Model, Types } from 'mongoose'
import {
  ConflictException,
  ForbiddenException,
  InvalidInputException,
  NotFoundException,
} from '../../common/exceptions'
import { Session } from '../auth/schemas/session.schema'
import { AttendanceService } from '../attendance/attendance.service'
import { assertLocalDate, localDateFor, startOfLocalDate } from '../attendance/attendance-date'
import { Tenant, TenantStatus } from '../tenants/schemas/tenant.schema'
import {
  TenantAccessDeactivation,
  TenantAccessRecord,
} from '../tenant-access/schemas/tenant-access.schema'
import {
  isTenantAccessActive,
  TenantAccessService,
  TenantUserAvailability,
} from '../tenant-access/tenant-access.service'
import { User, UserDocument, UserRole, UserStatus } from './schemas/user.schema'
import { UserDeactivationReason } from './schemas/user-tenant-deactivation.schema'
import {
  AdminTenantAccessInput,
  CreateUserInput,
  DeactivateUserInput,
  DeleteUserInput,
  ResetUserPasswordInput,
  UserDetailsInput,
  UpdateMyProfileInput,
  UpdateUserInput,
  UsersInput,
} from './users.schemas'

export type AuthenticatedUser = Pick<
  User,
  | 'firstName'
  | 'lastName'
  | 'username'
  | 'status'
  | 'role'
  | 'currentTenantId'
  | 'tenantSelectionVersion'
> & {
  id: Types.ObjectId
  fullName: string
  accountHolderId?: Types.ObjectId
  tenantIds: Types.ObjectId[]
}

type CreateUserBase = {
  firstName?: string
  lastName?: string
  username: string
  passwordHash: string
}

type PersistUserInput =
  | (CreateUserBase & {
      role: UserRole.SUPERADMIN
      accountHolderId?: never
      tenantIds?: never
    })
  | (CreateUserBase & {
      role: UserRole.ADMIN
      accountHolderId: Types.ObjectId
      tenantIds: Types.ObjectId[]
    })
  | (CreateUserBase & {
      role: UserRole.MEMBER
      accountHolderId: Types.ObjectId
      tenantIds: [Types.ObjectId]
    })

export type UserRecord = User & { _id: Types.ObjectId }

export type UserManagementRecord = UserRecord & {
  tenantMembership: {
    tenantId: Types.ObjectId
    availability: TenantUserAvailability
    deactivation: null | {
      reason: TenantAccessDeactivation['reason']
      details?: string
      effectiveDate: string
      timezone: string
      effectiveAt: string
      recordedAt: string
      recordedById: Types.ObjectId
      recordedByName: string
    }
  }
}

export type UserDetailsRecord = Pick<
  User,
  | 'firstName'
  | 'lastName'
  | 'username'
  | 'role'
  | 'status'
  | 'sss'
  | 'pagibig'
  | 'philhealth'
  | 'tin'
  | 'birthday'
  | 'address'
> & {
  id: Types.ObjectId
  fullName: string
  tenantMembership: UserManagementRecord['tenantMembership']
}

export type MyProfileRecord = Omit<UserDetailsRecord, 'tenantMembership'>

export type AdminTenantAccessRecord = {
  tenantId: Types.ObjectId
  tenantName: string
  grantedAt: string
}

type TenantUserScope = {
  accountHolderId: Types.ObjectId
  tenantId: Types.ObjectId
  timezone: string
}

type UserManagementActor = {
  userId: Types.ObjectId
  role: UserRole
  displayName: string
}

type TenantRecord = Tenant & { _id: Types.ObjectId }

@Injectable()
export class UsersService {
  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Session.name) private readonly sessions: Model<Session>,
    @InjectModel(Tenant.name) private readonly tenants: Model<Tenant>,
    @InjectConnection() private readonly connection: Connection,
    private readonly attendance: AttendanceService,
    private readonly tenantAccess: TenantAccessService,
  ) {}

  findByUsername(username: string): Promise<UserDocument | null> {
    return this.users
      .findOne({ username: username.trim().toLowerCase(), status: UserStatus.ACTIVE })
      .select('+passwordHash')
      .exec()
  }

  findById(userId: Types.ObjectId | string): Promise<UserDocument | null> {
    return this.users.findOne({ _id: userId, status: UserStatus.ACTIVE }).exec()
  }

  async usernameExists(username: string): Promise<boolean> {
    return (await this.users.exists({ username: username.trim().toLowerCase() })) !== null
  }

  async create(input: PersistUserInput): Promise<UserDocument> {
    const tenantIds = input.tenantIds ?? []
    if (input.role === UserRole.SUPERADMIN && tenantIds.length > 0) {
      throw new InvalidInputException('Superadmins cannot have tenant assignments.')
    }
    if (input.role === UserRole.MEMBER && tenantIds.length !== 1) {
      throw new InvalidInputException('Members require exactly one tenant.')
    }
    if (input.role === UserRole.ADMIN && tenantIds.length < 1) {
      throw new InvalidInputException('Administrators require at least one tenant.')
    }

    return this.withTransaction(async (session) => {
      const [user] = await this.users.create(
        [
          {
            ...input,
            tenantIds: undefined,
            username: input.username.trim().toLowerCase(),
            status: UserStatus.ACTIVE,
            currentTenantId: tenantIds[0],
          },
        ],
        { session },
      )
      if (!user) throw new Error('User could not be created.')
      for (const tenantId of tenantIds) {
        await this.tenantAccess.grant(
          { userId: user._id, tenantId, accountHolderId: input.accountHolderId! },
          session,
        )
      }
      return user
    })
  }

  async listUsers(
    actor: UserManagementActor,
    scope: TenantUserScope,
    input: UsersInput,
  ): Promise<{
    items: UserManagementRecord[]
    totalCount: number
    asOf: string
    nextTransitionAt: string | null
  }> {
    const asOf = new Date()
    const filter: FilterQuery<User> = {
      accountHolderId: scope.accountHolderId,
      role: this.visibleRoles(actor),
      ...(await this.tenantAccess.userFilter(scope.tenantId, input.availability, asOf)),
    }
    const [items, totalCount, nextTransitionAt] = await Promise.all([
      this.users
        .find(filter)
        .sort({ username: 1, _id: 1 })
        .skip(input.offset)
        .limit(input.limit)
        .lean<UserRecord[]>()
        .exec(),
      this.users.countDocuments(filter).exec(),
      this.tenantAccess.nextTransitionAt(scope.tenantId, asOf),
    ])
    const access = await this.tenantAccess.currentByUser(
      scope.tenantId,
      items.map((user) => user._id),
    )
    return {
      items: items.map((user) =>
        this.toManagementRecord(user, scope.tenantId, asOf, access.get(user._id.toHexString())),
      ),
      totalCount,
      asOf: asOf.toISOString(),
      nextTransitionAt: nextTransitionAt?.toISOString() ?? null,
    }
  }

  async listTenantMembers(scope: Pick<TenantUserScope, 'accountHolderId' | 'tenantId'>): Promise<
    Array<{ id: Types.ObjectId; fullName: string; username: string }>
  > {
    const filter: FilterQuery<User> = {
      accountHolderId: scope.accountHolderId,
      role: UserRole.MEMBER,
      ...(await this.tenantAccess.userFilter(scope.tenantId, TenantUserAvailability.ACTIVE)),
    }
    const users = await this.users
      .find(filter)
      .sort({ username: 1, _id: 1 })
      .limit(500)
      .lean<UserRecord[]>()
      .exec()
    return users.map((user) => ({
      id: user._id,
      fullName: this.getFullName(user),
      username: user.username,
    }))
  }

  async resolveAssignees(
    scope: Pick<TenantUserScope, 'accountHolderId' | 'tenantId'>,
    userIds: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<Array<{ userId: Types.ObjectId; fullName: string }>> {
    if (userIds.length === 0) return []
    const unique = Array.from(new Map(userIds.map((id) => [id.toHexString(), id])).values())
    const tenantFilter = await this.tenantAccess.userFilter(
      scope.tenantId,
      TenantUserAvailability.ACTIVE,
      new Date(),
      session,
    )
    const users = await this.users
      .find({
        accountHolderId: scope.accountHolderId,
        role: UserRole.MEMBER,
        $and: [{ _id: { $in: unique } }, tenantFilter],
      })
      .session(session ?? null)
      .lean<UserRecord[]>()
      .exec()
    if (users.length !== unique.length) {
      throw new InvalidInputException('One or more assignees are not available in this tenant.')
    }
    const byId = new Map(users.map((user) => [user._id.toHexString(), user]))
    return unique.map((id) => {
      const user = byId.get(id.toHexString())!
      return { userId: user._id, fullName: this.getFullName(user) }
    })
  }

  async getUserDetails(
    actor: UserManagementActor,
    scope: TenantUserScope,
    input: UserDetailsInput,
  ): Promise<UserDetailsRecord> {
    const access = await this.tenantAccess.findCurrent(input.userId, scope.tenantId)
    if (!access) throw new NotFoundException('User not found.')
    const user = await this.users
      .findOne({
        _id: input.userId,
        accountHolderId: scope.accountHolderId,
        role: this.visibleRoles(actor),
      })
      .select('+sss +pagibig +philhealth +tin +birthday +address')
      .lean<UserRecord>()
      .exec()
    if (!user) throw new NotFoundException('User not found.')

    const record = this.toManagementRecord(user, scope.tenantId, new Date(), access)
    return {
      id: record._id,
      firstName: record.firstName,
      lastName: record.lastName,
      fullName: this.getFullName(record),
      username: record.username,
      role: record.role,
      status: record.status,
      tenantMembership: record.tenantMembership,
      sss: record.sss,
      pagibig: record.pagibig,
      philhealth: record.philhealth,
      tin: record.tin,
      birthday: record.birthday,
      address: record.address,
    }
  }

  async getMyProfile(userId: Types.ObjectId): Promise<MyProfileRecord> {
    const user = await this.users
      .findOne({ _id: userId, status: UserStatus.ACTIVE })
      .select('+sss +pagibig +philhealth +tin +birthday +address')
      .lean<UserRecord>()
      .exec()
    if (!user) throw new NotFoundException('User not found.')

    return {
      id: user._id,
      firstName: user.firstName,
      lastName: user.lastName,
      fullName: this.getFullName(user),
      username: user.username,
      role: user.role,
      status: user.status,
      sss: user.sss,
      pagibig: user.pagibig,
      philhealth: user.philhealth,
      tin: user.tin,
      birthday: user.birthday,
      address: user.address,
    }
  }

  async provisionUser(
    actor: UserManagementActor,
    scope: TenantUserScope,
    input: CreateUserInput,
  ): Promise<UserDocument> {
    this.assertCanAssignRole(actor.role, input.role)

    let tenantIds: Types.ObjectId[] = [scope.tenantId]
    if (input.tenantIds !== undefined) {
      this.assertSuperadmin(actor)
      if (input.role !== UserRole.ADMIN) {
        throw new InvalidInputException('Only administrators can be assigned to multiple tenants.')
      }
      tenantIds = await this.validateAdminTenants(actor, input.tenantIds)
    }

    try {
      const passwordHash = await hash(input.password)
      return await (input.role === UserRole.ADMIN
        ? this.create({
            username: input.username,
            passwordHash,
            role: UserRole.ADMIN,
            accountHolderId: scope.accountHolderId,
            tenantIds,
          })
        : this.create({
            username: input.username,
            passwordHash,
            role: UserRole.MEMBER,
            accountHolderId: scope.accountHolderId,
            tenantIds: [scope.tenantId],
          }))
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictException('This username is already in use.')
      }
      throw error
    }
  }

  async updateMyProfile(userId: Types.ObjectId, input: UpdateMyProfileInput): Promise<UserDocument> {
    const setFields: Record<string, string> = {
      ...(input.firstName ? { firstName: input.firstName } : {}),
      ...(input.lastName ? { lastName: input.lastName } : {}),
    }
    const unsetFields: Record<string, 1> = {
      ...(input.firstName ? {} : { firstName: 1 as const }),
      ...(input.lastName ? {} : { lastName: 1 as const }),
    }
    for (const field of ['sss', 'pagibig', 'philhealth', 'tin', 'birthday', 'address'] as const) {
      const value = input[field]
      if (value === null) unsetFields[field] = 1
      else if (value !== undefined) setFields[field] = value
    }

    const user = await this.users
      .findOneAndUpdate(
        { _id: userId, status: UserStatus.ACTIVE },
        {
          $set: setFields,
          $unset: unsetFields,
        },
        { new: true, runValidators: true },
      )
      .exec()
    if (!user) throw new NotFoundException('User not found.')
    return user
  }

  async updateUser(
    actor: UserManagementActor,
    scope: TenantUserScope,
    input: UpdateUserInput,
  ): Promise<UserDocument> {
    const { user } = await this.findUserInScope(scope, input.userId)
    this.assertCanManageUser(actor, user)
    this.assertCanAssignRole(actor.role, input.role)

    let tenantIds: Types.ObjectId[] | undefined
    if (input.tenantIds !== undefined) {
      this.assertSuperadmin(actor)
      if (input.role !== UserRole.ADMIN) {
        throw new InvalidInputException('Only administrators can be assigned to multiple tenants.')
      }
      tenantIds = await this.validateAdminTenants(actor, input.tenantIds)
    }

    if (input.role === UserRole.MEMBER && user.role !== UserRole.MEMBER) {
      const assignments = await this.tenantAccess.listCurrentForUser(user._id)
      if (assignments.length !== 1) {
        throw new InvalidInputException(
          'Administrators assigned to multiple tenants cannot be changed to members here.',
        )
      }
    }

    const roleChanged = user.role !== input.role
    const setFields: Record<string, string> = {
      username: input.username,
      role: input.role,
      ...(input.firstName ? { firstName: input.firstName } : {}),
      ...(input.lastName ? { lastName: input.lastName } : {}),
    }
    const unsetFields: Record<string, 1> = {
      ...(input.firstName ? {} : { firstName: 1 as const }),
      ...(input.lastName ? {} : { lastName: 1 as const }),
    }
    for (const field of ['sss', 'pagibig', 'philhealth', 'tin', 'birthday', 'address'] as const) {
      const value = input[field]
      if (value === null) unsetFields[field] = 1
      else if (value !== undefined) setFields[field] = value
    }
    const update = {
      $set: setFields,
      $unset: unsetFields,
      ...(roleChanged ? { $inc: { credentialVersion: 1 } } : {}),
    }

    let updated: UserDocument | null
    try {
      // Profile and tenant assignments save together: a failure in either rolls back both.
      updated = await this.withTransaction(async (session) => {
        const result = await this.users
          .findOneAndUpdate(
            {
              _id: user._id,
              accountHolderId: scope.accountHolderId,
              role: user.role,
              status: UserStatus.ACTIVE,
            },
            update,
            { new: true, runValidators: true, session },
          )
          .exec()
        if (result && tenantIds) await this.applyAdminTenants(actor, result._id, tenantIds, session)
        return result
      })
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictException('This username is already in use.')
      }
      throw error
    }

    if (!updated) throw new NotFoundException('User not found.')
    if (roleChanged) await this.sessions.deleteMany({ userId: updated._id }).exec()
    return updated
  }

  async deleteUser(
    actor: UserManagementActor,
    scope: TenantUserScope,
    input: DeleteUserInput,
  ): Promise<boolean> {
    void actor
    void scope
    void input
    throw new ForbiddenException('Permanent user deletion is no longer available. Deactivate the user instead.')
  }

  async deactivateUser(
    actor: UserManagementActor,
    scope: TenantUserScope,
    input: DeactivateUserInput,
  ): Promise<UserManagementRecord> {
    if (actor.userId.equals(input.userId)) {
      throw new InvalidInputException('You cannot deactivate your own access.')
    }

    assertLocalDate(input.effectiveDate)
    const recordedAt = new Date()
    const effectiveAt = startOfLocalDate(input.effectiveDate, scope.timezone)
    const { user, access } = await this.findUserInScope(scope, input.userId, false)
    this.assertCanManageUser(actor, user)
    if (user.status !== UserStatus.ACTIVE) {
      throw new ConflictException('This user is already inactive.')
    }
    if (access.deactivation) {
      throw new ConflictException('This user already has a deactivation for this tenant.')
    }

    const updated = await this.withTransaction(async (session) => {
      const record = await this.tenantAccess.deactivate(
        user._id,
        scope.tenantId,
        {
          reason: input.reason,
          ...(input.details ? { details: input.details } : {}),
          effectiveDate: input.effectiveDate,
          timezone: scope.timezone,
          effectiveAt,
          recordedAt,
          recordedById: actor.userId,
          recordedByName: actor.displayName,
        },
        session,
      )
      if (!record) throw new ConflictException('This user was changed. Reload and try again.')

      if (effectiveAt.getTime() <= recordedAt.getTime()) {
        await this.attendance.closeForDeactivation(scope.tenantId, user._id, recordedAt, session)
      }
      return record
    })

    return this.toManagementRecord(user.toObject<UserRecord>(), scope.tenantId, recordedAt, updated)
  }

  async resetUserPassword(
    actor: UserManagementActor,
    scope: TenantUserScope,
    input: ResetUserPasswordInput,
  ): Promise<UserDocument> {
    if (actor.userId.equals(input.userId)) {
      throw new InvalidInputException('Change your own password from Account settings.')
    }

    const { user } = await this.findUserInScope(scope, input.userId)
    this.assertCanManageUser(actor, user)
    const passwordHash = await hash(input.newPassword)

    return this.withTransaction(async (session) => {
      const { user: currentUser } = await this.findUserInScope(scope, input.userId, true, session)
      this.assertCanManageUser(actor, currentUser)

      const updated = await this.users
        .findOneAndUpdate(
          {
            _id: currentUser._id,
            accountHolderId: scope.accountHolderId,
            role: currentUser.role,
            status: UserStatus.ACTIVE,
          },
          { $set: { passwordHash }, $inc: { credentialVersion: 1 } },
          { new: true, runValidators: true, session },
        )
        .exec()
      if (!updated) throw new NotFoundException('User not found.')

      await this.sessions.deleteMany({ userId: currentUser._id }, { session }).exec()
      return updated
    })
  }

  async updatePassword(userId: Types.ObjectId, passwordHash: string): Promise<void> {
    await this.users.updateOne(
      { _id: userId, status: UserStatus.ACTIVE },
      {
        $set: { passwordHash },
        $inc: { credentialVersion: 1 },
      },
    )
  }

  async listAdminTenantAccess(
    actor: UserManagementActor,
    input: AdminTenantAccessInput,
  ): Promise<AdminTenantAccessRecord[]> {
    this.assertSuperadmin(actor)
    const admin = await this.findOwnedAdmin(actor, input.userId)
    return this.toAdminTenantAccess(admin._id)
  }

  async assignAdminToTenant(
    actor: UserManagementActor,
    input: AdminTenantAccessInput & { tenantId: Types.ObjectId },
  ): Promise<AdminTenantAccessRecord[]> {
    this.assertSuperadmin(actor)
    const admin = await this.findOwnedAdmin(actor, input.userId)
    await this.findOwnedTenant(actor, input.tenantId)

    await this.withTransaction((session) =>
      this.grantAdminTenant(actor, admin._id, input.tenantId, session),
    )
    return this.toAdminTenantAccess(admin._id)
  }

  async revokeAdminFromTenant(
    actor: UserManagementActor,
    input: AdminTenantAccessInput & { tenantId: Types.ObjectId },
  ): Promise<AdminTenantAccessRecord[]> {
    this.assertSuperadmin(actor)
    const admin = await this.findOwnedAdmin(actor, input.userId)
    const tenant = await this.findOwnedTenant(actor, input.tenantId)

    await this.withTransaction(async (session) => {
      const activeTenantIds = await this.tenantAccess.activeTenantIdsForUser(
        admin._id,
        new Date(),
        session,
      )
      if (!activeTenantIds.some((tenantId) => tenantId.equals(input.tenantId))) {
        throw new NotFoundException('This administrator is not assigned to this tenant.')
      }
      if (activeTenantIds.length <= 1) {
        throw new InvalidInputException(
          'An administrator must keep at least one tenant. Deactivate the user instead.',
        )
      }
      await this.revokeAdminTenant(actor, admin._id, tenant, session)
    })
    return this.toAdminTenantAccess(admin._id)
  }

  async setAdminTenants(
    actor: UserManagementActor,
    input: AdminTenantAccessInput & { tenantIds: Types.ObjectId[] },
  ): Promise<AdminTenantAccessRecord[]> {
    this.assertSuperadmin(actor)
    const tenantIds = await this.validateAdminTenants(actor, input.tenantIds)
    const admin = await this.findOwnedAdmin(actor, input.userId)
    await this.withTransaction((session) =>
      this.applyAdminTenants(actor, admin._id, tenantIds, session),
    )
    return this.toAdminTenantAccess(admin._id)
  }

  private async validateAdminTenants(
    actor: UserManagementActor,
    requested: Types.ObjectId[],
  ): Promise<Types.ObjectId[]> {
    const tenantIds = dedupeIds(requested)
    if (tenantIds.length === 0) {
      throw new InvalidInputException('An administrator must keep at least one tenant.')
    }
    const count = await this.tenants
      .countDocuments({ _id: { $in: tenantIds }, accountHolderId: actor.userId })
      .exec()
    if (count !== tenantIds.length) throw new NotFoundException('Tenant not found.')
    return tenantIds
  }

  private async applyAdminTenants(
    actor: UserManagementActor,
    adminId: Types.ObjectId,
    tenantIds: Types.ObjectId[],
    session: ClientSession,
  ): Promise<void> {
    const activeTenantIds = await this.tenantAccess.activeTenantIdsForUser(adminId, new Date(), session)
    const requested = new Set(tenantIds.map((id) => id.toHexString()))
    const active = new Set(activeTenantIds.map((id) => id.toHexString()))

    for (const tenantId of tenantIds) {
      if (!active.has(tenantId.toHexString())) {
        await this.grantAdminTenant(actor, adminId, tenantId, session)
      }
    }

    const removed = activeTenantIds.filter((id) => !requested.has(id.toHexString()))
    if (removed.length === 0) return
    const removedTenants = await this.tenants
      .find({ _id: { $in: removed } })
      .lean<TenantRecord[]>()
      .session(session)
      .exec()
    for (const tenant of removedTenants) {
      await this.revokeAdminTenant(actor, adminId, tenant, session)
    }
  }

  private async grantAdminTenant(
    actor: UserManagementActor,
    adminId: Types.ObjectId,
    tenantId: Types.ObjectId,
    session: ClientSession,
  ): Promise<void> {
    const current = await this.tenantAccess.findCurrent(adminId, tenantId, session)
    if (isTenantAccessActive(current)) return
    await this.tenantAccess.grant(
      { userId: adminId, tenantId, accountHolderId: actor.userId, grantedById: actor.userId },
      session,
    )
    await this.users.updateOne(
      { _id: adminId, currentTenantId: { $exists: false } },
      { $set: { currentTenantId: tenantId } },
      { session },
    )
    await this.users.updateOne(
      { _id: adminId },
      { $inc: { tenantSelectionVersion: 1 } },
      { session },
    )
  }

  private async revokeAdminTenant(
    actor: UserManagementActor,
    adminId: Types.ObjectId,
    tenant: TenantRecord,
    session: ClientSession,
  ): Promise<void> {
    const now = new Date()
    const record = await this.tenantAccess.deactivateNow(
      adminId,
      tenant._id,
      {
        reason: UserDeactivationReason.OTHER,
        details: 'Tenant access revoked.',
        effectiveDate: localDateFor(tenant.timezone, now),
        timezone: tenant.timezone,
        effectiveAt: now,
        recordedAt: now,
        recordedById: actor.userId,
        recordedByName: actor.displayName,
      },
      session,
    )
    if (!record) throw new ConflictException('This user was changed. Reload and try again.')

    await this.attendance.closeForDeactivation(tenant._id, adminId, now, session)
    await this.moveCurrentTenantAway(adminId, tenant._id, session)
  }

  toAuthenticatedUser(user: UserDocument, activeTenantIds: Types.ObjectId[]): AuthenticatedUser {
    const currentTenantId = user.role === UserRole.SUPERADMIN
      ? user.currentTenantId
      : user.currentTenantId && activeTenantIds.some((tenantId) =>
        tenantId.equals(user.currentTenantId)
      )
        ? user.currentTenantId
        : activeTenantIds[0]
    return {
      id: user._id,
      firstName: user.firstName,
      lastName: user.lastName,
      fullName: this.getFullName(user),
      username: user.username,
      status: user.status,
      role: user.role,
      accountHolderId: user.accountHolderId,
      tenantIds: user.role === UserRole.SUPERADMIN ? [] : activeTenantIds,
      currentTenantId,
      tenantSelectionVersion: user.tenantSelectionVersion,
    }
  }

  /** Display names for audit labels. Unlike `resolveAssignees`, this is not scoped to active tenant members. */
  async findNamesByIds(ids: Types.ObjectId[], session?: ClientSession): Promise<Map<string, string>> {
    const unique = [...new Map(ids.map((id) => [id.toHexString(), id])).values()]
    if (unique.length === 0) return new Map()
    const query = this.users
      .find({ _id: { $in: unique } })
      .select({ firstName: 1, lastName: 1, username: 1 })
    if (session) query.session(session)
    const found = await query.lean<Array<Pick<User, 'firstName' | 'lastName' | 'username'> & { _id: Types.ObjectId }>>().exec()
    return new Map(found.map((user) => [user._id.toHexString(), this.getFullName(user)]))
  }

  getFullName(user: Pick<User, 'firstName' | 'lastName' | 'username'>): string {
    return [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username
  }

  private async findUserInScope(
    scope: TenantUserScope,
    userId: Types.ObjectId,
    requireActive = true,
    session?: ClientSession,
  ): Promise<{ user: UserDocument; access: TenantAccessRecord }> {
    const access = await this.tenantAccess.findCurrent(userId, scope.tenantId, session)
    if (!access || (requireActive && !isTenantAccessActive(access))) {
      throw new NotFoundException('User not found.')
    }
    const user = await this.users
      .findOne({
        _id: userId,
        accountHolderId: scope.accountHolderId,
        role: { $in: [UserRole.ADMIN, UserRole.MEMBER] },
        ...(requireActive ? { status: UserStatus.ACTIVE } : {}),
      })
      .session(session ?? null)
      .exec()
    if (!user) throw new NotFoundException('User not found.')
    return { user, access }
  }

  private async findOwnedAdmin(actor: UserManagementActor, userId: Types.ObjectId) {
    const admin = await this.users
      .findOne({
        _id: userId,
        accountHolderId: actor.userId,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      })
      .exec()
    if (!admin) throw new NotFoundException('Administrator not found.')
    return admin
  }

  private async findOwnedTenant(
    actor: UserManagementActor,
    tenantId: Types.ObjectId,
  ): Promise<TenantRecord> {
    const tenant = await this.tenants
      .findOne({ _id: tenantId, accountHolderId: actor.userId, status: TenantStatus.ACTIVE })
      .lean<TenantRecord>()
      .exec()
    if (!tenant) throw new NotFoundException('Tenant not found.')
    return tenant
  }

  private async toAdminTenantAccess(userId: Types.ObjectId): Promise<AdminTenantAccessRecord[]> {
    const records = (await this.tenantAccess.listCurrentForUser(userId)).filter((record) =>
      isTenantAccessActive(record),
    )
    const tenants = await this.tenants
      .find({ _id: { $in: records.map((record) => record.tenantId) } })
      .select('name')
      .lean<TenantRecord[]>()
      .exec()
    const names = new Map(tenants.map((tenant) => [tenant._id.toHexString(), tenant.name]))
    return records
      .filter((record) => names.has(record.tenantId.toHexString()))
      .map((record) => ({
        tenantId: record.tenantId,
        tenantName: names.get(record.tenantId.toHexString())!,
        grantedAt: record.grantedAt.toISOString(),
      }))
  }

  private async moveCurrentTenantAway(
    userId: Types.ObjectId,
    tenantId: Types.ObjectId,
    session: ClientSession,
  ): Promise<void> {
    const user = await this.users.findById(userId).select('currentTenantId').session(session).exec()
    if (!user?.currentTenantId?.equals(tenantId)) return
    const remaining = await this.tenantAccess.activeTenantIdsForUser(userId, new Date(), session)
    const next = remaining.find((id) => !id.equals(tenantId))
    await this.users.updateOne(
      { _id: userId },
      next
        ? { $set: { currentTenantId: next }, $inc: { tenantSelectionVersion: 1 } }
        : { $unset: { currentTenantId: 1 }, $inc: { tenantSelectionVersion: 1 } },
      { session },
    )
  }

  private visibleRoles(actor: UserManagementActor): FilterQuery<User>['role'] {
    return actor.role === UserRole.SUPERADMIN
      ? { $in: [UserRole.ADMIN, UserRole.MEMBER] }
      : UserRole.MEMBER
  }

  private assertSuperadmin(actor: UserManagementActor): void {
    if (actor.role !== UserRole.SUPERADMIN) {
      throw new ForbiddenException('Only super administrators can manage administrator tenants.')
    }
  }

  private assertCanManageUser(actor: UserManagementActor, user: UserDocument): void {
    if (actor.role === UserRole.ADMIN && user.role !== UserRole.MEMBER) {
      throw new ForbiddenException('Administrators can only manage members.')
    }
  }

  private assertCanAssignRole(actorRole: UserRole, targetRole: UserRole): void {
    if (actorRole === UserRole.ADMIN && targetRole !== UserRole.MEMBER) {
      throw new ForbiddenException('Administrators can only manage members.')
    }
  }

  private toManagementRecord(
    user: UserRecord,
    tenantId: Types.ObjectId,
    asOf: Date,
    access: TenantAccessRecord | undefined,
  ): UserManagementRecord {
    const event = access?.deactivation
    return {
      ...user,
      tenantMembership: {
        tenantId,
        availability:
          user.status === UserStatus.ACTIVE && isTenantAccessActive(access, asOf)
            ? TenantUserAvailability.ACTIVE
            : TenantUserAvailability.INACTIVE,
        deactivation: event
          ? {
              reason: event.reason,
              details: event.details,
              effectiveDate: event.effectiveDate,
              timezone: event.timezone,
              effectiveAt: event.effectiveAt.toISOString(),
              recordedAt: event.recordedAt.toISOString(),
              recordedById: event.recordedById,
              recordedByName: event.recordedByName,
            }
          : null,
      },
    }
  }

  private async withTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.connection.startSession()
    try {
      let result: T | undefined
      await session.withTransaction(async () => {
        result = await work(session)
      })
      return result as T
    } finally {
      await session.endSession()
    }
  }
}

function dedupeIds(ids: Types.ObjectId[]): Types.ObjectId[] {
  const seen = new Set<string>()
  return ids.filter((id) => {
    const key = id.toHexString()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function isDuplicateKeyError(error: unknown): error is { code: 11000 } {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
}
