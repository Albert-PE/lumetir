import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { parseDurationToSeconds } from "../common/utils/duration";
import { APP_ENV } from "../config/env.module";
import type { AppEnv } from "../config/env.schema";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { JwtAuthGuard } from "./jwt-auth.guard";
import { PasswordService } from "./password.service";

@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [APP_ENV],
      useFactory: (env: AppEnv) => ({
        secret: env.JWT_ACCESS_SECRET,
        signOptions: {
          algorithm: "HS256",
          expiresIn: parseDurationToSeconds(env.JWT_ACCESS_TTL),
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [PasswordService, AuthService, JwtAuthGuard],
  exports: [AuthService, JwtAuthGuard, JwtModule],
})
export class AuthModule {}
