import { Module } from '@nestjs/common'
import { MongooseModule } from '@nestjs/mongoose'
import { MeterHead, MeterHeadSchema } from '../disposals/schemas/meter-head.schema'
import { FuelSetupService } from './fuel-setup.service'
import { FuelProduct, FuelProductSchema } from './schemas/fuel-product.schema'
import { FuelPriceChange, FuelPriceChangeSchema, FuelPriceState, FuelPriceStateSchema } from './schemas/fuel-price-change.schema'
import { PumpMeter, PumpMeterSchema } from './schemas/pump-meter.schema'
import { FuelTank, FuelTankSchema } from './schemas/fuel-tank.schema'
import { TankReadingRecord, TankReadingRecordSchema } from './schemas/tank-reading-record.schema'
import { TankReadingRecordService } from './tank-reading-record.service'

@Module({
  imports: [MongooseModule.forFeature([
    { name: FuelProduct.name, schema: FuelProductSchema },
    { name: FuelPriceChange.name, schema: FuelPriceChangeSchema },
    { name: FuelPriceState.name, schema: FuelPriceStateSchema },
    { name: PumpMeter.name, schema: PumpMeterSchema },
    { name: FuelTank.name, schema: FuelTankSchema },
    { name: TankReadingRecord.name, schema: TankReadingRecordSchema },
    { name: MeterHead.name, schema: MeterHeadSchema },
  ])],
  providers: [FuelSetupService, TankReadingRecordService],
  exports: [FuelSetupService, TankReadingRecordService],
})
export class FuelSetupModule {}
