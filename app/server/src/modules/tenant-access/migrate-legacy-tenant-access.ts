import { Connection, Types } from 'mongoose'

/**
 * Phase 1 migration: copies legacy `users.tenantIds` + `users.tenantDeactivations` into the
 * `tenantAccess` collection. Idempotent (skips pairs that already have a current record) and
 * non-destructive (legacy fields are left in place for rollback; a later cleanup removes them).
 */

type LegacyDeactivation = {
  tenantId: Types.ObjectId
  reason: string
  details?: string
  effectiveDate: string
  timezone: string
  effectiveAt: Date
  recordedAt: Date
  recordedById: Types.ObjectId
  recordedByName: string
}

type LegacyUser = {
  _id: Types.ObjectId
  username: string
  role: 'admin' | 'member'
  accountHolderId?: Types.ObjectId
  tenantIds?: Types.ObjectId[]
  tenantDeactivations?: LegacyDeactivation[]
  createdAt?: Date
}

export type TenantAccessMigrationReport = {
  dryRun: boolean
  usersScanned: number
  pairsFound: number
  created: number
  alreadyMigrated: number
  deactivationsCopied: number
  skipped: Array<{ userId: string; username: string; tenantId?: string; reason: string }>
  warnings: Array<{ userId: string; username: string; reason: string }>
  verification: { expectedPairs: number; currentRecords: number; ok: boolean } | null
}

export async function migrateLegacyTenantAccess(
  connection: Connection,
  options: { dryRun: boolean },
): Promise<TenantAccessMigrationReport> {
  const database = connection.db
  if (!database) throw new Error('Database connection is unavailable')
  const users = database.collection<LegacyUser>('users')
  const tenants = database.collection('tenants')
  const access = database.collection('tenantAccess')

  const report: TenantAccessMigrationReport = {
    dryRun: options.dryRun,
    usersScanned: 0,
    pairsFound: 0,
    created: 0,
    alreadyMigrated: 0,
    deactivationsCopied: 0,
    skipped: [],
    warnings: [],
    verification: null,
  }

  const existingTenants = new Map(
    (await tenants.find({}, { projection: { accountHolderId: 1 } }).toArray()).map((tenant) => [
      tenant._id.toHexString(),
      tenant.accountHolderId as Types.ObjectId,
    ]),
  )
  const migratedPairs = new Set<string>()
  const cursor = users.find(
    { role: { $in: ['admin', 'member'] } },
    { projection: { username: 1, role: 1, accountHolderId: 1, tenantIds: 1, tenantDeactivations: 1, createdAt: 1 } },
  )

  for await (const user of cursor) {
    report.usersScanned += 1
    const userId = user._id.toHexString()
    const tenantIds = dedupe(user.tenantIds ?? [])
    const deactivations = user.tenantDeactivations ?? []

    if (!user.accountHolderId) {
      report.skipped.push({ userId, username: user.username, reason: 'missing accountHolderId' })
      continue
    }
    if (user.role === 'member' && tenantIds.length !== 1) {
      report.warnings.push({
        userId,
        username: user.username,
        reason: `member has ${tenantIds.length} tenants`,
      })
    }
    for (const event of deactivations) {
      if (!tenantIds.some((id) => id.equals(event.tenantId))) {
        report.warnings.push({
          userId,
          username: user.username,
          reason: `deactivation for unassigned tenant ${event.tenantId.toHexString()} ignored`,
        })
      }
    }

    for (const tenantId of tenantIds) {
      const tenantKey = tenantId.toHexString()
      const tenantOwner = existingTenants.get(tenantKey)
      if (!tenantOwner) {
        report.skipped.push({ userId, username: user.username, tenantId: tenantKey, reason: 'tenant does not exist' })
        continue
      }
      if (!tenantOwner.equals(user.accountHolderId)) {
        report.skipped.push({ userId, username: user.username, tenantId: tenantKey, reason: 'tenant belongs to another account' })
        continue
      }

      report.pairsFound += 1
      migratedPairs.add(`${userId}:${tenantKey}`)
      const existing = await access.findOne({ userId: user._id, tenantId, isCurrent: true })
      if (existing) {
        report.alreadyMigrated += 1
        continue
      }

      const event = deactivations.find((candidate) => candidate.tenantId.equals(tenantId))
      if (event) report.deactivationsCopied += 1
      if (options.dryRun) {
        report.created += 1
        continue
      }

      const now = new Date()
      await access.insertOne({
        userId: user._id,
        tenantId,
        accountHolderId: user.accountHolderId,
        isCurrent: true,
        grantedAt: user.createdAt ?? now,
        ...(event
          ? {
              deactivation: {
                reason: event.reason,
                ...(event.details ? { details: event.details } : {}),
                effectiveDate: event.effectiveDate,
                timezone: event.timezone,
                effectiveAt: event.effectiveAt,
                recordedAt: event.recordedAt,
                recordedById: event.recordedById,
                recordedByName: event.recordedByName,
              },
            }
          : {}),
        createdAt: now,
        updatedAt: now,
      })
      report.created += 1
    }
  }

  if (!options.dryRun) {
    const currentRecords = await access.countDocuments({ isCurrent: true })
    const currentPairs = new Set(
      (await access.find({ isCurrent: true }, { projection: { userId: 1, tenantId: 1 } }).toArray()).map(
        (record) => `${record.userId.toHexString()}:${record.tenantId.toHexString()}`,
      ),
    )
    const missing = [...migratedPairs].filter((pair) => !currentPairs.has(pair))
    report.verification = {
      expectedPairs: migratedPairs.size,
      currentRecords,
      ok: missing.length === 0,
    }
  }

  return report
}

function dedupe(ids: Types.ObjectId[]): Types.ObjectId[] {
  const seen = new Set<string>()
  return ids.filter((id) => {
    const key = id.toHexString()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
