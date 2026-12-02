import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { DeviceTokenGuard } from "./device-token.guard";
import { DevicesController } from "./devices.controller";
import { DevicesService } from "./devices.service";

@Module({
  imports: [AuthModule],
  controllers: [DevicesController],
  providers: [DevicesService, DeviceTokenGuard],
  exports: [DevicesService, DeviceTokenGuard],
})
export class DevicesModule {}
