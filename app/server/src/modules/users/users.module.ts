import { Module } from '@nestjs/common'
import { MongooseModule } from '@nestjs/mongoose'
import { Session, SessionSchema } from '../auth/schemas/session.schema'
import { Tenant, TenantSchema } from '../tenants/schemas/tenant.schema'
import { TenantAccessModule } from '../tenant-access/tenant-access.module'
import { User, UserSchema } from './schemas/user.schema'
import { UsersService } from './users.service'
import { AttendanceModule } from '../attendance/attendance.module'

@Module({
  imports: [
    AttendanceModule,
    TenantAccessModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Session.name, schema: SessionSchema },
      { name: Tenant.name, schema: TenantSchema },
    ]),
  ],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
