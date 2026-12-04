import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { CookieOptions, Request, Response } from "express";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import { APP_ENV } from "../config/env.module";
import type { AppEnv } from "../config/env.schema";
import { REFRESH_COOKIE_NAME, REFRESH_COOKIE_PATH } from "./auth.constants";
import {
  type AuthResponse,
  type LoginRequest,
  loginRequestSchema,
  type RegisterRequest,
  registerRequestSchema,
  type UserProfileResponse,
} from "./auth.schemas";
import { AuthService } from "./auth.service";
import { CurrentUser } from "./current-user.decorator";
import { type AuthenticatedUser, JwtAuthGuard } from "./jwt-auth.guard";

@ApiTags("Auth")
@Controller("auth")
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  @Post("register")
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: "Register a new user account" })
  @ApiCreatedResponse({
    description: "Account created; sets HttpOnly refresh cookie and returns access token",
  })
  @ApiBadRequestResponse({ description: "Validation or schema error" })
  @ApiConflictResponse({ description: "Email is already registered" })
  async register(
    @Body(new ZodValidationPipe(registerRequestSchema)) body: RegisterRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResponse> {
    const result = await this.authService.register(body);
    this.setRefreshCookie(res, result.refreshToken, result.refreshTokenMaxAgeMs);
    return result.response;
  }

  @Post("login")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: "Authenticate with email and password" })
  @ApiOkResponse({
    description: "Authenticated; sets HttpOnly refresh cookie and returns access token",
  })
  @ApiBadRequestResponse({ description: "Validation or schema error" })
  @ApiUnauthorizedResponse({ description: "Invalid credentials" })
  async login(
    @Body(new ZodValidationPipe(loginRequestSchema)) body: LoginRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResponse> {
    const result = await this.authService.login(body);
    this.setRefreshCookie(res, result.refreshToken, result.refreshTokenMaxAgeMs);
    return result.response;
  }

  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiCookieAuth("RefreshCookieAuth")
  @ApiOperation({ summary: "Rotate refresh cookie and issue a fresh short-lived access token" })
  @ApiOkResponse({ description: "Fresh access token issued and refresh cookie rotated" })
  @ApiUnauthorizedResponse({ description: "Missing, invalid, expired, or revoked refresh token" })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResponse> {
    const rawRefreshToken = this.extractRefreshCookie(req);
    try {
      const result = await this.authService.refresh(rawRefreshToken);
      this.setRefreshCookie(res, result.refreshToken, result.refreshTokenMaxAgeMs);
      return result.response;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        this.clearRefreshCookie(res);
      }
      throw error;
    }
  }

  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiCookieAuth("RefreshCookieAuth")
  @ApiOperation({ summary: "Revoke current refresh token and clear HttpOnly cookie" })
  @ApiNoContentResponse({ description: "Logged out" })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const rawRefreshToken = this.extractRefreshCookie(req);
    await this.authService.logout(rawRefreshToken);
    this.clearRefreshCookie(res);
  }

  @Get("me")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth("BearerAuth")
  @ApiOperation({ summary: "Get authenticated user profile" })
  @ApiOkResponse({ description: "Authenticated user details" })
  @ApiUnauthorizedResponse({ description: "Missing, invalid, or expired access token" })
  async me(@CurrentUser() user: AuthenticatedUser): Promise<UserProfileResponse> {
    return this.authService.getProfile(user.userId);
  }

  private extractRefreshCookie(req: Request): string | undefined {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const raw = cookies?.[REFRESH_COOKIE_NAME];
    return typeof raw === "string" ? raw : undefined;
  }

  private getBaseCookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.env.COOKIE_SECURE,
      sameSite: this.env.COOKIE_SAME_SITE,
      path: REFRESH_COOKIE_PATH,
    };
  }

  private setRefreshCookie(res: Response, token: string, maxAgeMs: number): void {
    res.cookie(REFRESH_COOKIE_NAME, token, {
      ...this.getBaseCookieOptions(),
      maxAge: maxAgeMs,
    });
  }

  private clearRefreshCookie(res: Response): void {
    res.clearCookie(REFRESH_COOKIE_NAME, this.getBaseCookieOptions());
  }
}
