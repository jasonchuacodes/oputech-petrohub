import { UseGuards } from '@nestjs/common'
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql'
import { Types } from 'mongoose'
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe'
import type { Mutation as GraphqlMutation, Query as GraphqlQuery } from '../../generated/graphql'
import { AuthorizedTenant, AuthenticatedActor } from '../auth/auth.types'
import { CurrentActor } from '../auth/decorators/current-actor.decorator'
import { CurrentTenant } from '../auth/decorators/current-tenant.decorator'
import { RequireRoles, RolesGuard } from '../auth/guards/roles.guard'
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard'
import { AccessTokenGuard } from '../auth/session/guards/access-token.guard'
import { UserRole } from '../users/schemas/user.schema'
import {
  createDeliveryInputSchema,
  CreateDeliveryInput,
  createTankReadingInputSchema,
  CreateTankReadingInput,
  deleteDeliveryInputSchema,
  DeleteDeliveryInput,
  deleteTankReadingInputSchema,
  DeleteTankReadingInput,
  tankReadingRecordsInputSchema,
  TankReadingRecordsInput,
  updateDeliveryInputSchema,
  UpdateDeliveryInput,
  updateTankReadingInputSchema,
  UpdateTankReadingInput,
} from './tank-reading-record.schemas'
import { TankReadingRecordEntity, TankReadingRecordService } from './tank-reading-record.service'
import { TankReadingKind } from './schemas/tank-reading-record.schema'

const tenantGuards = [AccessTokenGuard, TenantAccessGuard]
const writeGuards = [...tenantGuards, RolesGuard]

@Resolver()
export class TankReadingRecordResolver {
  constructor(private readonly records: TankReadingRecordService) {}

  @Query('tankReadingRecords')
  @UseGuards(...tenantGuards)
  async list(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(tankReadingRecordsInputSchema)) input: TankReadingRecordsInput,
  ): Promise<GraphqlQuery['tankReadingRecords']> {
    const page = await this.records.list(tenant.tenantId, input)
    return {
      items: page.items.map((item) => this.record(item, this.canManage(item, actor.userId, tenant.role))),
      totalCount: page.totalCount,
    }
  }

  @Mutation('createDelivery')
  @UseGuards(...writeGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.MEMBER)
  async createDelivery(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(createDeliveryInputSchema)) input: CreateDeliveryInput,
  ): Promise<GraphqlMutation['createDelivery']> {
    return this.record(await this.records.createDelivery(tenant.tenantId, this.actor(actor, tenant.role), input), true)
  }

  @Mutation('updateDelivery')
  @UseGuards(...writeGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.MEMBER)
  async updateDelivery(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(updateDeliveryInputSchema)) input: UpdateDeliveryInput,
  ): Promise<GraphqlMutation['updateDelivery']> {
    return this.record(await this.records.updateDelivery(tenant.tenantId, this.actor(actor, tenant.role), input), true)
  }

  @Mutation('deleteDelivery')
  @UseGuards(...writeGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.MEMBER)
  async deleteDelivery(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(deleteDeliveryInputSchema)) input: DeleteDeliveryInput,
  ): Promise<GraphqlMutation['deleteDelivery']> {
    return this.record(await this.records.deleteDelivery(tenant.tenantId, this.actor(actor, tenant.role), input), true)
  }

  @Mutation('createTankReading')
  @UseGuards(...writeGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.MEMBER)
  async createTankReading(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(createTankReadingInputSchema)) input: CreateTankReadingInput,
  ): Promise<GraphqlMutation['createTankReading']> {
    return this.record(await this.records.createTankReading(tenant.tenantId, this.actor(actor, tenant.role), input), true)
  }

  @Mutation('updateTankReading')
  @UseGuards(...writeGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.MEMBER)
  async updateTankReading(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(updateTankReadingInputSchema)) input: UpdateTankReadingInput,
  ): Promise<GraphqlMutation['updateTankReading']> {
    return this.record(await this.records.updateTankReading(tenant.tenantId, this.actor(actor, tenant.role), input), true)
  }

  @Mutation('deleteTankReading')
  @UseGuards(...writeGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN, UserRole.MEMBER)
  async deleteTankReading(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(deleteTankReadingInputSchema)) input: DeleteTankReadingInput,
  ): Promise<GraphqlMutation['deleteTankReading']> {
    return this.record(await this.records.deleteTankReading(tenant.tenantId, this.actor(actor, tenant.role), input), true)
  }

  private actor(actor: AuthenticatedActor, role: UserRole) {
    return { userId: actor.userId, name: actor.user.fullName || actor.user.username, role }
  }

  private record(record: TankReadingRecordEntity, canManage: boolean) {
    return {
      id: record._id,
      kind: record.kind ?? TankReadingKind.DELIVERY,
      canManage,
      readingDate: record.readingDate,
      lines: record.lines.map((line) => ({ ...line, quantity: line.quantity.toString() })),
      tankReadings: record.tankReadings.map((reading) => ({
        ...reading,
        beforeReading: reading.beforeReading?.toString(),
        afterReading: reading.afterReading.toString(),
      })),
      notes: record.notes,
      createdByName: record.createdByName,
      updatedByName: record.updatedByName,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
      revision: record.revision,
    }
  }

  private canManage(record: TankReadingRecordEntity, userId: Types.ObjectId, role: UserRole) {
    return role === UserRole.ADMIN || role === UserRole.SUPERADMIN || record.createdById.equals(userId)
  }
}
