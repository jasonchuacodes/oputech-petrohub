import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { Model, Types } from 'mongoose'
import { ConflictException, ForbiddenException, InvalidInputException, NotFoundException } from '../../common/exceptions'
import { decimal, decimal128 } from '../../common/numeric/decimal'
import { UserRole } from '../users/schemas/user.schema'
import {
  CreateDeliveryInput,
  CreateTankReadingInput,
  DeleteDeliveryInput,
  DeleteTankReadingInput,
  TankReadingRecordsInput,
  UpdateDeliveryInput,
  UpdateTankReadingInput,
} from './tank-reading-record.schemas'
import { TankReadingKind, TankReadingRecord } from './schemas/tank-reading-record.schema'
import { FuelProduct, FuelSetupStatus } from './schemas/fuel-product.schema'
import { FuelTank } from './schemas/fuel-tank.schema'

export type TankReadingRecordActor = { userId: Types.ObjectId; name: string; role: UserRole }
export type TankReadingRecordEntity = TankReadingRecord & { _id: Types.ObjectId }
type ProductRecord = FuelProduct & { _id: Types.ObjectId }
type TankRecord = FuelTank & { _id: Types.ObjectId }

@Injectable()
export class TankReadingRecordService {
  constructor(
    @InjectModel(TankReadingRecord.name) private readonly records: Model<TankReadingRecord>,
    @InjectModel(FuelProduct.name) private readonly products: Model<FuelProduct>,
    @InjectModel(FuelTank.name) private readonly tanks: Model<FuelTank>,
  ) {}

  async list(tenantId: Types.ObjectId, input: TankReadingRecordsInput) {
    const filter: Record<string, unknown> = { tenantId, deletedAt: { $exists: false } }
    if (input.kind) filter.kind = input.kind
    const [items, totalCount] = await Promise.all([
      this.records
        .find(filter)
        .sort({ readingDate: -1, createdAt: -1, _id: -1 })
        .skip(input.offset)
        .limit(input.limit)
        .lean<TankReadingRecordEntity[]>()
        .exec(),
      this.records.countDocuments(filter).exec(),
    ])
    return { items, totalCount }
  }

  async createDelivery(tenantId: Types.ObjectId, actor: TankReadingRecordActor, input: CreateDeliveryInput) {
    const existing = await this.records
      .findOne({ tenantId, idempotencyKey: input.idempotencyKey })
      .lean<TankReadingRecordEntity>()
      .exec()
    if (existing) return this.assertMatchingDeliveryCreate(existing, input, actor.userId)

    const snapshots = await this.createDeliverySnapshots(tenantId, input)
    try {
      const record = await this.records.create({
        tenantId,
        readingDate: input.readingDate,
        kind: TankReadingKind.DELIVERY,
        ...snapshots,
        notes: input.notes,
        createdById: actor.userId,
        createdByName: actor.name,
        idempotencyKey: input.idempotencyKey,
      })
      return record.toObject<TankReadingRecordEntity>()
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error
      const winner = await this.records
        .findOne({ tenantId, idempotencyKey: input.idempotencyKey })
        .lean<TankReadingRecordEntity>()
        .exec()
      if (!winner) throw new ConflictException('Unable to record this fuel delivery.')
      return this.assertMatchingDeliveryCreate(winner, input, actor.userId)
    }
  }

  async updateDelivery(tenantId: Types.ObjectId, actor: TankReadingRecordActor, input: UpdateDeliveryInput) {
    const existing = await this.records
      .findOne({ _id: input.recordId, tenantId, deletedAt: { $exists: false } })
      .lean<TankReadingRecordEntity>()
      .exec()
    if (!existing) throw new NotFoundException('Fuel delivery not found.')
    this.assertAuthorized(existing, actor, 'edit')
    if (existing.kind === TankReadingKind.MANUAL_OVERRIDE) {
      throw new InvalidInputException('Manual reading overrides are managed through fuel tank settings.')
    }
    if (existing.kind === TankReadingKind.DIPPED) {
      throw new InvalidInputException('Tank readings are managed separately from deliveries.')
    }
    if (existing.revision !== input.expectedRevision) {
      throw new ConflictException('Fuel delivery changed. Refresh and try again.')
    }
    this.assertSameDeliveryReferences(existing, input)
    this.assertReadingOrder(input.tankReadings)

    const linesByProduct = new Map(existing.lines.map((line) => [line.productId.toHexString(), line]))
    const readingsByTank = new Map(existing.tankReadings.map((reading) => [reading.tankId.toHexString(), reading]))
    const updated = await this.records.findOneAndUpdate(
      {
        _id: input.recordId,
        tenantId,
        revision: input.expectedRevision,
        deletedAt: { $exists: false },
        ...(this.isAdministrator(actor) ? {} : { createdById: actor.userId }),
      },
      {
        $set: {
          readingDate: input.readingDate,
          lines: input.lines.map((line) => ({
            productId: line.productId,
            productName: linesByProduct.get(line.productId.toHexString())!.productName,
            quantity: decimal128(line.quantity),
          })),
          tankReadings: input.tankReadings.map((reading) => {
            const snapshot = readingsByTank.get(reading.tankId.toHexString())!
            return {
              tankId: reading.tankId,
              tankLabel: snapshot.tankLabel,
              productId: snapshot.productId,
              productName: snapshot.productName,
              beforeReading: decimal128(reading.beforeReading),
              afterReading: decimal128(reading.afterReading),
            }
          }),
          ...(input.notes ? { notes: input.notes } : {}),
          updatedById: actor.userId,
          updatedByName: actor.name,
        },
        ...(input.notes ? {} : { $unset: { notes: 1 } }),
        $inc: { revision: 1 },
      },
      { new: true, runValidators: true },
    ).lean<TankReadingRecordEntity>().exec()
    if (!updated) throw new ConflictException('Fuel delivery changed. Refresh and try again.')
    return updated
  }

  async deleteDelivery(tenantId: Types.ObjectId, actor: TankReadingRecordActor, input: DeleteDeliveryInput) {
    const existing = await this.records
      .findOne({ _id: input.recordId, tenantId, deletedAt: { $exists: false } })
      .select({ createdById: 1, kind: 1, revision: 1 })
      .lean<Pick<TankReadingRecordEntity, 'createdById' | 'kind' | 'revision'>>()
      .exec()
    if (!existing) throw new NotFoundException('Fuel delivery not found.')
    this.assertAuthorized(existing, actor, 'delete')
    if (existing.kind === TankReadingKind.MANUAL_OVERRIDE) {
      throw new InvalidInputException('Manual reading overrides cannot be deleted from delivery history.')
    }
    if (existing.kind === TankReadingKind.DIPPED) {
      throw new InvalidInputException('Tank readings are managed separately from deliveries.')
    }
    if (existing.revision !== input.expectedRevision) {
      throw new ConflictException('Fuel delivery changed. Refresh and try again.')
    }
    const deleted = await this.records.findOneAndUpdate(
      {
        _id: input.recordId,
        tenantId,
        revision: input.expectedRevision,
        deletedAt: { $exists: false },
        ...(this.isAdministrator(actor) ? {} : { createdById: actor.userId }),
      },
      {
        $set: {
          deletedAt: new Date(),
          deletedById: actor.userId,
          deletedByName: actor.name,
        },
        $inc: { revision: 1 },
      },
      { new: true, runValidators: true },
    ).lean<TankReadingRecordEntity>().exec()
    if (deleted) return deleted
    throw new ConflictException('Fuel delivery changed. Refresh and try again.')
  }

  async createTankReading(tenantId: Types.ObjectId, actor: TankReadingRecordActor, input: CreateTankReadingInput) {
    this.assertUnique(input.tankReadings.map((entry) => entry.tankId), 'Each tank can only be entered once.')
    const existing = await this.records
      .findOne({ tenantId, idempotencyKey: input.idempotencyKey })
      .lean<TankReadingRecordEntity>()
      .exec()
    if (existing) return this.assertMatchingTankReadingCreate(existing, input, actor.userId)

    const snapshots = await this.dippedSnapshots(tenantId, input.tankReadings)
    try {
      const record = await this.records.create({
        tenantId,
        readingDate: input.readingDate,
        kind: TankReadingKind.DIPPED,
        lines: [],
        tankReadings: snapshots,
        notes: input.notes,
        createdById: actor.userId,
        createdByName: actor.name,
        idempotencyKey: input.idempotencyKey,
      })
      return record.toObject<TankReadingRecordEntity>()
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error
      const winner = await this.records
        .findOne({ tenantId, idempotencyKey: input.idempotencyKey })
        .lean<TankReadingRecordEntity>()
        .exec()
      if (!winner) throw new ConflictException('Unable to record this tank reading.')
      return this.assertMatchingTankReadingCreate(winner, input, actor.userId)
    }
  }

  async updateTankReading(tenantId: Types.ObjectId, actor: TankReadingRecordActor, input: UpdateTankReadingInput) {
    this.assertUnique(input.tankReadings.map((entry) => entry.tankId), 'Each tank can only be entered once.')
    const existing = await this.records
      .findOne({ _id: input.recordId, tenantId, deletedAt: { $exists: false } })
      .lean<TankReadingRecordEntity>()
      .exec()
    if (!existing) throw new NotFoundException('Tank reading not found.')
    if (existing.kind !== TankReadingKind.DIPPED) {
      throw new InvalidInputException('Only tank readings can be updated here.')
    }
    this.assertAuthorized(existing, actor, 'edit')
    if (existing.revision !== input.expectedRevision) {
      throw new ConflictException('Tank reading changed. Refresh and try again.')
    }
    const existingTanks = new Set(existing.tankReadings.map((reading) => reading.tankId.toHexString()))
    const inputTanks = new Set(input.tankReadings.map((entry) => entry.tankId.toHexString()))
    if (!sameSet(existingTanks, inputTanks)) {
      throw new InvalidInputException('Tanks cannot be changed. Delete this reading and create a new one instead.')
    }
    const readingsByTank = new Map(existing.tankReadings.map((reading) => [reading.tankId.toHexString(), reading]))
    const updated = await this.records.findOneAndUpdate(
      {
        _id: input.recordId,
        tenantId,
        revision: input.expectedRevision,
        deletedAt: { $exists: false },
        ...(this.isAdministrator(actor) ? {} : { createdById: actor.userId }),
      },
      {
        $set: {
          readingDate: input.readingDate,
          tankReadings: input.tankReadings.map((entry) => {
            const snapshot = readingsByTank.get(entry.tankId.toHexString())!
            return {
              tankId: snapshot.tankId,
              tankLabel: snapshot.tankLabel,
              productId: snapshot.productId,
              productName: snapshot.productName,
              afterReading: decimal128(entry.reading),
            }
          }),
          ...(input.notes ? { notes: input.notes } : {}),
          updatedById: actor.userId,
          updatedByName: actor.name,
        },
        ...(input.notes ? {} : { $unset: { notes: 1 } }),
        $inc: { revision: 1 },
      },
      { new: true, runValidators: true },
    ).lean<TankReadingRecordEntity>().exec()
    if (!updated) throw new ConflictException('Tank reading changed. Refresh and try again.')
    return updated
  }

  async deleteTankReading(tenantId: Types.ObjectId, actor: TankReadingRecordActor, input: DeleteTankReadingInput) {
    const existing = await this.records
      .findOne({ _id: input.recordId, tenantId, deletedAt: { $exists: false } })
      .select({ createdById: 1, kind: 1, revision: 1 })
      .lean<Pick<TankReadingRecordEntity, 'createdById' | 'kind' | 'revision'>>()
      .exec()
    if (!existing) throw new NotFoundException('Tank reading not found.')
    if (existing.kind !== TankReadingKind.DIPPED) {
      throw new InvalidInputException('Only tank readings can be deleted here.')
    }
    this.assertAuthorized(existing, actor, 'delete')
    if (existing.revision !== input.expectedRevision) {
      throw new ConflictException('Tank reading changed. Refresh and try again.')
    }
    const deleted = await this.records.findOneAndUpdate(
      {
        _id: input.recordId,
        tenantId,
        revision: input.expectedRevision,
        deletedAt: { $exists: false },
        ...(this.isAdministrator(actor) ? {} : { createdById: actor.userId }),
      },
      {
        $set: {
          deletedAt: new Date(),
          deletedById: actor.userId,
          deletedByName: actor.name,
        },
        $inc: { revision: 1 },
      },
      { new: true, runValidators: true },
    ).lean<TankReadingRecordEntity>().exec()
    if (deleted) return deleted
    throw new ConflictException('Tank reading changed. Refresh and try again.')
  }

  private async createDeliverySnapshots(tenantId: Types.ObjectId, input: CreateDeliveryInput) {
    this.assertUnique(input.lines.map((line) => line.productId), 'Each delivered product can only be entered once.')
    this.assertUnique(input.tankReadings.map((reading) => reading.tankId), 'Each tank can only be entered once.')
    this.assertReadingOrder(input.tankReadings)

    const productIds = input.lines.map((line) => line.productId)
    const products = await this.products.find({
      _id: { $in: productIds },
      tenantId,
      status: FuelSetupStatus.ACTIVE,
    }).lean<ProductRecord[]>().exec()
    if (products.length !== productIds.length) throw new InvalidInputException('Select active fuel products.')
    const productsById = new Map(products.map((product) => [product._id.toHexString(), product]))

    const tanks = await this.tanks.find({
      tenantId,
      productId: { $in: productIds },
      status: FuelSetupStatus.ACTIVE,
    }).sort({ label: 1 }).lean<TankRecord[]>().exec()
    const expectedTankIds = new Set(tanks.map((tank) => tank._id.toHexString()))
    const submittedTankIds = new Set(input.tankReadings.map((reading) => reading.tankId.toHexString()))
    if (!sameSet(expectedTankIds, submittedTankIds)) {
      throw new InvalidInputException('Enter before and after readings for every active tank assigned to the delivered products.')
    }
    const tanksById = new Map(tanks.map((tank) => [tank._id.toHexString(), tank]))

    return {
      lines: input.lines.map((line) => ({
        productId: line.productId,
        productName: productsById.get(line.productId.toHexString())!.name,
        quantity: decimal128(line.quantity),
      })),
      tankReadings: input.tankReadings.map((reading) => {
        const tank = tanksById.get(reading.tankId.toHexString())!
        const product = productsById.get(tank.productId.toHexString())!
        return {
          tankId: tank._id,
          tankLabel: tank.label,
          productId: product._id,
          productName: product.name,
          beforeReading: decimal128(reading.beforeReading),
          afterReading: decimal128(reading.afterReading),
        }
      }),
    }
  }

  private async dippedSnapshots(tenantId: Types.ObjectId, entries: CreateTankReadingInput['tankReadings']) {
    const tankIds = entries.map((entry) => entry.tankId)
    const tanks = await this.tanks.find({
      _id: { $in: tankIds },
      tenantId,
      status: FuelSetupStatus.ACTIVE,
    }).lean<TankRecord[]>().exec()
    if (tanks.length !== tankIds.length) throw new InvalidInputException('Select active fuel tanks.')
    const tanksById = new Map(tanks.map((tank) => [tank._id.toHexString(), tank]))
    const productIds = Array.from(new Set(tanks.map((tank) => tank.productId.toHexString())))
      .map((hex) => new Types.ObjectId(hex))
    const products = await this.products.find({
      _id: { $in: productIds },
      tenantId,
    }).lean<ProductRecord[]>().exec()
    const productsById = new Map(products.map((product) => [product._id.toHexString(), product]))

    return entries.map((entry) => {
      const tank = tanksById.get(entry.tankId.toHexString())!
      const product = productsById.get(tank.productId.toHexString())
      if (!product) throw new InvalidInputException('Select active fuel tanks.')
      return {
        tankId: tank._id,
        tankLabel: tank.label,
        productId: product._id,
        productName: product.name,
        afterReading: decimal128(entry.reading),
      }
    })
  }

  private assertMatchingTankReadingCreate(
    existing: TankReadingRecordEntity,
    input: CreateTankReadingInput,
    actorId: Types.ObjectId,
  ) {
    if (
      !existing.createdById.equals(actorId) ||
      existing.deletedAt ||
      existing.readingDate !== input.readingDate ||
      existing.notes !== input.notes ||
      !sameDippedEntries(existing.tankReadings, input.tankReadings)
    ) throw new ConflictException('This idempotency key was already used for another tank reading.')
    return existing
  }

  private assertMatchingDeliveryCreate(existing: TankReadingRecordEntity, input: CreateDeliveryInput, actorId: Types.ObjectId) {
    if (
      !existing.createdById.equals(actorId) ||
      existing.deletedAt ||
      existing.readingDate !== input.readingDate ||
      existing.notes !== input.notes ||
      !sameDecimalEntries(existing.lines, input.lines) ||
      !sameDeliveryReadings(existing, input)
    ) throw new ConflictException('This idempotency key was already used for another fuel delivery.')
    return existing
  }

  private assertSameDeliveryReferences(existing: TankReadingRecordEntity, input: UpdateDeliveryInput) {
    this.assertUnique(input.lines.map((line) => line.productId), 'Each delivered product can only be entered once.')
    this.assertUnique(input.tankReadings.map((reading) => reading.tankId), 'Each tank can only be entered once.')
    const existingProducts = new Set(existing.lines.map((line) => line.productId.toHexString()))
    const inputProducts = new Set(input.lines.map((line) => line.productId.toHexString()))
    const existingTanks = new Set(existing.tankReadings.map((reading) => reading.tankId.toHexString()))
    const inputTanks = new Set(input.tankReadings.map((reading) => reading.tankId.toHexString()))
    if (!sameSet(existingProducts, inputProducts) || !sameSet(existingTanks, inputTanks)) {
      throw new InvalidInputException('Delivered products and tanks cannot be changed. Delete this record and create a new one instead.')
    }
  }

  private assertReadingOrder(readings: Array<{ beforeReading: string; afterReading: string }>) {
    if (readings.some((reading) => decimal(reading.afterReading).lessThan(decimal(reading.beforeReading)))) {
      throw new InvalidInputException('After readings cannot be lower than before readings for a fuel delivery.')
    }
  }

  private assertUnique(ids: Types.ObjectId[], message: string) {
    if (new Set(ids.map((id) => id.toHexString())).size !== ids.length) throw new InvalidInputException(message)
  }

  private assertAuthorized(
    record: Pick<TankReadingRecordEntity, 'createdById'>,
    actor: TankReadingRecordActor,
    action: 'edit' | 'delete',
  ) {
    if (!this.isAdministrator(actor) && !record.createdById.equals(actor.userId)) {
      throw new ForbiddenException(`Only the record creator or an administrator can ${action} this record.`)
    }
  }

  private isAdministrator(actor: TankReadingRecordActor) {
    return actor.role === UserRole.ADMIN || actor.role === UserRole.SUPERADMIN
  }
}

function sameSet(left: Set<string>, right: Set<string>) {
  return left.size === right.size && [...left].every((value) => right.has(value))
}

function sameDecimalEntries(
  stored: Array<{ productId: Types.ObjectId; quantity: Types.Decimal128 }>,
  submitted: Array<{ productId: Types.ObjectId; quantity: string }>,
) {
  const byId = new Map(stored.map((entry) => [entry.productId.toHexString(), entry.quantity]))
  return byId.size === submitted.length && submitted.every((entry) => {
    const value = byId.get(entry.productId.toHexString())
    return value !== undefined && decimal(value).equals(entry.quantity)
  })
}

function sameDeliveryReadings(existing: TankReadingRecordEntity, input: CreateDeliveryInput) {
  const byTank = new Map(existing.tankReadings.map((reading) => [reading.tankId.toHexString(), reading]))
  return byTank.size === input.tankReadings.length && input.tankReadings.every((reading) => {
    const stored = byTank.get(reading.tankId.toHexString())
    return stored !== undefined && stored.beforeReading !== undefined &&
      decimal(stored.beforeReading).equals(reading.beforeReading) &&
      decimal(stored.afterReading).equals(reading.afterReading)
  })
}

function sameDippedEntries(
  stored: Array<{ tankId: Types.ObjectId; afterReading: Types.Decimal128 }>,
  submitted: Array<{ tankId: Types.ObjectId; reading: string }>,
) {
  const byTank = new Map(stored.map((entry) => [entry.tankId.toHexString(), entry.afterReading]))
  return byTank.size === submitted.length && submitted.every((entry) => {
    const value = byTank.get(entry.tankId.toHexString())
    return value !== undefined && decimal(value).equals(entry.reading)
  })
}

function isDuplicateKeyError(error: unknown): error is { code: number } {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
}
