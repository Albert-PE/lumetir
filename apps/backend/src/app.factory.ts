import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { Logger } from "nestjs-pino";
import type { AppEnv } from "./config/env.schema";

export const JSON_BODY_LIMIT = "1mb";

export function configureApp(app: INestApplication, env: AppEnv): void {
  const logger = app.get(Logger, { strict: false });
  if (logger) {
    app.useLogger(logger);
  }

  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({
    origin: env.CORS_ORIGINS,
    credentials: true,
  });

  const expressApp = app as Partial<NestExpressApplication>;
  if (typeof expressApp.useBodyParser === "function") {
    expressApp.useBodyParser("json", { limit: JSON_BODY_LIMIT, inflate: true });
  }

  app.setGlobalPrefix("api/v1");
  app.enableShutdownHooks();

  if (env.NODE_ENV !== "production") {
    const swaggerConfig = new DocumentBuilder()
      .setTitle("Lumetir API")
      .setDescription(
        "Open-source, cross-platform, multi-user screen-time and active time-management API",
      )
      .setVersion("0.1.0")
      .setLicense("GNU AGPLv3", "https://www.gnu.org/licenses/agpl-3.0.en.html")
      .addBearerAuth({ type: "http", scheme: "bearer", bearerFormat: "JWT" }, "BearerAuth")
      .addBearerAuth({ type: "http", scheme: "bearer" }, "DeviceTokenAuth")
      .addCookieAuth("lumetir_refresh_token", { type: "apiKey", in: "cookie" }, "RefreshCookieAuth")
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup("api/docs", app, document);
  }
}
