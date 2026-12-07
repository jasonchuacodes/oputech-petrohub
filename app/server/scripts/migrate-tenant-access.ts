import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { getConnectionToken, getModelToken } from '@nestjs/mongoose'
import { Connection, Model } from 'mongoose'
import { AppModule } from '../src/app.module'
import { TenantAccess } from '../src/modules/tenant-access/schemas/tenant-access.schema'
import { migrateLegacyTenantAccess } from '../src/modules/tenant-access/migrate-legacy-tenant-access'

/**
 * Usage:
 *   pnpm --filter @petromate/server db:migrate-tenant-access -- --dry-run
 *   pnpm --filter @petromate/server db:migrate-tenant-access
 *
 * Back up the database first (mongodump). Safe to re-run; legacy user fields are kept.
 */
async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run')
  const application = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] })

  try {
    const connection = application.get<Connection>(getConnectionToken())
    if (!dryRun) {
      const model = application.get<Model<TenantAccess>>(getModelToken(TenantAccess.name))
      await model.createCollection()
      await model.createIndexes()
    }

    const report = await migrateLegacyTenantAccess(connection, { dryRun })
    console.log(JSON.stringify(report, null, 2))
    if (report.verification && !report.verification.ok) {
      console.error('Verification failed: some legacy assignments have no current TenantAccess record.')
      process.exitCode = 1
    }
  } finally {
    await application.close()
  }
}

void main()
