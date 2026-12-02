import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import type { Request } from "express";
import { extractBearerToken } from "../common/utils/bearer";
import { APP_ENV } from "../config/env.module";
import type { AppEnv } from "../config/env.schema";
import { ACCESS_TOKEN_TYPE } from "./auth.constants";

export interface AuthenticatedUser {
  userId: string;
  email: string;
}

export interface AccessTokenPayload {
  sub: string;
  email: string;
  type: typeof ACCESS_TOKEN_TYPE;
  jti: string;
  iat?: number;
  exp?: number;
}

export interface RequestWithUser extends Request {
  user?: AuthenticatedUser;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      throw new UnauthorizedException("Missing or malformed Bearer access token");
    }

    try {
      const payload = await this.jwtService.verifyAsync<AccessTokenPayload>(token, {
        secret: this.env.JWT_ACCESS_SECRET,
        algorithms: ["HS256"],
      });

      if (
        payload.type !== ACCESS_TOKEN_TYPE ||
        typeof payload.sub !== "string" ||
        payload.sub.length === 0 ||
        typeof payload.email !== "string"
      ) {
        throw new UnauthorizedException("Invalid access token payload");
      }

      request.user = {
        userId: payload.sub,
        email: payload.email,
      };
      return true;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException("Invalid or expired access token");
    }
  }
}
