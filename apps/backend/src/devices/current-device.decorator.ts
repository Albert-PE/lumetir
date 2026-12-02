import { createParamDecorator, type ExecutionContext, UnauthorizedException } from "@nestjs/common";
import type { AuthenticatedDevice, RequestWithDevice } from "./device-token.guard";

export const CurrentDevice = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedDevice => {
    const request = ctx.switchToHttp().getRequest<RequestWithDevice>();
    if (!request.device) {
      throw new UnauthorizedException("Authenticated device context is missing");
    }
    return request.device;
  },
);
