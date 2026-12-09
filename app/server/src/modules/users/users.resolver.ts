import { UseGuards } from '@nestjs/common'
import { Args, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql'
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe'
import { AuthenticatedActor, AuthorizedTenant } from '../auth/auth.types'
import { CurrentActor } from '../auth/decorators/current-actor.decorator'
import { CurrentTenant } from '../auth/decorators/current-tenant.decorator'
import { RequireRoles, RolesGuard } from '../auth/guards/roles.guard'
import { TenantAccessGuard } from '../auth/guards/tenant-access.guard'
import { SuperadminGuard } from '../auth/guards/superadmin.guard'
import { AccessTokenGuard } from '../auth/session/guards/access-token.guard'
import { UserRole } from './schemas/user.schema'
import {
  adminTenantAccessInputSchema,
  AdminTenantAccessInput,
  adminTenantAssignmentInputSchema,
  AdminTenantAssignmentInput,
  createUserInputSchema,
  setAdminTenantsInputSchema,
  SetAdminTenantsInput,
  CreateUserInput,
  deactivateUserInputSchema,
  DeactivateUserInput,
  deleteUserInputSchema,
  DeleteUserInput,
  resetUserPasswordInputSchema,
  ResetUserPasswordInput,
  updateUserInputSchema,
  UpdateUserInput,
  updateMyProfileInputSchema,
  UpdateMyProfileInput,
  usersInputSchema,
  UsersInput,
  userDetailsInputSchema,
  UserDetailsInput,
} from './users.schemas'
import { UserRecord, UsersService } from './users.service'

const userManagementGuards = [AccessTokenGuard, TenantAccessGuard, RolesGuard]

@Resolver('User')
export class UsersResolver {
  constructor(private readonly usersService: UsersService) {}

  @Query('users')
  @UseGuards(...userManagementGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  users(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(usersInputSchema)) input: UsersInput,
  ): ReturnType<UsersService['listUsers']> {
    return this.usersService.listUsers(this.toActor(actor), this.toScope(tenant), input)
  }

  @Query('userDetails')
  @UseGuards(...userManagementGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  userDetails(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(userDetailsInputSchema)) input: UserDetailsInput,
  ): ReturnType<UsersService['getUserDetails']> {
    return this.usersService.getUserDetails(this.toActor(actor), this.toScope(tenant), input)
  }

  @Query('adminTenantAccess')
  @UseGuards(AccessTokenGuard, SuperadminGuard)
  adminTenantAccess(
    @CurrentActor() actor: AuthenticatedActor,
    @Args('input', new ZodValidationPipe(adminTenantAccessInputSchema))
    input: AdminTenantAccessInput,
  ) {
    return this.usersService.listAdminTenantAccess(this.toActor(actor), input)
  }

  @Mutation('assignAdminToTenant')
  @UseGuards(AccessTokenGuard, SuperadminGuard)
  assignAdminToTenant(
    @CurrentActor() actor: AuthenticatedActor,
    @Args('input', new ZodValidationPipe(adminTenantAssignmentInputSchema))
    input: AdminTenantAssignmentInput,
  ) {
    return this.usersService.assignAdminToTenant(this.toActor(actor), input)
  }

  @Mutation('setAdminTenants')
  @UseGuards(AccessTokenGuard, SuperadminGuard)
  setAdminTenants(
    @CurrentActor() actor: AuthenticatedActor,
    @Args('input', new ZodValidationPipe(setAdminTenantsInputSchema)) input: SetAdminTenantsInput,
  ) {
    return this.usersService.setAdminTenants(this.toActor(actor), input)
  }

  @Mutation('revokeAdminFromTenant')
  @UseGuards(AccessTokenGuard, SuperadminGuard)
  revokeAdminFromTenant(
    @CurrentActor() actor: AuthenticatedActor,
    @Args('input', new ZodValidationPipe(adminTenantAssignmentInputSchema))
    input: AdminTenantAssignmentInput,
  ) {
    return this.usersService.revokeAdminFromTenant(this.toActor(actor), input)
  }

  @Query('myProfile')
  @UseGuards(AccessTokenGuard)
  myProfile(
    @CurrentActor() actor: AuthenticatedActor,
  ): ReturnType<UsersService['getMyProfile']> {
    return this.usersService.getMyProfile(actor.userId)
  }

  @Query('tenantMembers')
  @UseGuards(AccessTokenGuard, TenantAccessGuard)
  tenantMembers(
    @CurrentTenant() tenant: AuthorizedTenant,
  ): ReturnType<UsersService['listTenantMembers']> {
    return this.usersService.listTenantMembers(this.toScope(tenant))
  }

  @Mutation('deactivateUser')
  @UseGuards(...userManagementGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  deactivateUser(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(deactivateUserInputSchema)) input: DeactivateUserInput,
  ) {
    return this.usersService.deactivateUser(this.toActor(actor), this.toScope(tenant), input)
  }

  @Mutation('createUser')
  @UseGuards(...userManagementGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  createUser(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(createUserInputSchema)) input: CreateUserInput,
  ) {
    return this.usersService.provisionUser(this.toActor(actor), this.toScope(tenant), input)
  }

  @Mutation('updateUser')
  @UseGuards(...userManagementGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  updateUser(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(updateUserInputSchema)) input: UpdateUserInput,
  ) {
    return this.usersService.updateUser(this.toActor(actor), this.toScope(tenant), input)
  }

  @Mutation('resetUserPassword')
  @UseGuards(...userManagementGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  resetUserPassword(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(resetUserPasswordInputSchema))
    input: ResetUserPasswordInput,
  ) {
    return this.usersService.resetUserPassword(
      this.toActor(actor),
      this.toScope(tenant),
      input,
    )
  }

  @Mutation('updateMyProfile')
  @UseGuards(AccessTokenGuard)
  updateMyProfile(
    @CurrentActor() actor: AuthenticatedActor,
    @Args('input', new ZodValidationPipe(updateMyProfileInputSchema)) input: UpdateMyProfileInput,
  ) {
    return this.usersService.updateMyProfile(actor.userId, input)
  }

  @Mutation('deleteUser')
  @UseGuards(...userManagementGuards)
  @RequireRoles(UserRole.SUPERADMIN, UserRole.ADMIN)
  deleteUser(
    @CurrentActor() actor: AuthenticatedActor,
    @CurrentTenant() tenant: AuthorizedTenant,
    @Args('input', new ZodValidationPipe(deleteUserInputSchema)) input: DeleteUserInput,
  ): Promise<boolean> {
    return this.usersService.deleteUser(this.toActor(actor), this.toScope(tenant), input)
  }

  @ResolveField('id')
  id(@Parent() user: UserRecord) {
    return user._id
  }

  @ResolveField('fullName')
  fullName(@Parent() user: UserRecord): string {
    return this.usersService.getFullName(user)
  }

  private toScope(tenant: AuthorizedTenant) {
    return {
      accountHolderId: tenant.tenant.accountHolderId,
      tenantId: tenant.tenantId,
      timezone: tenant.tenant.timezone,
    }
  }

  private toActor(actor: AuthenticatedActor) {
    return { userId: actor.userId, role: actor.user.role, displayName: actor.user.fullName }
  }
}
