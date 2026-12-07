import { Injectable } from '@nestjs/common'
import Decimal from 'decimal.js'
import { InjectConnection, InjectModel } from '@nestjs/mongoose'
import { ClientSession, Connection, FilterQuery, Model, Types } from 'mongoose'
import { z } from 'zod'
import { ConflictException, InvalidInputException, NotFoundException } from '../../common/exceptions'
import { decimal, decimal128 } from '../../common/numeric/decimal'
import { ReconcileInventoryProductCountInput, RecordStockMovementInput, StockMovementsInput } from './inventory.schemas'
import { InventoryProduct } from './schemas/inventory-product.schema'
import { StockMovement, StockMovementType } from './schemas/stock-movement.schema'

export type InventoryActor = { userId: Types.ObjectId; name: string }
export type StockMovementRecord = StockMovement & { _id: Types.ObjectId }
type InventoryProductRecord = InventoryProduct & { _id: Types.ObjectId }
type ReportInventorySale = { productId: Types.ObjectId; productName: string; unit: string; quantity: Types.Decimal128 }
const objectIdStringSchema = z.string().regex(/^[0-9a-f]{24}$/i)
const stockMovementCursorSchema = z.object({
  productId: objectIdStringSchema,
  movementId: objectIdStringSchema,
  createdAt: z.string().refine((value) => !Number.isNaN(new Date(value).getTime())),
}).strict()

@Injectable()
export class StockMovementService {
  constructor(
    @InjectModel(InventoryProduct.name) private readonly products: Model<InventoryProduct>,
    @InjectModel(StockMovement.name) private readonly movements: Model<StockMovement>,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  async list(input: StockMovementsInput & { tenantId: Types.ObjectId }) {
    if (!await this.products.exists({ _id: input.productId, tenantId: input.tenantId })) throw new NotFoundException('Inventory product not found.')
    const filter: FilterQuery<StockMovement> = { tenantId: input.tenantId, productId: input.productId }
    if (input.after) {
      const cursor = this.decodeCursor(input.after, input.productId)
      filter.$or = [
        { createdAt: { $lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, _id: { $lt: cursor.movementId } },
      ]
    }
    const records = await this.movements
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(input.first + 1)
      .lean<StockMovementRecord[]>()
      .exec()
    const hasNextPage = records.length > input.first
    const items = hasNextPage ? records.slice(0, input.first) : records
    const lastMovement = items.at(-1)
    return {
      items,
      pageInfo: {
        endCursor: lastMovement ? this.encodeCursor(lastMovement) : null,
        hasNextPage,
      },
    }
  }

  async recordManual(tenantId: Types.ObjectId, actor: InventoryActor, input: RecordStockMovementInput) {
    const existing = await this.movements.findOne({ tenantId, idempotencyKey: input.idempotencyKey }).lean<StockMovementRecord>().exec()
    if (existing) return this.assertMatchingManual(existing, input)

    const session = await this.connection.startSession()
    let result: StockMovementRecord | undefined
    try {
      await session.withTransaction(async () => {
        const retry = await this.movements.findOne({ tenantId, idempotencyKey: input.idempotencyKey }).session(session).lean<StockMovementRecord>().exec()
        if (retry) {
          result = this.assertMatchingManual(retry, input)
          return
        }
        const movementType = input.type === 'stock_in' ? StockMovementType.STOCK_IN : StockMovementType.STOCK_OUT
        const quantityChange = movementType === StockMovementType.STOCK_IN ? input.quantity : `-${input.quantity}`
        result = await this.recordDelta({
          tenantId,
          productId: input.productId,
          type: movementType,
          quantityChange,
          reason: input.reason,
          actor,
          idempotencyKey: input.idempotencyKey,
          session,
        })
      })
    } finally {
      await session.endSession()
    }
    if (!result) throw new ConflictException('Unable to record this stock movement.')
    return result
  }

  async reconcileCount(tenantId: Types.ObjectId, actor: InventoryActor, input: ReconcileInventoryProductCountInput) {
    const existing = await this.movements.findOne({ tenantId, idempotencyKey: input.idempotencyKey }).lean<StockMovementRecord>().exec()
    if (existing) return this.assertMatchingReconciliation(existing, input)

    const session = await this.connection.startSession()
    let result: StockMovementRecord | undefined
    try {
      await session.withTransaction(async () => {
        const retry = await this.movements.findOne({ tenantId, idempotencyKey: input.idempotencyKey }).session(session).lean<StockMovementRecord>().exec()
        if (retry) {
          result = this.assertMatchingReconciliation(retry, input)
          return
        }

        const product = await this.products.findOne({ _id: input.productId, tenantId }).session(session).lean<InventoryProductRecord>().exec()
        if (!product) throw new NotFoundException('Inventory product not found.')
        const quantityChange = decimal(input.stockCount).minus(decimal(product.stockCount)).toFixed()
        result = await this.recordDelta({
          tenantId,
          productId: input.productId,
          type: StockMovementType.RECONCILE_COUNT,
          quantityChange,
          reason: input.note,
          actor,
          idempotencyKey: input.idempotencyKey,
          session,
        })
      })
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error
      const winner = await this.movements.findOne({ tenantId, idempotencyKey: input.idempotencyKey }).lean<StockMovementRecord>().exec()
      if (!winner) throw new ConflictException('Unable to reconcile this stock count.')
      result = this.assertMatchingReconciliation(winner, input)
    } finally {
      await session.endSession()
    }
    if (!result) throw new ConflictException('Unable to reconcile this stock count.')
    return result
  }

  async recordOpening(
    product: InventoryProductRecord,
    actor: InventoryActor,
    idempotencyKey: string,
    session: ClientSession,
  ) {
    const [movement] = await this.movements.create([{
      tenantId: product.tenantId,
      productId: product._id,
      productName: product.name,
      unit: product.unit,
      type: StockMovementType.OPENING,
      quantityChange: product.stockCount,
      balanceBefore: decimal128('0'),
      balanceAfter: product.stockCount,
      actorId: actor.userId,
      actorName: actor.name,
      reason: 'Opening stock',
      idempotencyKey,
    }], { session })
    if (!movement) throw new ConflictException('Unable to record opening stock.')
    return movement.toObject<StockMovementRecord>()
  }

  async applyReportSales(
    tenantId: Types.ObjectId,
    reportId: Types.ObjectId,
    sales: ReportInventorySale[],
    actor: InventoryActor,
    session: ClientSession,
  ) {
    const ordered = [...sales].sort((left, right) => left.productId.toHexString().localeCompare(right.productId.toHexString()))
    for (const sale of ordered) {
      await this.recordDelta({
        tenantId,
        productId: sale.productId,
        type: StockMovementType.REPORT_SALE,
        quantityChange: decimal(sale.quantity).negated().toFixed(),
        actor,
        reportId,
        reason: 'Lubricant sale from submitted report',
        idempotencyKey: `report-sale:${reportId.toHexString()}:${sale.productId.toHexString()}`,
        session,
      })
    }
  }

  /**
   * Records only the per-product difference between a submitted report's previous and edited
   * lubricant sales. Products newly added by the edit get the regular report-sale movement so a
   * later revocation can reverse them like any other submitted sale.
   */
  async adjustReportSales(
    tenantId: Types.ObjectId,
    reportId: Types.ObjectId,
    previous: ReportInventorySale[],
    next: ReportInventorySale[],
    revision: number,
    actor: InventoryActor,
    session: ClientSession,
  ) {
    const quantities = (sales: ReportInventorySale[]) => {
      const totals = new Map<string, Decimal>()
      for (const sale of sales) {
        const key = sale.productId.toHexString()
        totals.set(key, (totals.get(key) ?? new Decimal(0)).plus(decimal(sale.quantity)))
      }
      return totals
    }
    const before = quantities(previous)
    const after = quantities(next)
    const productIds = [...new Set([...before.keys(), ...after.keys()])].sort()
    for (const productId of productIds) {
      const soldDelta = (after.get(productId) ?? new Decimal(0)).minus(before.get(productId) ?? new Decimal(0))
      if (soldDelta.isZero()) continue
      const saleKey = `report-sale:${reportId.toHexString()}:${productId}`
      const original = await this.movements.findOne({ tenantId, idempotencyKey: saleKey }).session(session).lean<StockMovementRecord>().exec()
      await this.recordDelta({
        tenantId,
        productId: new Types.ObjectId(productId),
        type: original ? StockMovementType.REPORT_ADJUSTMENT : StockMovementType.REPORT_SALE,
        quantityChange: soldDelta.negated().toFixed(),
        actor,
        reportId,
        originalMovementId: original?._id,
        reason: original ? 'Lubricant sale adjusted on submitted report edit' : 'Lubricant sale from submitted report',
        idempotencyKey: original ? `report-adjust:${reportId.toHexString()}:${revision}:${productId}` : saleKey,
        session,
      })
    }
  }

  async reverseReportSales(
    tenantId: Types.ObjectId,
    reportId: Types.ObjectId,
    sales: ReportInventorySale[],
    actor: InventoryActor,
    session: ClientSession,
  ) {
    const ordered = [...sales].sort((left, right) => left.productId.toHexString().localeCompare(right.productId.toHexString()))
    for (const sale of ordered) {
      const original = await this.movements.findOne({
        tenantId,
        idempotencyKey: `report-sale:${reportId.toHexString()}:${sale.productId.toHexString()}`,
      }).session(session).lean<StockMovementRecord>().exec()
      if (!original) throw new ConflictException('The report stock movement could not be reversed.')
      await this.recordDelta({
        tenantId,
        productId: sale.productId,
        type: StockMovementType.REPORT_REVERSAL,
        quantityChange: sale.quantity.toString(),
        actor,
        reportId,
        originalMovementId: original._id,
        reason: 'Lubricant sale reversed with report revocation',
        idempotencyKey: `report-reversal:${reportId.toHexString()}:${sale.productId.toHexString()}`,
        session,
      })
    }
  }

  async deleteForTenant(tenantId: Types.ObjectId, session: ClientSession) {
    const result = await this.movements.deleteMany({ tenantId }, { session })
    return result.deletedCount
  }

  private async recordDelta(input: {
    tenantId: Types.ObjectId
    productId: Types.ObjectId
    type: StockMovementType
    quantityChange: string
    reason?: string
    actor: InventoryActor
    reportId?: Types.ObjectId
    originalMovementId?: Types.ObjectId
    idempotencyKey: string
    session: ClientSession
  }): Promise<StockMovementRecord> {
    const existing = await this.movements.findOne({ tenantId: input.tenantId, idempotencyKey: input.idempotencyKey }).session(input.session).lean<StockMovementRecord>().exec()
    if (existing) return existing
    const product = await this.products.findOneAndUpdate(
      { _id: input.productId, tenantId: input.tenantId },
      { $inc: { stockCount: decimal128(input.quantityChange), revision: 1 } },
      { new: true, runValidators: true, session: input.session },
    ).lean<InventoryProductRecord>().exec()
    if (!product) throw new NotFoundException('Inventory product not found.')
    const balanceAfter = decimal(product.stockCount)
    const [movement] = await this.movements.create([{
      tenantId: input.tenantId,
      productId: product._id,
      productName: product.name,
      unit: product.unit,
      type: input.type,
      quantityChange: decimal128(input.quantityChange),
      balanceBefore: decimal128(balanceAfter.minus(input.quantityChange)),
      balanceAfter: product.stockCount,
      reason: input.reason,
      actorId: input.actor.userId,
      actorName: input.actor.name,
      reportId: input.reportId,
      originalMovementId: input.originalMovementId,
      idempotencyKey: input.idempotencyKey,
    }], { session: input.session })
    if (!movement) throw new ConflictException('Unable to record this stock movement.')
    return movement.toObject<StockMovementRecord>()
  }

  private assertMatchingManual(existing: StockMovementRecord, input: RecordStockMovementInput) {
    const expectedChange = input.type === StockMovementType.STOCK_IN ? input.quantity : `-${input.quantity}`
    if (
      !existing.productId.equals(input.productId) ||
      existing.type !== input.type ||
      !decimal(existing.quantityChange).equals(expectedChange) ||
      existing.reason !== input.reason
    ) throw new ConflictException('This idempotency key was already used for another stock movement.')
    return existing
  }

  private assertMatchingReconciliation(existing: StockMovementRecord, input: ReconcileInventoryProductCountInput) {
    if (
      !existing.productId.equals(input.productId) ||
      existing.type !== StockMovementType.RECONCILE_COUNT ||
      !decimal(existing.balanceAfter).equals(input.stockCount) ||
      existing.reason !== input.note
    ) throw new ConflictException('This idempotency key was already used for another stock movement.')
    return existing
  }

  private encodeCursor(movement: StockMovementRecord) {
    return Buffer.from(JSON.stringify({
      productId: movement.productId.toHexString(),
      movementId: movement._id.toHexString(),
      createdAt: movement.createdAt.toISOString(),
    })).toString('base64url')
  }

  private decodeCursor(cursor: string, productId: Types.ObjectId) {
    try {
      const payload = stockMovementCursorSchema.parse(
        JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown,
      )
      const cursorProductId = new Types.ObjectId(payload.productId)
      if (!cursorProductId.equals(productId)) throw new InvalidInputException('The stock movement cursor does not match this product.')
      return {
        createdAt: new Date(payload.createdAt),
        movementId: new Types.ObjectId(payload.movementId),
      }
    } catch (error) {
      if (error instanceof InvalidInputException) throw error
      throw new InvalidInputException('Invalid stock movement cursor.')
    }
  }
}

function isDuplicateKeyError(error: unknown): error is { code: number } {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
}
