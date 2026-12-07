import { INestApplication } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { getConnectionToken } from '@nestjs/mongoose'
import { hash } from 'argon2'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { Connection, Types } from 'mongoose'
import request from 'supertest'
import { configureApplication } from '../../../src/configure-application'
import { migrateLegacyTenantAccess } from '../../../src/modules/tenant-access/migrate-legacy-tenant-access'
import {
  isTenantAccessActive,
  TenantAccessService,
} from '../../../src/modules/tenant-access/tenant-access.service'
import { TenantService } from '../../../src/modules/tenants/tenant.service'
import { UserRole } from '../../../src/modules/users/schemas/user.schema'
import { UserDeactivationReason } from '../../../src/modules/users/schemas/user-tenant-deactivation.schema'
import { UsersService } from '../../../src/modules/users/users.service'

const activeTenantQuery = `query { activeTenant { id name } }`
const assignMutation = `
  mutation ($input: AdminTenantAssignmentInput!) {
    assignAdminToTenant(input: $input) { tenantId tenantName }
  }
`
const revokeMutation = `
  mutation ($input: AdminTenantAssignmentInput!) {
    revokeAdminFromTenant(input: $input) { tenantId tenantName }
  }
`

describe('tenant access', () => {
  let replicaSet: MongoMemoryReplSet
  let app: INestApplication
  let connection: Connection
  let access: TenantAccessService
  let ownerId: Types.ObjectId
  let tenantA: Types.ObjectId
  let tenantB: Types.ObjectId
  let foreignTenant: Types.ObjectId
  let adminId: Types.ObjectId
  let memberId: Types.ObjectId

  beforeAll(async () => {
    replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
    process.env.NODE_ENV = 'test'
    process.env.MONGODB_URI = replicaSet.getUri('petromate-tenant-access-test')
    process.env.CLIENT_ORIGIN = 'http://localhost:5173'
    process.env.AUTH_ACCESS_TOKEN_SECRET = 'test-access-secret-at-least-32-characters'
    process.env.AUTH_REFRESH_TOKEN_SECRET = 'test-refresh-secret-at-least-32-characters'
    process.env.SUPERADMIN_SCRIPT_SECRET = 'test-superadmin-secret-at-least-32-characters'
    process.env.LOG_LEVEL = 'silent'

    const { AppModule } = await import('../../../src/app.module')
    app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] })
    configureApplication(app)
    await app.init()
    connection = app.get<Connection>(getConnectionToken())
    access = app.get(TenantAccessService)

    const users = app.get(UsersService)
    const tenants = app.get(TenantService)
    const owner = await users.create({
      username: 'access-owner',
      passwordHash: await hash('OwnerPassword123'),
      role: UserRole.SUPERADMIN,
    })
    ownerId = owner._id
    tenantA = (await tenants.create(owner._id, { name: 'Alpha Station' }))._id
    tenantB = (await tenants.create(owner._id, { name: 'Bravo Station' }))._id

    const otherOwner = await users.create({
      username: 'access-other-owner',
      passwordHash: await hash('OtherOwnerPassword123'),
      role: UserRole.SUPERADMIN,
    })
    foreignTenant = (await tenants.create(otherOwner._id, { name: 'Foreign Station' }))._id

    adminId = (
      await users.create({
        username: 'access-admin',
        passwordHash: await hash('AdminPassword123'),
        role: UserRole.ADMIN,
        accountHolderId: owner._id,
        tenantIds: [tenantA],
      })
    )._id
    await users.create({
      username: 'access-admin-peer',
      passwordHash: await hash('PeerPassword123'),
      role: UserRole.ADMIN,
      accountHolderId: owner._id,
      tenantIds: [tenantA],
    })
    memberId = (
      await users.create({
        username: 'access-member',
        passwordHash: await hash('MemberPassword123'),
        role: UserRole.MEMBER,
        accountHolderId: owner._id,
        tenantIds: [tenantA],
      })
    )._id
  }, 60_000)

  afterAll(async () => {
    await app?.close()
    await replicaSet?.stop()
  })

  describe('TenantAccessService', () => {
    it('treats grants as idempotent and keeps history when re-granting after deactivation', async () => {
      const userId = new Types.ObjectId()
      const tenantId = new Types.ObjectId()
      const first = await access.grant({ userId, tenantId, accountHolderId: ownerId })
      const again = await access.grant({ userId, tenantId, accountHolderId: ownerId })
      expect(again._id).toEqual(first._id)

      const now = new Date()
      await access.deactivate(userId, tenantId, deactivation(new Date(now.getTime() - 1000)))
      expect(isTenantAccessActive(await access.findCurrent(userId, tenantId))).toBe(false)
      expect(await access.deactivate(userId, tenantId, deactivation(now))).toBeNull()

      const regranted = await access.grant({ userId, tenantId, accountHolderId: ownerId })
      expect(regranted._id).not.toEqual(first._id)
      expect(isTenantAccessActive(regranted)).toBe(true)
      const history = await connection.collection('tenantAccess').find({ userId }).toArray()
      expect(history).toHaveLength(2)
      expect(history.filter((record) => record.isCurrent)).toHaveLength(1)
    })

    it('keeps access active until a scheduled deactivation is due', async () => {
      const userId = new Types.ObjectId()
      const tenantId = new Types.ObjectId()
      await access.grant({ userId, tenantId, accountHolderId: ownerId })
      const effectiveAt = new Date(Date.now() + 60_000)
      await access.deactivate(userId, tenantId, deactivation(effectiveAt))
      const record = await access.findCurrent(userId, tenantId)
      expect(isTenantAccessActive(record)).toBe(true)
      expect(isTenantAccessActive(record, new Date(effectiveAt.getTime() + 1))).toBe(false)
    })
  })

  describe('admin tenant assignment', () => {
    it('lets the superadmin assign an admin to another tenant, keeping the admin role', async () => {
      const ownerToken = await login('access-owner', 'OwnerPassword123')
      const assigned = await graphql(ownerToken, tenantA, assignMutation, {
        input: { userId: adminId.toHexString(), tenantId: tenantB.toHexString() },
      })
      expect(assigned.body.errors).toBeUndefined()
      expect(assigned.body.data.assignAdminToTenant.map((item: { tenantName: string }) => item.tenantName).sort())
        .toEqual(['Alpha Station', 'Bravo Station'])

      const session = await loginResponse('access-admin', 'AdminPassword123')
      expect(session.user.role).toBe('admin')
      expect(session.tenantAccess.map((item: { tenantId: string }) => item.tenantId).sort()).toEqual(
        [tenantA.toHexString(), tenantB.toHexString()].sort(),
      )
      const inB = await graphql(session.accessToken, tenantB, activeTenantQuery, {})
      expect(inB.body.data.activeTenant.name).toBe('Bravo Station')
    })

    it('rejects assigning members, foreign tenants, and non-superadmin callers', async () => {
      const ownerToken = await login('access-owner', 'OwnerPassword123')
      const member = await graphql(ownerToken, tenantA, assignMutation, {
        input: { userId: memberId.toHexString(), tenantId: tenantB.toHexString() },
      })
      expect(member.body.errors[0].extensions.originalError).toMatchObject({ code: 'NOT_FOUND' })

      const foreign = await graphql(ownerToken, tenantA, assignMutation, {
        input: { userId: adminId.toHexString(), tenantId: foreignTenant.toHexString() },
      })
      expect(foreign.body.errors[0].extensions.originalError).toMatchObject({ code: 'NOT_FOUND' })

      const adminToken = await login('access-admin', 'AdminPassword123')
      const asAdmin = await graphql(adminToken, tenantA, assignMutation, {
        input: { userId: adminId.toHexString(), tenantId: tenantB.toHexString() },
      })
      expect(asAdmin.body.errors[0].extensions.originalError).toMatchObject({ code: 'FORBIDDEN' })
    })

    it('revokes access immediately, moves the current tenant, and protects the last tenant', async () => {
      await connection
        .collection('users')
        .updateOne({ _id: adminId }, { $set: { currentTenantId: tenantB } })
      const ownerToken = await login('access-owner', 'OwnerPassword123')
      const adminToken = await login('access-admin', 'AdminPassword123')

      const revoked = await graphql(ownerToken, tenantA, revokeMutation, {
        input: { userId: adminId.toHexString(), tenantId: tenantB.toHexString() },
      })
      expect(revoked.body.errors).toBeUndefined()
      expect(revoked.body.data.revokeAdminFromTenant).toEqual([
        { tenantId: tenantA.toHexString(), tenantName: 'Alpha Station' },
      ])

      const denied = await graphql(adminToken, tenantB, activeTenantQuery, {})
      expect(denied.body.errors[0].extensions.originalError).toMatchObject({ code: 'FORBIDDEN' })
      const user = await connection.collection('users').findOne({ _id: adminId })
      expect(user?.currentTenantId).toEqual(tenantA)

      const last = await graphql(ownerToken, tenantA, revokeMutation, {
        input: { userId: adminId.toHexString(), tenantId: tenantA.toHexString() },
      })
      expect(last.body.errors[0].extensions.originalError).toMatchObject({ code: 'INVALID_INPUT' })

      const reassigned = await graphql(ownerToken, tenantA, assignMutation, {
        input: { userId: adminId.toHexString(), tenantId: tenantB.toHexString() },
      })
      expect(reassigned.body.errors).toBeUndefined()
      const allowed = await graphql(adminToken, tenantB, activeTenantQuery, {})
      expect(allowed.body.data.activeTenant.name).toBe('Bravo Station')
    })
  })

  describe('setAdminTenants', () => {
    const setMutation = `
      mutation ($input: SetAdminTenantsInput!) {
        setAdminTenants(input: $input) { tenantId tenantName }
      }
    `

    it('adds and removes tenants in one call and moves the current tenant', async () => {
      const ownerToken = await login('access-owner', 'OwnerPassword123')
      await connection
        .collection('users')
        .updateOne({ _id: adminId }, { $set: { currentTenantId: tenantA } })

      const swapped = await graphql(ownerToken, tenantA, setMutation, {
        input: { userId: adminId.toHexString(), tenantIds: [tenantB.toHexString()] },
      })
      expect(swapped.body.errors).toBeUndefined()
      expect(swapped.body.data.setAdminTenants).toEqual([
        { tenantId: tenantB.toHexString(), tenantName: 'Bravo Station' },
      ])
      const user = await connection.collection('users').findOne({ _id: adminId })
      expect(user?.currentTenantId).toEqual(tenantB)
      expect(isTenantAccessActive(await access.findCurrent(adminId, tenantA))).toBe(false)

      const both = await graphql(ownerToken, tenantB, setMutation, {
        input: {
          userId: adminId.toHexString(),
          tenantIds: [tenantA.toHexString(), tenantB.toHexString(), tenantA.toHexString()],
        },
      })
      expect(both.body.errors).toBeUndefined()
      expect(both.body.data.setAdminTenants).toHaveLength(2)
    })

    it('rejects empty lists, foreign tenants, and non-superadmins without changing access', async () => {
      const ownerToken = await login('access-owner', 'OwnerPassword123')
      const empty = await graphql(ownerToken, tenantA, setMutation, {
        input: { userId: adminId.toHexString(), tenantIds: [] },
      })
      expect(empty.body.errors).toBeDefined()

      const foreign = await graphql(ownerToken, tenantA, setMutation, {
        input: {
          userId: adminId.toHexString(),
          tenantIds: [tenantA.toHexString(), foreignTenant.toHexString()],
        },
      })
      expect(foreign.body.errors[0].extensions.originalError).toMatchObject({ code: 'NOT_FOUND' })
      expect((await access.activeTenantIdsForUser(adminId)).map(String).sort()).toEqual(
        [tenantA, tenantB].map(String).sort(),
      )

      const adminToken = await login('access-admin', 'AdminPassword123')
      const asAdmin = await graphql(adminToken, tenantA, setMutation, {
        input: { userId: adminId.toHexString(), tenantIds: [tenantA.toHexString()] },
      })
      expect(asAdmin.body.errors[0].extensions.originalError).toMatchObject({ code: 'FORBIDDEN' })
    })

    it('revokes access that only had a future-dated deactivation', async () => {
      const ownerToken = await login('access-owner', 'OwnerPassword123')
      await access.deactivate(adminId, tenantB, deactivation(new Date(Date.now() + 86_400_000)))
      const result = await graphql(ownerToken, tenantA, setMutation, {
        input: { userId: adminId.toHexString(), tenantIds: [tenantA.toHexString()] },
      })
      expect(result.body.errors).toBeUndefined()
      expect(isTenantAccessActive(await access.findCurrent(adminId, tenantB))).toBe(false)

      const restored = await graphql(ownerToken, tenantA, setMutation, {
        input: { userId: adminId.toHexString(), tenantIds: [tenantA.toHexString(), tenantB.toHexString()] },
      })
      expect(restored.body.errors).toBeUndefined()
    })
  })

  describe('updateUser with tenantIds', () => {
    const updateMutation = `
      mutation ($input: UpdateUserInput!) {
        updateUser(input: $input) { id username role }
      }
    `

    it('saves profile and tenant changes together', async () => {
      const ownerToken = await login('access-owner', 'OwnerPassword123')
      const result = await graphql(ownerToken, tenantA, updateMutation, {
        input: {
          userId: adminId.toHexString(),
          username: 'access-admin',
          firstName: 'Ada',
          role: 'admin',
          tenantIds: [tenantA.toHexString()],
        },
      })
      expect(result.body.errors).toBeUndefined()
      expect((await access.activeTenantIdsForUser(adminId)).map(String)).toEqual([String(tenantA)])
      expect((await connection.collection('users').findOne({ _id: adminId }))?.firstName).toBe('Ada')
    })

    it('rolls back the profile when a tenant is invalid', async () => {
      const ownerToken = await login('access-owner', 'OwnerPassword123')
      const result = await graphql(ownerToken, tenantA, updateMutation, {
        input: {
          userId: adminId.toHexString(),
          username: 'access-admin',
          firstName: 'Changed',
          role: 'admin',
          tenantIds: [tenantA.toHexString(), foreignTenant.toHexString()],
        },
      })
      expect(result.body.errors[0].extensions.originalError).toMatchObject({ code: 'NOT_FOUND' })
      expect((await connection.collection('users').findOne({ _id: adminId }))?.firstName).toBe('Ada')
    })

    it('promotes a member and assigns tenants in one save', async () => {
      const users = app.get(UsersService)
      const promoted = await users.create({
        username: 'access-promoted',
        passwordHash: await hash('PromotedPassword123'),
        role: UserRole.MEMBER,
        accountHolderId: ownerId,
        tenantIds: [tenantA],
      })
      const ownerToken = await login('access-owner', 'OwnerPassword123')
      const result = await graphql(ownerToken, tenantA, updateMutation, {
        input: {
          userId: promoted._id.toHexString(),
          username: 'access-promoted',
          role: 'admin',
          tenantIds: [tenantA.toHexString(), tenantB.toHexString()],
        },
      })
      expect(result.body.errors).toBeUndefined()
      expect(result.body.data.updateUser.role).toBe('admin')
      expect((await access.activeTenantIdsForUser(promoted._id)).map(String).sort()).toEqual(
        [tenantA, tenantB].map(String).sort(),
      )
    })

    it('rejects tenantIds for members and from non-superadmins', async () => {
      const ownerToken = await login('access-owner', 'OwnerPassword123')
      const asMember = await graphql(ownerToken, tenantA, updateMutation, {
        input: {
          userId: memberId.toHexString(),
          username: 'access-member',
          role: 'member',
          tenantIds: [tenantA.toHexString()],
        },
      })
      expect(asMember.body.errors[0].extensions.originalError).toMatchObject({ code: 'INVALID_INPUT' })

      const adminToken = await login('access-admin', 'AdminPassword123')
      const fromAdmin = await graphql(adminToken, tenantA, updateMutation, {
        input: {
          userId: memberId.toHexString(),
          username: 'access-member',
          role: 'member',
          tenantIds: [tenantA.toHexString()],
        },
      })
      expect(fromAdmin.body.errors[0].extensions.originalError).toMatchObject({ code: 'FORBIDDEN' })
    })
  })

  describe('createUser with tenantIds', () => {
    const createMutation = `
      mutation ($input: CreateUserInput!) {
        createUser(input: $input) { id role }
      }
    `

    it('creates an admin assigned to several tenants', async () => {
      const ownerToken = await login('access-owner', 'OwnerPassword123')
      const result = await graphql(ownerToken, tenantA, createMutation, {
        input: {
          username: 'access-multi-admin',
          password: 'MultiPassword123',
          role: 'admin',
          tenantIds: [tenantA.toHexString(), tenantB.toHexString()],
        },
      })
      expect(result.body.errors).toBeUndefined()
      const id = new Types.ObjectId(result.body.data.createUser.id as string)
      expect((await access.activeTenantIdsForUser(id)).map(String).sort()).toEqual(
        [tenantA, tenantB].map(String).sort(),
      )
    })

    it('rejects tenantIds for members, foreign tenants, and admin callers without creating users', async () => {
      const ownerToken = await login('access-owner', 'OwnerPassword123')
      const member = await graphql(ownerToken, tenantA, createMutation, {
        input: { username: 'access-bad-member', password: 'BadPassword123', role: 'member', tenantIds: [tenantA.toHexString()] },
      })
      expect(member.body.errors[0].extensions.originalError).toMatchObject({ code: 'INVALID_INPUT' })

      const foreign = await graphql(ownerToken, tenantA, createMutation, {
        input: { username: 'access-bad-foreign', password: 'BadPassword123', role: 'admin', tenantIds: [foreignTenant.toHexString()] },
      })
      expect(foreign.body.errors[0].extensions.originalError).toMatchObject({ code: 'NOT_FOUND' })

      const adminToken = await login('access-admin', 'AdminPassword123')
      const fromAdmin = await graphql(adminToken, tenantA, createMutation, {
        input: { username: 'access-bad-caller', password: 'BadPassword123', role: 'member', tenantIds: [tenantA.toHexString()] },
      })
      expect(fromAdmin.body.errors[0].extensions.originalError).toMatchObject({ code: 'FORBIDDEN' })

      const created = await connection
        .collection('users')
        .countDocuments({ username: { $in: ['access-bad-member', 'access-bad-foreign', 'access-bad-caller'] } })
      expect(created).toBe(0)
    })
  })

  describe('admin visibility', () => {
    it('hides admins from tenant admins but not from the superadmin', async () => {
      const query = `query { users(input: { limit: 100 }) { items { username role } totalCount } }`
      const adminToken = await login('access-admin', 'AdminPassword123')
      const asAdmin = await graphql(adminToken, tenantA, query, {})
      expect(asAdmin.body.errors).toBeUndefined()
      const adminRoles = asAdmin.body.data.users.items.map((item: { role: string }) => item.role)
      expect(adminRoles).toEqual(['member'])
      expect(asAdmin.body.data.users.totalCount).toBe(1)

      const ownerToken = await login('access-owner', 'OwnerPassword123')
      const asOwner = await graphql(ownerToken, tenantA, query, {})
      const ownerUsernames = asOwner.body.data.users.items.map((item: { username: string }) => item.username)
      expect(ownerUsernames).toEqual(
        expect.arrayContaining(['access-admin', 'access-admin-peer', 'access-member']),
      )
    })

    it('blocks admins from resetting another admin password', async () => {
      const peer = await connection.collection('users').findOne({ username: 'access-admin-peer' })
      const adminToken = await login('access-admin', 'AdminPassword123')
      const result = await graphql(
        adminToken,
        tenantA,
        `mutation ($input: ResetUserPasswordInput!) { resetUserPassword(input: $input) { id } }`,
        { input: { userId: peer!._id.toHexString(), newPassword: 'Changed123456' } },
      )
      expect(result.body.errors[0].extensions.originalError).toMatchObject({ code: 'FORBIDDEN' })
    })
  })

  describe('legacy migration', () => {
    it('copies tenantIds and deactivations, is idempotent, and reports anomalies', async () => {
      const users = connection.collection('users')
      const legacyAdminId = new Types.ObjectId()
      const legacyMemberId = new Types.ObjectId()
      const missingTenant = new Types.ObjectId()
      const effectiveAt = new Date(Date.now() + 86_400_000)
      await users.insertMany([
        {
          _id: legacyAdminId,
          username: 'legacy-admin',
          passwordHash: 'x',
          role: 'admin',
          status: 'active',
          accountHolderId: ownerId,
          tenantIds: [tenantA, tenantB, missingTenant],
          tenantDeactivations: [
            {
              tenantId: tenantB,
              reason: 'other',
              effectiveDate: '2099-01-01',
              timezone: 'Asia/Manila',
              effectiveAt,
              recordedAt: new Date(),
              recordedById: ownerId,
              recordedByName: 'Owner',
            },
          ],
          tenantSelectionVersion: 0,
          credentialVersion: 1,
        },
        {
          _id: legacyMemberId,
          username: 'legacy-member',
          passwordHash: 'x',
          role: 'member',
          status: 'active',
          accountHolderId: ownerId,
          tenantIds: [tenantA],
          tenantDeactivations: [],
          tenantSelectionVersion: 0,
          credentialVersion: 1,
        },
      ])

      const dryRun = await migrateLegacyTenantAccess(connection, { dryRun: true })
      expect(dryRun.created).toBe(3)
      expect(await connection.collection('tenantAccess').countDocuments({ userId: legacyAdminId })).toBe(0)

      const report = await migrateLegacyTenantAccess(connection, { dryRun: false })
      expect(report.created).toBe(3)
      expect(report.deactivationsCopied).toBe(1)
      expect(report.skipped).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tenantId: missingTenant.toHexString(), reason: 'tenant does not exist' }),
        ]),
      )
      expect(report.verification?.ok).toBe(true)

      const scheduled = await access.findCurrent(legacyAdminId, tenantB)
      expect(scheduled?.deactivation?.effectiveAt).toEqual(effectiveAt)
      expect(isTenantAccessActive(scheduled)).toBe(true)

      const rerun = await migrateLegacyTenantAccess(connection, { dryRun: false })
      expect(rerun.created).toBe(0)
      expect(rerun.alreadyMigrated).toBe(3)

      const legacy = await users.findOne({ _id: legacyAdminId })
      expect(legacy?.tenantIds).toHaveLength(3)
    })
  })

  function deactivation(effectiveAt: Date) {
    return {
      reason: UserDeactivationReason.OTHER,
      effectiveDate: '2026-01-01',
      timezone: 'Asia/Manila',
      effectiveAt,
      recordedAt: new Date(),
      recordedById: ownerId,
      recordedByName: 'Owner',
    }
  }

  async function loginResponse(username: string, password: string) {
    const response = await request(app.getHttpServer())
      .post('/api/auth/session')
      .set('origin', 'http://localhost:5173')
      .send({ username, password })
      .expect(200)
    return response.body
  }

  async function login(username: string, password: string): Promise<string> {
    return (await loginResponse(username, password)).accessToken as string
  }

  function graphql(accessToken: string, tenantId: Types.ObjectId, query: string, variables: object) {
    return request(app.getHttpServer())
      .post('/graphql')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('x-tenant-id', tenantId.toHexString())
      .send({ query, variables })
      .expect(200)
  }
})
