import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import { CurrentDevice } from "../devices/current-device.decorator";
import { type AuthenticatedDevice, DeviceTokenGuard } from "../devices/device-token.guard";
import { type SyncRequest, syncRequestSchema, type SyncResponse } from "./sync.schemas";
import { SyncService } from "./sync.service";

@ApiTags("Sync")
@ApiBearerAuth("DeviceTokenAuth")
@UseGuards(DeviceTokenGuard)
@Controller("sync")
export class SyncController {
  constructor(private readonly syncService: SyncService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Bidirectional device sync (upload sessions/alerts and pull updated config + cross-device usage)",
  })
  @ApiOkResponse({
    description: "Batch accepted idempotently; returns updated config if config_version changed",
  })
  @ApiBadRequestResponse({ description: "Validation or schema error" })
  @ApiUnauthorizedResponse({ description: "Missing, invalid, or revoked device token" })
  async sync(
    @CurrentDevice() device: AuthenticatedDevice,
    @Body(new ZodValidationPipe(syncRequestSchema)) body: SyncRequest,
  ): Promise<SyncResponse> {
    return this.syncService.sync(device, body);
  }
}
