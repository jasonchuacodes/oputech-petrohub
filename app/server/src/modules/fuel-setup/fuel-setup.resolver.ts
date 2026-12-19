import { UseGuards } from '@nestjs/common'
import { Args, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql'
import type { Types } from 'mongoose'
import type {
  FuelPriceHistoryEntry as GraphqlFuelPriceHistoryEntry,
  Mutation as GraphqlMutation,
  Query as GraphqlQuery,
} from '../../generated/graphql'
import { UsersService } from '../users/users.service'
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe'
import { AuthorizedTenant, AuthenticatedActor } from '../auth/auth.types'
import { CurrentActor } from '../auth/decorators/current-actor.decorator'
import { CurrentTenant } from '../auth/decorators/current-tenant.decorator'
import { RequireRoles, RolesGuard } from '../auth/guards/roles.guard'
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard'
import { AccessTokenGuard } from '../auth/session/guards/access-token.guard'
import { UserRole } from '../users/schemas/user.schema'
import {
  createFuelProductInputSchema,
  CreateFuelProductInput,
  cancelFuelPriceChangeInputSchema,
  CancelFuelPriceChangeInput,
  createPumpMeterInputSchema,
  CreatePumpMeterInput,
  deactivateFuelSetupInputSchema,
  DeactivateFuelSetupInput,
  updateFuelProductInputSchema,
  UpdateFuelProductInput,
  changeFuelPriceInputSchema,
  ChangeFuelPriceInput,
  updateFuelPriceChangeInputSchema,
  UpdateFuelPriceChangeInput,
  deleteFuelPriceChangeInputSchema,
  DeleteFuelPriceChangeInput,
  updatePumpMeterInputSchema,
  UpdatePumpMeterInput,
  createFuelTankInputSchema,
  CreateFuelTankInput,
  updateFuelTankInputSchema,
  UpdateFuelTankInput,
} from './fuel-setup.schemas'
import { FuelProductRecord, FuelProductWithPrice, FuelSetupService, FuelTankRecord, FuelTankWithCurrentReading, PumpMeterRecord, PumpMeterWithCurrentReading } from './fuel-setup.service'
import { ReportsService } from '../reports/reports.service'
import { DEFAULT_FUEL_PRODUCT_COLOR } from './schemas/fuel-product.schema'
import { localDateFor } from '../attendance/attendance-date'

const tenantGuards = [AccessTokenGuard, TenantAccessGuard]
const adminGuards = [...tenantGuards, RolesGuard]

@Resolver()
export class FuelSetupResolver {
  constructor(
    private readonly fuelSetup: FuelSetupService,
    private readonly reports: ReportsService,
  ) {}

  @Query('fuelSetup')
  @UseGuards(...tenantGuards)
  async list(@CurrentTenant() tenant: AuthorizedTenant): Promise<GraphqlQuery['fuelSetup']> {
    const setup = await this.fuelSetup.list(tenant.tenantId)
    return {
      products: setup.products.map((product) => this.product(product)),
      meters: setup.meters.map((meter) => this.meter(meter)),
      tanks: setup.tanks.map((tank) => this.tank(tank)),
    }
  }

  @Mutation('createFuelProduct')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async createProduct(
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(createFuelProductInputSchema)) input: CreateFuelProductInput,
  ): Promise<GraphqlMutation['createFuelProduct']> {
    return this.product(await this.fuelSetup.createProduct(tenant.tenantId, input))
  }

  @Mutation('updateFuelProduct')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async updateProduct(
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(updateFuelProductInputSchema)) input: UpdateFuelProductInput,
  ): Promise<GraphqlMutation['updateFuelProduct']> {
    return this.product(await this.fuelSetup.updateProduct(tenant.tenantId, input))
  }

  @Mutation('changeFuelPrice')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async changePrice(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(changeFuelPriceInputSchema)) input: ChangeFuelPriceInput,
  ): Promise<GraphqlMutation['changeFuelPrice']> {
    const product = await this.reports.changeFuelPrice(
      { tenantId: tenant.tenantId, timezone: tenant.tenant.timezone },
      actor.userId,
      input,
    )
    return this.product(product)
  }

  @Mutation('cancelFuelPriceChange')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async cancelPriceChange(
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(cancelFuelPriceChangeInputSchema)) input: CancelFuelPriceChangeInput,
  ): Promise<GraphqlMutation['cancelFuelPriceChange']> {
    const product = await this.reports.cancelFuelPriceChange(tenant.tenantId, input)
    return this.product(product)
  }

  @Mutation('updateFuelPriceChange')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async updatePriceChange(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(updateFuelPriceChangeInputSchema)) input: UpdateFuelPriceChangeInput,
  ): Promise<GraphqlMutation['updateFuelPriceChange']> {
    const product = await this.reports.updateFuelPriceChange(
      { tenantId: tenant.tenantId, timezone: tenant.tenant.timezone },
      actor.userId,
      input,
    )
    return this.product(product)
  }

  @Mutation('deleteFuelPriceChange')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async deletePriceChange(
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(deleteFuelPriceChangeInputSchema)) input: DeleteFuelPriceChangeInput,
  ): Promise<GraphqlMutation['deleteFuelPriceChange']> {
    return this.product(await this.reports.deleteFuelPriceChange(tenant.tenantId, input))
  }

  @Mutation('deactivateFuelProduct')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async deactivateProduct(
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(deactivateFuelSetupInputSchema)) input: DeactivateFuelSetupInput,
  ): Promise<GraphqlMutation['deactivateFuelProduct']> {
    return this.product(await this.fuelSetup.deactivateProduct(tenant.tenantId, input))
  }

  @Mutation('createPumpMeter')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async createMeter(
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(createPumpMeterInputSchema)) input: CreatePumpMeterInput,
  ): Promise<GraphqlMutation['createPumpMeter']> {
    const meter = await this.fuelSetup.createMeter(tenant.tenantId, input)
    return this.meter(meter, await this.fuelSetup.currentReading(tenant.tenantId, meter))
  }

  @Mutation('updatePumpMeter')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async updateMeter(
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(updatePumpMeterInputSchema)) input: UpdatePumpMeterInput,
  ): Promise<GraphqlMutation['updatePumpMeter']> {
    const updated = await this.fuelSetup.updateMeter(tenant.tenantId, input)
    return this.meter(updated.meter, updated.currentReading)
  }

  @Mutation('deactivatePumpMeter')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async deactivateMeter(
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(deactivateFuelSetupInputSchema)) input: DeactivateFuelSetupInput,
  ): Promise<GraphqlMutation['deactivatePumpMeter']> {
    const meter = await this.fuelSetup.deactivateMeter(tenant.tenantId, input)
    return this.meter(meter, await this.fuelSetup.currentReading(tenant.tenantId, meter))
  }

  @Mutation('createFuelTank')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async createTank(
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(createFuelTankInputSchema)) input: CreateFuelTankInput,
  ): Promise<GraphqlMutation['createFuelTank']> {
    return this.tank(await this.fuelSetup.createTank(tenant.tenantId, input))
  }

  @Mutation('updateFuelTank')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async updateTank(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(updateFuelTankInputSchema)) input: UpdateFuelTankInput,
  ): Promise<GraphqlMutation['updateFuelTank']> {
    return this.tank(await this.fuelSetup.updateTank(
      tenant.tenantId,
      { userId: actor.userId, name: actor.user.fullName || actor.user.username },
      localDateFor(tenant.tenant.timezone),
      input,
    ))
  }

  @Mutation('deactivateFuelTank')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async deactivateTank(
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(deactivateFuelSetupInputSchema)) input: DeactivateFuelSetupInput,
  ): Promise<GraphqlMutation['deactivateFuelTank']> {
    return this.tank(await this.fuelSetup.deactivateTank(tenant.tenantId, input))
  }

  @Mutation('activateFuelTank')
  @UseGuards(...adminGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  async activateTank(
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(deactivateFuelSetupInputSchema)) input: DeactivateFuelSetupInput,
  ): Promise<GraphqlMutation['activateFuelTank']> {
    return this.tank(await this.fuelSetup.activateTank(tenant.tenantId, input))
  }

  private product(product: FuelProductRecord | FuelProductWithPrice) {
    return {
      id: product._id,
      name: product.name,
      color: product.color ?? DEFAULT_FUEL_PRODUCT_COLOR,
      unitPrice: product.unitPrice.toString(),
      status: product.status,
      revision: product.revision,
      nextPriceChange: 'nextPriceChange' in product && product.nextPriceChange
        ? {
            unitPrice: product.nextPriceChange.unitPrice.toString(),
            effectiveDate: product.nextPriceChange.effectiveDate,
            effectiveHour: product.nextPriceChange.effectiveHour,
            effectiveAt: product.nextPriceChange.effectiveAt.toISOString(),
          }
        : null,
      // Resolved lazily by FuelProductResolver.priceHistory; present to satisfy the generated type.
      priceHistory: [],
    }
  }

  private meter(meter: PumpMeterRecord | PumpMeterWithCurrentReading, currentReading = 'currentReading' in meter ? meter.currentReading : meter.initialReading) {
    return { id: meter._id, label: meter.label, productId: meter.productId, initialReading: meter.initialReading.toString(), currentReading: currentReading.toString(), status: meter.status, revision: meter.revision }
  }

  private tank(tank: FuelTankRecord | FuelTankWithCurrentReading) {
    return {
      id: tank._id,
      label: tank.label,
      productId: tank.productId,
      currentReading: 'currentReading' in tank ? tank.currentReading?.toString() : null,
      lastReadingDate: 'lastReadingDate' in tank ? tank.lastReadingDate : null,
      status: tank.status,
      revision: tank.revision,
    }
  }
}

@Resolver('FuelProduct')
export class FuelProductResolver {
  constructor(
    private readonly fuelSetup: FuelSetupService,
    private readonly users: UsersService,
  ) {}

  @ResolveField('priceHistory')
  @UseGuards(...tenantGuards)
  async priceHistory(
    @CurrentTenant() tenant: AuthorizedTenant,
    @Parent() product: { id: Types.ObjectId },
  ): Promise<GraphqlFuelPriceHistoryEntry[]> {
    const history = await this.fuelSetup.listPriceHistory(tenant.tenantId, product.id)
    const names = await this.users.findNamesByIds(
      history.flatMap((entry) => entry.updatedById ? [entry.recordedById, entry.updatedById] : [entry.recordedById]),
    )
    const now = Date.now()
    return history.map((entry) => ({
      id: entry._id,
      productId: entry.productId,
      unitPrice: entry.unitPrice.toString(),
      effectiveDate: entry.effectiveDate,
      effectiveHour: entry.effectiveHour,
      effectiveAt: entry.effectiveAt.toISOString(),
      revision: entry.revision ?? 0,
      status: entry.effectiveAt.getTime() <= now ? 'applied' : 'scheduled',
      recordedById: entry.recordedById,
      recordedByName: names.get(entry.recordedById.toHexString()) ?? 'Unknown user',
      updatedById: entry.updatedById ?? null,
      updatedByName: entry.updatedById ? names.get(entry.updatedById.toHexString()) ?? 'Unknown user' : null,
      createdAt: entry.createdAt.toISOString(),
      updatedAt: entry.updatedAt.toISOString(),
    }))
  }
}
