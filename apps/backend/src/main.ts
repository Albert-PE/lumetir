import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Logger } from "nestjs-pino";
import { configureApp } from "./app.factory";
import { AppModule } from "./app.module";
import { APP_ENV } from "./config/env.module";
import type { AppEnv } from "./config/env.schema";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule.forRoot(), {
    bufferLogs: true,
  });

  const env = app.get<AppEnv>(APP_ENV);
  configureApp(app, env);

  await app.listen(env.API_PORT, env.API_HOST);

  const logger = app.get(Logger);
  logger.log(`Lumetir backend listening on http://${env.API_HOST}:${env.API_PORT}/api/v1`);
}

bootstrap().catch((error: unknown) => {
  console.error("Failed to start Lumetir backend:", error);
  process.exit(1);
});
