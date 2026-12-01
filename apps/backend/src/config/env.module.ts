import { type DynamicModule, Global, Module } from "@nestjs/common";
import { type AppEnv, parseEnv } from "./env.schema";
import { loadDotEnvIfPresent } from "./load-dotenv";

export const APP_ENV = Symbol("APP_ENV");

@Global()
@Module({})
export class EnvModule {
  static forRoot(overrides?: Record<string, unknown>): DynamicModule {
    return {
      module: EnvModule,
      providers: [
        {
          provide: APP_ENV,
          useFactory: (): AppEnv => {
            if (!overrides) {
              loadDotEnvIfPresent();
              return parseEnv(process.env);
            }
            return parseEnv({ ...process.env, ...overrides });
          },
        },
      ],
      exports: [APP_ENV],
    };
  }
}
