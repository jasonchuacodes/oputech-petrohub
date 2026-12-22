import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { ConfigService } from '@nestjs/config'
import { getConnectionToken } from '@nestjs/mongoose'
import { Connection } from 'mongoose'
import { AppModule } from '../src/app.module'
import { Environment } from '../src/config/environment'

const SOURCE = 'fuelDeliveries'
const TARGET = 'tankReadingRecords'

const EVENT_TYPE_TO_KIND: Record<string, string> = {
  delivery: 'delivery',
  reading: 'dipped',
  manual_override: 'manual_override',
}

type Options = {
  apply: boolean
  force: boolean
}

async function run(): Promise<void> {
  const options = parseOptions(process.argv.slice(2))
  const application = await NestFactory.createApplicationContext(AppModule, { logger: false })
  try {
    const config = application.get<ConfigService<Environment, true>>(ConfigService)
    const connection = application.get<Connection>(getConnectionToken())

    const sourceCount = await connection.collection(SOURCE).countDocuments()
    const targetCount = await connection.collection(TARGET).countDocuments()

    console.log(`env: ${config.get('NODE_ENV', { infer: true })}`)
    console.log(`source: ${SOURCE} (${sourceCount} documents)`)
    console.log(`target: ${TARGET} (${targetCount} documents)`)

    if (sourceCount === 0) {
      console.log('migration: nothing to migrate')
      return
    }

    const sample = await connection.collection(SOURCE).findOne({})
    if (sample) {
      const mapped = mapDocument(sample)
      console.log('sample source doc _id:', sample._id)
      console.log('sample mapped kind:', mapped.kind)
      console.log('sample mapped readingDate:', mapped.readingDate)
      console.log('sample mapped tankReadings length:', (mapped.tankReadings as unknown[])?.length)
    }

    if (!options.apply) {
      console.log('dry run: pass --apply to perform the migration')
      return
    }

    if (targetCount > 0 && !options.force) {
      throw new Error(
        `target collection "${TARGET}" already has ${targetCount} documents. Rerun with --force to copy into the existing collection.`,
      )
    }

    const cursor = connection.collection(SOURCE).find({})
    let migrated = 0
    let skipped = 0
    const batchSize = 500
    let batch: Record<string, unknown>[] = []

    while (await cursor.hasNext()) {
      const doc = await cursor.next()
      if (!doc) break
      const mapped = mapDocument(doc)
      batch.push(mapped)
      if (batch.length >= batchSize) {
        const result = await connection.collection(TARGET).insertMany(batch, { ordered: false })
        migrated += result.insertedCount
        skipped += batch.length - result.insertedCount
        batch = []
      }
    }
    if (batch.length > 0) {
      const result = await connection.collection(TARGET).insertMany(batch, { ordered: false })
      migrated += result.insertedCount
      skipped += batch.length - result.insertedCount
    }

    console.log(`migration: inserted ${migrated} documents, skipped ${skipped}`)

    const model = connection.models['TankReadingRecord']
    if (model) {
      await model.syncIndexes()
      console.log(`indexes: synchronized on ${TARGET}`)
    } else {
      console.log(`indexes: TankReadingRecord model not loaded; run syncIndexes() separately`)
    }

    console.log(
      `done: leaving source collection "${SOURCE}" intact. Drop it manually once you have verified the target.`,
    )
  } finally {
    await application.close()
  }
}

function mapDocument(doc: Record<string, unknown>): Record<string, unknown> {
  const { eventType, deliveryDate, readings, ...rest } = doc as {
    eventType?: string
    deliveryDate?: string
    readings?: unknown[]
  } & Record<string, unknown>
  const kind = eventType ? EVENT_TYPE_TO_KIND[eventType] ?? eventType : 'delivery'
  return {
    ...rest,
    kind,
    readingDate: deliveryDate,
    tankReadings: readings ?? [],
  }
}

function parseOptions(args: string[]): Options {
  const options: Options = { apply: false, force: false }
  for (const argument of args) {
    if (argument === '--apply') options.apply = true
    else if (argument === '--force') options.force = true
    else if (argument === '--') continue
    else throw new Error(`Unknown argument: ${argument}`)
  }
  return options
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
