import { readFileSync } from "node:fs";
import { Inject, Injectable } from "@nestjs/common";
import { generateUuidV7 } from "../common/uuid";
import { DRIZZLE_DB, type DrizzleDb } from "../database/database.module";
import { appAliases, appGroups, canonicalApps } from "../database/schema";
import {
  type CanonicalCatalog,
  canonicalCatalogSchema,
  resolveDefaultCatalogPath,
} from "./catalog.schema";

export interface CatalogSeedResult {
  version: string;
  groupsSeeded: number;
  appsSeeded: number;
  aliasesSeeded: number;
}

@Injectable()
export class CatalogSeedService {
  constructor(@Inject(DRIZZLE_DB) private readonly db: DrizzleDb) {}

  parseCatalogJson(rawJson: unknown): CanonicalCatalog {
    const result = canonicalCatalogSchema.safeParse(rawJson);
    if (!result.success) {
      const details = result.error.issues
        .map((issue) => `${issue.path.join(".") || "catalog"}: ${issue.message}`)
        .join("; ");
      throw new Error(`Invalid canonical app catalog: ${details}`);
    }
    return result.data;
  }

  async seedFromFile(catalogPath?: string): Promise<CatalogSeedResult> {
    const resolvedPath = catalogPath ?? resolveDefaultCatalogPath();
    const rawContent = readFileSync(resolvedPath, "utf8");
    const parsedJson: unknown = JSON.parse(rawContent);
    const catalog = this.parseCatalogJson(parsedJson);
    return this.seedCatalog(catalog);
  }

  async seedCatalog(catalog: CanonicalCatalog): Promise<CatalogSeedResult> {
    return this.db.transaction(async (tx) => {
      const groupIdBySlug = new Map<string, string>();

      for (const group of catalog.groups) {
        const [upsertedGroup] = await tx
          .insert(appGroups)
          .values({
            id: generateUuidV7(),
            userId: null,
            slug: group.slug,
            name: group.name,
            color: group.color,
            isFocusable: group.is_focusable,
          })
          .onConflictDoUpdate({
            target: [appGroups.userId, appGroups.slug],
            set: {
              name: group.name,
              color: group.color,
              isFocusable: group.is_focusable,
            },
          })
          .returning({ id: appGroups.id, slug: appGroups.slug });

        groupIdBySlug.set(upsertedGroup.slug, upsertedGroup.id);
      }

      let aliasesSeeded = 0;

      for (const app of catalog.apps) {
        const defaultGroupId = groupIdBySlug.get(app.default_group_slug);
        if (!defaultGroupId) {
          throw new Error(
            `Cannot seed app "${app.slug}": group "${app.default_group_slug}" was not resolved`,
          );
        }

        const [upsertedApp] = await tx
          .insert(canonicalApps)
          .values({
            id: generateUuidV7(),
            slug: app.slug,
            name: app.name,
            defaultGroupId,
            iconSlug: app.icon_slug,
          })
          .onConflictDoUpdate({
            target: canonicalApps.slug,
            set: {
              name: app.name,
              defaultGroupId,
              iconSlug: app.icon_slug,
            },
          })
          .returning({ id: canonicalApps.id, slug: canonicalApps.slug });

        for (const alias of app.aliases) {
          await tx
            .insert(appAliases)
            .values({
              id: generateUuidV7(),
              canonicalAppId: upsertedApp.id,
              sourceType: alias.source_type,
              rawIdentifier: alias.raw_identifier,
            })
            .onConflictDoUpdate({
              target: [appAliases.sourceType, appAliases.rawIdentifier],
              set: {
                canonicalAppId: upsertedApp.id,
              },
            });
          aliasesSeeded += 1;
        }
      }

      return {
        version: catalog.version,
        groupsSeeded: catalog.groups.length,
        appsSeeded: catalog.apps.length,
        aliasesSeeded,
      };
    });
  }
}
