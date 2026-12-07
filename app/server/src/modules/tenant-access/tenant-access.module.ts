import { Module } from '@nestjs/common'
import { MongooseModule } from '@nestjs/mongoose'
import { TenantAccess, TenantAccessSchema } from './schemas/tenant-access.schema'
import { TenantAccessService } from './tenant-access.service'

@Module({
  imports: [MongooseModule.forFeature([{ name: TenantAccess.name, schema: TenantAccessSchema }])],
  providers: [TenantAccessService],
  exports: [TenantAccessService],
})
export class TenantAccessModule {}
