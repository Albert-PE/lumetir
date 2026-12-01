import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { SOURCE_TYPES } from "../database/schema";

const slugSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must be lowercase kebab-case");

export const canonicalCatalogGroupSchema = z
  .object({
    slug: slugSchema,
    name: z.string().min(1).max(80),
    color: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Color must be #RRGGBB hex"),
    is_focusable: z.boolean(),
  })
  .strict();

export const canonicalCatalogAliasSchema = z
  .object({
    source_type: z.enum(SOURCE_TYPES),
    raw_identifier: z.string().min(1).max(255),
  })
  .strict();

export const canonicalCatalogAppSchema = z
  .object({
    slug: slugSchema,
    name: z.string().min(1).max(100),
    default_group_slug: slugSchema,
    icon_slug: slugSchema,
    aliases: z.array(canonicalCatalogAliasSchema).min(1),
  })
  .strict();

export const canonicalCatalogSchema = z
  .object({
    $schema: z.string().min(1).optional(),
    version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/),
    groups: z.array(canonicalCatalogGroupSchema).min(1),
    apps: z.array(canonicalCatalogAppSchema).min(1),
  })
  .strict()
  .superRefine((catalog, ctx) => {
    const groupSlugs = new Set<string>();
    catalog.groups.forEach((group, index) => {
      if (groupSlugs.has(group.slug)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["groups", index, "slug"],
          message: `Duplicate group slug "${group.slug}"`,
        });
      }
      groupSlugs.add(group.slug);
    });

    const appSlugs = new Set<string>();
    const seenAliases = new Map<string, string>();

    catalog.apps.forEach((app, appIndex) => {
      if (appSlugs.has(app.slug)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["apps", appIndex, "slug"],
          message: `Duplicate app slug "${app.slug}"`,
        });
      }
      appSlugs.add(app.slug);

      if (!groupSlugs.has(app.default_group_slug)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["apps", appIndex, "default_group_slug"],
          message: `Unknown default_group_slug "${app.default_group_slug}"`,
        });
      }

      app.aliases.forEach((alias, aliasIndex) => {
        const key = `${alias.source_type}::${alias.raw_identifier.toLowerCase()}`;
        const existingApp = seenAliases.get(key);
        if (existingApp) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["apps", appIndex, "aliases", aliasIndex, "raw_identifier"],
            message: `Duplicate alias (${alias.source_type}: "${alias.raw_identifier}") already declared in "${existingApp}"`,
          });
        } else {
          seenAliases.set(key, app.slug);
        }
      });
    });
  });

export type CanonicalCatalog = z.infer<typeof canonicalCatalogSchema>;

export function resolveDefaultCatalogPath(): string {
  const candidates = [
    resolve(__dirname, "..", "..", "..", "..", "data", "canonical-apps.json"),
    resolve(process.cwd(), "data", "canonical-apps.json"),
    resolve(process.cwd(), "..", "..", "data", "canonical-apps.json"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(`Could not locate data/canonical-apps.json. Checked: ${candidates.join(", ")}`);
}
