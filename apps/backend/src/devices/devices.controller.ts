import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { CurrentUser } from "../auth/current-user.decorator";
import { type AuthenticatedUser, JwtAuthGuard } from "../auth/jwt-auth.guard";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import {
  type CreateDeviceRequest,
  createDeviceRequestSchema,
  type CreateDeviceResponse,
  deviceIdParamSchema,
  type DeviceResponse,
  type UpdateDeviceRequest,
  updateDeviceRequestSchema,
} from "./devices.schemas";
import { DevicesService } from "./devices.service";

@ApiTags("Devices")
@ApiBearerAuth("BearerAuth")
@UseGuards(JwtAuthGuard)
@Controller("devices")
export class DevicesController {
  constructor(private readonly devicesService: DevicesService) {}

  @Get()
  @ApiOperation({ summary: "List user devices and sync status" })
  @ApiOkResponse({ description: "List of devices owned by the authenticated user" })
  @ApiUnauthorizedResponse({ description: "Missing, invalid, or expired access token" })
  async listDevices(@CurrentUser() user: AuthenticatedUser): Promise<DeviceResponse[]> {
    return this.devicesService.listDevices(user.userId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "Register a new device and mint a one-time Device API Token" })
  @ApiCreatedResponse({
    description: "Device registered; api_token is returned once and never retrievable again",
  })
  @ApiBadRequestResponse({ description: "Validation or schema error" })
  @ApiUnauthorizedResponse({ description: "Missing, invalid, or expired access token" })
  async createDevice(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createDeviceRequestSchema)) body: CreateDeviceRequest,
  ): Promise<CreateDeviceResponse> {
    return this.devicesService.createDevice(user.userId, body);
  }

  @Patch(":deviceId")
  @ApiOperation({ summary: "Rename a device or configure per-device AFK threshold override" })
  @ApiOkResponse({ description: "Device updated" })
  @ApiBadRequestResponse({ description: "Validation or schema error" })
  @ApiNotFoundResponse({ description: "Device not found or not owned by authenticated user" })
  @ApiUnauthorizedResponse({ description: "Missing, invalid, or expired access token" })
  async updateDevice(
    @CurrentUser() user: AuthenticatedUser,
    @Param("deviceId", new ZodValidationPipe(deviceIdParamSchema)) deviceId: string,
    @Body(new ZodValidationPipe(updateDeviceRequestSchema)) body: UpdateDeviceRequest,
  ): Promise<DeviceResponse> {
    return this.devicesService.updateDevice(user.userId, deviceId, body);
  }

  @Delete(":deviceId")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Revoke a device API token immediately" })
  @ApiNoContentResponse({ description: "Device revoked" })
  @ApiBadRequestResponse({ description: "Validation or schema error" })
  @ApiNotFoundResponse({ description: "Device not found or not owned by authenticated user" })
  @ApiUnauthorizedResponse({ description: "Missing, invalid, or expired access token" })
  async revokeDevice(
    @CurrentUser() user: AuthenticatedUser,
    @Param("deviceId", new ZodValidationPipe(deviceIdParamSchema)) deviceId: string,
  ): Promise<void> {
    await this.devicesService.revokeDevice(user.userId, deviceId);
  }
}
