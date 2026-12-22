import { Injectable } from '@nestjs/common'
import { InjectConnection, InjectModel } from '@nestjs/mongoose'
import { ClientSession, Connection, Model, Types } from 'mongoose'
import { ConflictException, InvalidInputException, NotFoundException } from '../../common/exceptions'
import { decimal, decimal128 } from '../../common/numeric/decimal'
import { MeterHead } from '../disposals/schemas/meter-head.schema'
import {
  CreateFuelProductInput,
  CreatePumpMeterInput,
  CancelFuelPriceChangeInput,
  ChangeFuelPriceInput,
  DeleteFuelPriceChangeInput,
  UpdateFuelPriceChangeInput,
  DeactivateFuelSetupInput,
  UpdateFuelProductInput,
  UpdatePumpMeterInput,
  CreateFuelTankInput,
  UpdateFuelTankInput,
} from './fuel-setup.schemas'
import { DEFAULT_FUEL_PRODUCT_COLOR, FuelProduct, FuelSetupStatus } from './schemas/fuel-product.schema'
import { FuelPriceChange, FuelPriceState } from './schemas/fuel-price-change.schema'
import { PumpMeter } from './schemas/pump-meter.schema'
import { FuelTank } from './schemas/fuel-tank.schema'
import { TankReadingKind, TankReadingRecord } from './schemas/tank-reading-record.schema'

export type FuelProductRecord = FuelProduct & { _id: Types.ObjectId }
export type PumpMeterRecord = PumpMeter & { _id: Types.ObjectId }
export type PumpMeterWithCurrentReading = PumpMeterRecord & { currentReading: Types.Decimal128 }
export type FuelTankRecord = FuelTank & { _id: Types.ObjectId }
export type FuelTankWithCurrentReading = FuelTankRecord & { currentReading?: Types.Decimal128; lastReadingDate?: string }
export type FuelTankActor = { userId: Types.ObjectId; name: string }
export type FuelPriceChangeRecord = FuelPriceChange & { _id: Types.ObjectId }
export type FuelProductWithPrice = FuelProductRecord & { nextPriceChange?: FuelPriceChangeRecord }
export type ActiveFuelProductRecord = Pick<FuelProductRecord, '_id' | 'name' | 'color'>
type MeterHeadRecord = MeterHead & { _id: Types.ObjectId }
type TankReadingRecordEntity = TankReadingRecord & { _id: Types.ObjectId }

@Injectable()
export class FuelSetupService {
  constructor(
    @InjectModel(FuelProduct.name) private readonly products: Model<FuelProduct>,
    @InjectModel(FuelPriceChange.name) private readonly priceChanges: Model<FuelPriceChange>,
    @InjectModel(FuelPriceState.name) private readonly priceStates: Model<FuelPriceState>,
    @InjectModel(PumpMeter.name) private readonly meters: Model<PumpMeter>,
    @InjectModel(FuelTank.name) private readonly tanks: Model<FuelTank>,
    @InjectModel(TankReadingRecord.name) private readonly tankReadingRecords: Model<TankReadingRecord>,
    @InjectModel(MeterHead.name) private readonly heads: Model<MeterHead>,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  async list(tenantId: Types.ObjectId) {
    const [storedProducts, meters, tanks, heads, tankReadings] = await Promise.all([
      this.products.find({ tenantId }).sort({ status: 1, name: 1 }).lean<FuelProductRecord[]>().exec(),
      this.meters.find({ tenantId }).sort({ status: 1, label: 1 }).lean<PumpMeterRecord[]>().exec(),
      this.tanks.find({ tenantId }).sort({ status: 1, label: 1 }).lean<FuelTankRecord[]>().exec(),
      this.heads.find({ tenantId }).lean<MeterHeadRecord[]>().exec(),
      this.tankReadingRecords.aggregate<{ _id: Types.ObjectId; reading: Types.Decimal128; readingDate: string }>([
        { $match: { tenantId, deletedAt: { $exists: false } } },
        { $unwind: '$tankReadings' },
        { $sort: { createdAt: -1, _id: -1 } },
        { $group: { _id: '$tankReadings.tankId', reading: { $first: '$tankReadings.afterReading' }, readingDate: { $first: '$readingDate' } } },
      ]).exec(),
    ])
    const now = new Date()
    const [pricedProducts, nextPriceChanges] = await Promise.all([
      this.withPrices(tenantId, storedProducts, now),
      this.nextPriceChanges(tenantId, storedProducts, now),
    ])
    const products = pricedProducts.map<FuelProductWithPrice>((product) => ({
      ...product,
      color: product.color ?? DEFAULT_FUEL_PRODUCT_COLOR,
      nextPriceChange: nextPriceChanges.get(product._id.toHexString()),
    }))
    const readingsByMeter = new Map(heads.map((head) => [head.meterId.toHexString(), head.reading]))
    const readingsByTank = new Map(tankReadings.map((reading) => [reading._id.toHexString(), reading]))
    return {
      products,
      meters: meters.map<PumpMeterWithCurrentReading>((meter) => ({
        ...meter,
        currentReading: readingsByMeter.get(meter._id.toHexString()) ?? meter.initialReading,
      })),
      tanks: tanks.map<FuelTankWithCurrentReading>((tank) => ({
        ...tank,
        currentReading: readingsByTank.get(tank._id.toHexString())?.reading,
        lastReadingDate: readingsByTank.get(tank._id.toHexString())?.readingDate,
      })),
    }
  }

  async currentReading(tenantId: Types.ObjectId, meter: PumpMeterRecord) {
    const head = await this.heads.findOne({ tenantId, meterId: meter._id }).select({ reading: 1 }).lean<MeterHeadRecord>().exec()
    return head?.reading ?? meter.initialReading
  }

  async activeSnapshot(tenantId: Types.ObjectId, session: ClientSession, asOf = new Date()) {
    const [storedProducts, meters] = await Promise.all([
      this.products.find({ tenantId, status: FuelSetupStatus.ACTIVE }).session(session).lean<FuelProductRecord[]>().exec(),
      this.meters.find({ tenantId, status: FuelSetupStatus.ACTIVE }).sort({ label: 1 }).session(session).lean<PumpMeterRecord[]>().exec(),
    ])
    const products = (await this.withPrices(tenantId, storedProducts, asOf, session)).map((product) => ({
      ...product,
      color: product.color ?? DEFAULT_FUEL_PRODUCT_COLOR,
    }))
    return { products, meters }
  }

  async listActiveProducts(tenantId: Types.ObjectId, session?: ClientSession) {
    const query = this.products
      .find({ tenantId, status: FuelSetupStatus.ACTIVE })
      .select({ name: 1, color: 1 })
      .sort({ name: 1, _id: 1 })
    if (session) query.session(session)
    const products = await query.lean<ActiveFuelProductRecord[]>().exec()
    return products.map((product) => ({ ...product, color: product.color ?? DEFAULT_FUEL_PRODUCT_COLOR }))
  }

  async createProduct(tenantId: Types.ObjectId, input: CreateFuelProductInput) {
    const product = await this.products.create({ tenantId, name: input.name, color: input.color, unitPrice: decimal128(input.unitPrice) })
    await this.priceStates.updateOne({ tenantId }, { $setOnInsert: { tenantId } }, { upsert: true })
    return product.toObject<FuelProductRecord>()
  }

  async updateProduct(tenantId: Types.ObjectId, input: UpdateFuelProductInput) {
    const product = await this.products.findOneAndUpdate(
      { _id: input.productId, tenantId, revision: input.expectedRevision, status: FuelSetupStatus.ACTIVE },
      { $set: { name: input.name, ...(input.color ? { color: input.color } : {}) }, $inc: { revision: 1 } },
      { new: true, runValidators: true },
    ).lean<FuelProductRecord>().exec()
    if (product) return product
    if (!await this.products.exists({ _id: input.productId, tenantId })) throw new NotFoundException('Fuel product not found.')
    throw new ConflictException('The fuel product changed. Refresh and try again.')
  }

  async changePrice(
    tenantId: Types.ObjectId,
    actorId: Types.ObjectId,
    input: ChangeFuelPriceInput,
    effectiveAt: Date,
    session: ClientSession,
  ): Promise<{ changed: boolean; product: FuelProductRecord }> {
    const product = await this.products.findOne({
      _id: input.productId,
      tenantId,
      revision: input.expectedRevision,
      status: FuelSetupStatus.ACTIVE,
    }).session(session).lean<FuelProductRecord>().exec()
    if (!product) {
      if (!await this.products.exists({ _id: input.productId, tenantId }).session(session)) {
        throw new NotFoundException('Fuel product not found.')
      }
      throw new ConflictException('The fuel product changed. Refresh and try again.')
    }

    const [priced] = await this.withPrices(tenantId, [product], effectiveAt, session)
    if (!priced) throw new NotFoundException('Fuel product not found.')
    if (decimal(priced.unitPrice).equals(decimal(input.unitPrice))) return { changed: false, product: priced }

    await this.priceChanges.create([{
      tenantId,
      productId: product._id,
      effectiveAt,
      effectiveDate: input.effectiveDate,
      effectiveHour: input.effectiveHour,
      unitPrice: decimal128(input.unitPrice),
      recordedById: actorId,
    }], { session })
    const updated = await this.products.findOneAndUpdate(
      { _id: product._id, tenantId, revision: input.expectedRevision, status: FuelSetupStatus.ACTIVE },
      { $inc: { revision: 1 } },
      { new: true, runValidators: true, session },
    ).lean<FuelProductRecord>().exec()
    if (!updated) throw new ConflictException('The fuel product changed. Refresh and try again.')
    const [current] = await this.withPrices(tenantId, [updated], new Date(), session)
    return { changed: true, product: current ?? updated }
  }

  async cancelPriceChange(
    tenantId: Types.ObjectId,
    input: CancelFuelPriceChangeInput,
    effectiveAt: Date,
    session: ClientSession,
  ): Promise<FuelProductWithPrice> {
    if (effectiveAt.getTime() <= Date.now()) {
      throw new InvalidInputException('Only future fuel price changes can be cancelled.')
    }

    const product = await this.products.findOne({
      _id: input.productId,
      tenantId,
      revision: input.expectedRevision,
      status: FuelSetupStatus.ACTIVE,
    }).session(session).lean<FuelProductRecord>().exec()
    if (!product) {
      if (!await this.products.exists({ _id: input.productId, tenantId }).session(session)) {
        throw new NotFoundException('Fuel product not found.')
      }
      throw new ConflictException('The fuel product changed. Refresh and try again.')
    }

    const removed = await this.priceChanges.deleteMany({
      tenantId,
      productId: product._id,
      effectiveAt,
    }, { session })
    if (removed.deletedCount === 0) {
      throw new ConflictException('The scheduled fuel price changed. Refresh and try again.')
    }

    const updated = await this.products.findOneAndUpdate(
      { _id: product._id, tenantId, revision: input.expectedRevision, status: FuelSetupStatus.ACTIVE },
      { $inc: { revision: 1 } },
      { new: true, runValidators: true, session },
    ).lean<FuelProductRecord>().exec()
    if (!updated) throw new ConflictException('The fuel product changed. Refresh and try again.')

    const now = new Date()
    const [current, nextPriceChanges] = await Promise.all([
      this.withPrices(tenantId, [updated], now, session),
      this.nextPriceChanges(tenantId, [updated], now, session),
    ])
    return {
      ...(current[0] ?? updated),
      nextPriceChange: nextPriceChanges.get(updated._id.toHexString()),
    }
  }

  async listPriceHistory(
    tenantId: Types.ObjectId,
    productId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<FuelPriceChangeRecord[]> {
    const query = this.priceChanges
      .find({ tenantId, productId })
      .sort({ effectiveAt: -1, createdAt: -1, _id: -1 })
    if (session) query.session(session)
    return query.lean<FuelPriceChangeRecord[]>().exec()
  }

  async updatePriceChange(
    tenantId: Types.ObjectId,
    actorId: Types.ObjectId,
    input: UpdateFuelPriceChangeInput,
    newEffectiveAt: Date,
    session: ClientSession,
  ): Promise<{ product: FuelProductWithPrice; oldEffectiveAt: Date }> {
    const product = await this.requireActiveProduct(tenantId, input.productId, input.expectedProductRevision, session)
    const entry = await this.requirePriceChange(tenantId, product._id, input.priceChangeId, input.expectedPriceChangeRevision, session)
    const updatedEntry = await this.priceChanges.findOneAndUpdate(
      { _id: entry._id, tenantId, productId: product._id, ...this.revisionFilter(input.expectedPriceChangeRevision) },
      {
        $set: {
          effectiveAt: newEffectiveAt,
          effectiveDate: input.effectiveDate,
          effectiveHour: input.effectiveHour,
          unitPrice: decimal128(input.unitPrice),
          updatedById: actorId,
        },
        $inc: { revision: 1 },
      },
      { new: true, runValidators: true, session },
    ).lean<FuelPriceChangeRecord>().exec()
    if (!updatedEntry) throw new ConflictException('The price change was updated. Refresh and try again.')
    return { product: await this.bumpProductRevision(tenantId, product, input.expectedProductRevision, session), oldEffectiveAt: entry.effectiveAt }
  }

  async deletePriceChange(
    tenantId: Types.ObjectId,
    input: DeleteFuelPriceChangeInput,
    session: ClientSession,
  ): Promise<{ product: FuelProductWithPrice; effectiveAt: Date }> {
    const product = await this.requireActiveProduct(tenantId, input.productId, input.expectedProductRevision, session)
    const entry = await this.requirePriceChange(tenantId, product._id, input.priceChangeId, input.expectedPriceChangeRevision, session)
    const removed = await this.priceChanges.deleteOne(
      { _id: entry._id, tenantId, productId: product._id, ...this.revisionFilter(input.expectedPriceChangeRevision) },
      { session },
    )
    if (removed.deletedCount !== 1) throw new ConflictException('The price change was updated. Refresh and try again.')
    return { product: await this.bumpProductRevision(tenantId, product, input.expectedProductRevision, session), effectiveAt: entry.effectiveAt }
  }

  async priceBoundaries(
    tenantId: Types.ObjectId,
    startAt: Date,
    endAt: Date,
    session?: ClientSession,
  ): Promise<Date[]> {
    const query = this.priceChanges
      .find({ tenantId, effectiveAt: { $gt: startAt, $lt: endAt } })
      .select({ effectiveAt: 1 })
      .sort({ effectiveAt: 1 })
    if (session) query.session(session)
    const changes = await query.lean<Array<Pick<FuelPriceChangeRecord, 'effectiveAt'>>>().exec()
    return [...new Map(changes.map((change) => [change.effectiveAt.toISOString(), change.effectiveAt])).values()]
  }

  /** Effective time of the next price change for this product strictly after `after`, if any. */
  async nextProductPriceBoundary(
    tenantId: Types.ObjectId,
    productId: Types.ObjectId,
    after: Date,
    session: ClientSession,
  ): Promise<Date | undefined> {
    const next = await this.priceChanges
      .findOne({ tenantId, productId, effectiveAt: { $gt: after } })
      .select({ effectiveAt: 1 })
      .sort({ effectiveAt: 1 })
      .session(session)
      .lean<Pick<FuelPriceChangeRecord, 'effectiveAt'>>()
      .exec()
    return next?.effectiveAt
  }

  async hasPriceBoundary(tenantId: Types.ObjectId, effectiveAt: Date, session: ClientSession): Promise<boolean> {
    return Boolean(await this.priceChanges.exists({ tenantId, effectiveAt }).session(session))
  }

  async lockPricePlan(tenantId: Types.ObjectId, session: ClientSession): Promise<void> {
    await this.priceStates.updateOne(
      { tenantId },
      { $setOnInsert: { tenantId }, $inc: { revision: 1 } },
      { upsert: true, session },
    )
  }

  async createMeter(tenantId: Types.ObjectId, input: CreatePumpMeterInput) {
    const product = await this.products.exists({ _id: input.productId, tenantId, status: FuelSetupStatus.ACTIVE })
    if (!product) throw new InvalidInputException('Select an active fuel product.')
    const meter = await this.meters.create({
      tenantId,
      label: input.label,
      productId: input.productId,
      initialReading: decimal128(input.initialReading),
    })
    return meter.toObject<PumpMeterRecord>()
  }

  async createTank(tenantId: Types.ObjectId, input: CreateFuelTankInput) {
    const product = await this.products.exists({ _id: input.productId, tenantId, status: FuelSetupStatus.ACTIVE })
    if (!product) throw new InvalidInputException('Select an active fuel product.')
    const tank = await this.tanks.create({ tenantId, label: input.label, productId: input.productId })
    return tank.toObject<FuelTankRecord>()
  }

  async updateTank(
    tenantId: Types.ObjectId,
    actor: FuelTankActor,
    overrideDate: string,
    input: UpdateFuelTankInput,
  ): Promise<FuelTankWithCurrentReading> {
    const session = await this.connection.startSession()
    let result: FuelTankWithCurrentReading | undefined
    try {
      await session.withTransaction(async () => {
        const tank = await this.tanks.findOne({ _id: input.tankId, tenantId }).session(session).lean<FuelTankRecord>().exec()
        if (!tank) throw new NotFoundException('Fuel tank not found.')
        if (tank.revision !== input.expectedRevision || tank.status !== FuelSetupStatus.ACTIVE) {
          throw new ConflictException('Fuel tank changed. Refresh and try again.')
        }

        const latest = await this.latestTankReading(tenantId, tank._id, session)
        const currentReading = latest?.reading
        const expectedReading = input.expectedCurrentReading
        if (
          (currentReading === undefined && expectedReading !== null) ||
          (currentReading !== undefined && (expectedReading === null || !decimal(currentReading).equals(expectedReading)))
        ) throw new ConflictException('Fuel tank reading changed. Refresh and try again.')

        const updated = await this.tanks.findOneAndUpdate(
          { _id: tank._id, tenantId, revision: input.expectedRevision, status: FuelSetupStatus.ACTIVE },
          { $set: { label: input.label }, $inc: { revision: 1 } },
          { new: true, runValidators: true, session },
        ).lean<FuelTankRecord>().exec()
        if (!updated) throw new ConflictException('Fuel tank changed. Refresh and try again.')

        const nextReading = input.currentReading
        const readingChanged = nextReading !== null && (
          currentReading === undefined || !decimal(currentReading).equals(nextReading)
        )
        if (readingChanged) {
          const product = await this.products.findOne({ _id: tank.productId, tenantId }).session(session).lean<FuelProductRecord>().exec()
          if (!product) throw new NotFoundException('Fuel product not found.')
          await this.tankReadingRecords.create([{
            tenantId,
            readingDate: overrideDate,
            kind: TankReadingKind.MANUAL_OVERRIDE,
            lines: [],
            tankReadings: [{
              tankId: tank._id,
              tankLabel: updated.label,
              productId: product._id,
              productName: product.name,
              ...(currentReading === undefined ? {} : { beforeReading: currentReading }),
              afterReading: decimal128(nextReading),
            }],
            createdById: actor.userId,
            createdByName: actor.name,
            idempotencyKey: `tank-reading-override:${tank._id.toHexString()}:${input.expectedRevision}`,
          }], { session })
        }
        result = {
          ...updated,
          currentReading: nextReading === null ? currentReading : decimal128(nextReading),
          lastReadingDate: readingChanged ? overrideDate : latest?.readingDate,
        }
      })
    } finally {
      await session.endSession()
    }
    if (!result) throw new ConflictException('Unable to update the fuel tank.')
    return result
  }

  async updateMeter(tenantId: Types.ObjectId, input: UpdatePumpMeterInput) {
    const session = await this.connection.startSession()
    let result: { meter: PumpMeterRecord; currentReading: Types.Decimal128 } | undefined
    try {
      await session.withTransaction(async () => {
        const meter = await this.meters.findOne({ _id: input.meterId, tenantId }).session(session).lean<PumpMeterRecord>().exec()
        if (!meter) throw new NotFoundException('Pump meter not found.')
        if (meter.revision !== input.expectedRevision || meter.status !== FuelSetupStatus.ACTIVE) {
          throw new ConflictException('Pump meter changed. Refresh and try again.')
        }

        const head = await this.heads.findOne({ tenantId, meterId: meter._id }).session(session).lean<MeterHeadRecord>().exec()
        const currentReading = head?.reading ?? meter.initialReading
        if (!decimal(currentReading).equals(decimal(input.expectedCurrentReading))) {
          throw new ConflictException('Pump meter reading changed. Refresh and try again.')
        }

        const updated = await this.meters.findOneAndUpdate(
          { _id: meter._id, tenantId, revision: input.expectedRevision, status: FuelSetupStatus.ACTIVE },
          { $set: { label: input.label }, $inc: { revision: 1 } },
          { new: true, runValidators: true, session },
        ).lean<PumpMeterRecord>().exec()
        if (!updated) throw new ConflictException('Pump meter changed. Refresh and try again.')

        const nextReading = decimal128(input.currentReading)
        if (!decimal(currentReading).equals(decimal(nextReading))) {
          if (head) {
            const changed = await this.heads.updateOne(
              { _id: head._id, tenantId, meterId: meter._id, revision: head.revision, reading: head.reading },
              { $set: { reading: nextReading }, $unset: { sourceBatchId: 1 }, $inc: { revision: 1 } },
              { session },
            )
            if (changed.modifiedCount !== 1) throw new ConflictException('Pump meter reading changed. Refresh and try again.')
          } else {
            await this.heads.create([{ tenantId, meterId: meter._id, reading: nextReading }], { session })
          }
        }
        result = { meter: updated, currentReading: nextReading }
      })
    } catch (error) {
      if (isDuplicateKeyError(error)) throw new ConflictException('Pump meter reading changed. Refresh and try again.')
      throw error
    } finally {
      await session.endSession()
    }
    if (!result) throw new ConflictException('Unable to update the pump meter.')
    return result
  }

  async deactivateProduct(tenantId: Types.ObjectId, input: DeactivateFuelSetupInput) {
    const activeMeter = await this.meters.exists({ tenantId, productId: input.id, status: FuelSetupStatus.ACTIVE })
    if (activeMeter) throw new InvalidInputException('Deactivate this product’s meters first.')
    const activeTank = await this.tanks.exists({ tenantId, productId: input.id, status: FuelSetupStatus.ACTIVE })
    if (activeTank) throw new InvalidInputException('Deactivate this product’s tanks first.')
    const product = await this.products.findOneAndUpdate(
      { _id: input.id, tenantId, revision: input.expectedRevision, status: FuelSetupStatus.ACTIVE },
      { $set: { status: FuelSetupStatus.INACTIVE }, $inc: { revision: 1 } },
      { new: true, runValidators: true },
    ).lean<FuelProductRecord>().exec()
    if (product) return product
    if (!await this.products.exists({ _id: input.id, tenantId })) throw new NotFoundException('Fuel product not found.')
    throw new ConflictException('Fuel product changed. Refresh and try again.')
  }

  async deactivateMeter(tenantId: Types.ObjectId, input: DeactivateFuelSetupInput) {
    const meter = await this.meters.findOneAndUpdate(
      { _id: input.id, tenantId, revision: input.expectedRevision, status: FuelSetupStatus.ACTIVE },
      { $set: { status: FuelSetupStatus.INACTIVE }, $inc: { revision: 1 } },
      { new: true, runValidators: true },
    ).lean<PumpMeterRecord>().exec()
    if (meter) return meter
    if (!await this.meters.exists({ _id: input.id, tenantId })) throw new NotFoundException('Pump meter not found.')
    throw new ConflictException('Pump meter changed. Refresh and try again.')
  }

  async deactivateTank(tenantId: Types.ObjectId, input: DeactivateFuelSetupInput) {
    const tank = await this.tanks.findOneAndUpdate(
      { _id: input.id, tenantId, revision: input.expectedRevision, status: FuelSetupStatus.ACTIVE },
      { $set: { status: FuelSetupStatus.INACTIVE }, $inc: { revision: 1 } },
      { new: true, runValidators: true },
    ).lean<FuelTankRecord>().exec()
    if (tank) return tank
    if (!await this.tanks.exists({ _id: input.id, tenantId })) throw new NotFoundException('Fuel tank not found.')
    throw new ConflictException('Fuel tank changed. Refresh and try again.')
  }

  async activateTank(tenantId: Types.ObjectId, input: DeactivateFuelSetupInput) {
    const existing = await this.tanks.findOne({ _id: input.id, tenantId }).lean<FuelTankRecord>().exec()
    if (!existing) throw new NotFoundException('Fuel tank not found.')
    if (existing.revision !== input.expectedRevision || existing.status !== FuelSetupStatus.INACTIVE) {
      throw new ConflictException('Fuel tank changed. Refresh and try again.')
    }
    const product = await this.products.exists({
      _id: existing.productId,
      tenantId,
      status: FuelSetupStatus.ACTIVE,
    })
    if (!product) throw new InvalidInputException('Activate the tank’s fuel product first.')
    const tank = await this.tanks.findOneAndUpdate(
      { _id: input.id, tenantId, revision: input.expectedRevision, status: FuelSetupStatus.INACTIVE },
      { $set: { status: FuelSetupStatus.ACTIVE }, $inc: { revision: 1 } },
      { new: true, runValidators: true },
    ).lean<FuelTankRecord>().exec()
    if (!tank) throw new ConflictException('Fuel tank changed. Refresh and try again.')
    return tank
  }

  async deleteForTenant(tenantId: Types.ObjectId, session: ClientSession) {
    const [products, meters, tanks, tankReadingRecords, priceChanges, priceStates] = await Promise.all([
      this.products.deleteMany({ tenantId }, { session }),
      this.meters.deleteMany({ tenantId }, { session }),
      this.tanks.deleteMany({ tenantId }, { session }),
      this.tankReadingRecords.deleteMany({ tenantId }, { session }),
      this.priceChanges.deleteMany({ tenantId }, { session }),
      this.priceStates.deleteMany({ tenantId }, { session }),
    ])
    return {
      products: products.deletedCount,
      meters: meters.deletedCount,
      tanks: tanks.deletedCount,
      tankReadingRecords: tankReadingRecords.deletedCount,
      priceChanges: priceChanges.deletedCount,
      priceStates: priceStates.deletedCount,
    }
  }

  private async latestTankReading(tenantId: Types.ObjectId, tankId: Types.ObjectId, session?: ClientSession) {
    const query = this.tankReadingRecords
      .findOne({ tenantId, deletedAt: { $exists: false }, 'tankReadings.tankId': tankId })
      .sort({ createdAt: -1, _id: -1 })
    if (session) query.session(session)
    const event = await query.lean<TankReadingRecordEntity>().exec()
    const reading = event?.tankReadings.find((item) => item.tankId.equals(tankId))
    return event && reading
      ? { reading: reading.afterReading, readingDate: event.readingDate }
      : undefined
  }

  private async requireActiveProduct(
    tenantId: Types.ObjectId,
    productId: Types.ObjectId,
    expectedRevision: number,
    session: ClientSession,
  ): Promise<FuelProductRecord> {
    const product = await this.products.findOne({
      _id: productId,
      tenantId,
      revision: expectedRevision,
      status: FuelSetupStatus.ACTIVE,
    }).session(session).lean<FuelProductRecord>().exec()
    if (product) return product
    if (!await this.products.exists({ _id: productId, tenantId }).session(session)) {
      throw new NotFoundException('Fuel product not found.')
    }
    throw new ConflictException('The fuel product changed. Refresh and try again.')
  }

  private async requirePriceChange(
    tenantId: Types.ObjectId,
    productId: Types.ObjectId,
    priceChangeId: Types.ObjectId,
    expectedRevision: number,
    session: ClientSession,
  ): Promise<FuelPriceChangeRecord> {
    const entry = await this.priceChanges
      .findOne({ _id: priceChangeId, tenantId, productId })
      .session(session)
      .lean<FuelPriceChangeRecord>()
      .exec()
    if (!entry) throw new NotFoundException('Fuel price change not found.')
    if ((entry.revision ?? 0) !== expectedRevision) {
      throw new ConflictException('The price change was updated. Refresh and try again.')
    }
    return entry
  }

  // Documents created before per-entry revisions have no `revision` field; treat that as 0.
  private revisionFilter(expectedRevision: number) {
    return expectedRevision === 0
      ? { $or: [{ revision: 0 }, { revision: { $exists: false } }] }
      : { revision: expectedRevision }
  }

  private async bumpProductRevision(
    tenantId: Types.ObjectId,
    product: FuelProductRecord,
    expectedRevision: number,
    session: ClientSession,
  ): Promise<FuelProductWithPrice> {
    const updated = await this.products.findOneAndUpdate(
      { _id: product._id, tenantId, revision: expectedRevision, status: FuelSetupStatus.ACTIVE },
      { $inc: { revision: 1 } },
      { new: true, runValidators: true, session },
    ).lean<FuelProductRecord>().exec()
    if (!updated) throw new ConflictException('The fuel product changed. Refresh and try again.')
    const now = new Date()
    const [current, nextPriceChanges] = await Promise.all([
      this.withPrices(tenantId, [updated], now, session),
      this.nextPriceChanges(tenantId, [updated], now, session),
    ])
    return { ...(current[0] ?? updated), nextPriceChange: nextPriceChanges.get(updated._id.toHexString()) }
  }

  private async withPrices(
    tenantId: Types.ObjectId,
    products: FuelProductRecord[],
    asOf: Date,
    session?: ClientSession,
  ): Promise<FuelProductRecord[]> {
    if (products.length === 0) return []
    const productIds = products.map((product) => product._id)
    const query = this.priceChanges
      .find({ tenantId, productId: { $in: productIds }, effectiveAt: { $lte: asOf } })
      .sort({ effectiveAt: 1, createdAt: 1, _id: 1 })
    if (session) query.session(session)
    const changes = await query.lean<FuelPriceChangeRecord[]>().exec()
    const latest = new Map<string, Types.Decimal128>()
    for (const change of changes) latest.set(change.productId.toHexString(), change.unitPrice)
    return products.map((product) => ({
      ...product,
      unitPrice: latest.get(product._id.toHexString()) ?? product.unitPrice,
    }))
  }

  private async nextPriceChanges(
    tenantId: Types.ObjectId,
    products: FuelProductRecord[],
    after: Date,
    session?: ClientSession,
  ): Promise<Map<string, FuelPriceChangeRecord>> {
    if (products.length === 0) return new Map()
    const query = this.priceChanges
      .find({
        tenantId,
        productId: { $in: products.map((product) => product._id) },
        effectiveAt: { $gt: after },
      })
      .sort({ effectiveAt: 1, createdAt: -1, _id: -1 })
    if (session) query.session(session)
    const changes = await query.lean<FuelPriceChangeRecord[]>().exec()
    const nextByProduct = new Map<string, FuelPriceChangeRecord>()
    for (const change of changes) {
      const productId = change.productId.toHexString()
      if (!nextByProduct.has(productId)) nextByProduct.set(productId, change)
    }
    return nextByProduct
  }

}

function isDuplicateKeyError(error: unknown): error is { code: number } {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
}
