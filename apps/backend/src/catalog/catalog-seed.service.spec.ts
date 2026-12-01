import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { DrizzleDb } from "../database/database.module";
import { resolveDefaultCatalogPath } from "./catalog.schema";
import { CatalogSeedService } from "./catalog-seed.service";

describe("CatalogSeedService", () => {
  it("validates the real repository data/canonical-apps.json file", () => {
    const service = new CatalogSeedService({} as DrizzleDb);
    const rawJson: unknown = JSON.parse(readFileSync(resolveDefaultCatalogPath(), "utf8"));

    const catalog = service.parseCatalogJson(rawJson);

    expect(catalog.version).toBe("1.0.0");
    expect(catalog.groups.length).toBeGreaterThanOrEqual(8);
    expect(catalog.apps.length).toBeGreaterThanOrEqual(25);
  });

  it("rejects duplicate group slugs, unknown default_group_slug, and duplicate aliases", () => {
    const service = new CatalogSeedService({} as DrizzleDb);

    expect(() =>
      service.parseCatalogJson({
        version: "1.0.0",
        groups: [
          { slug: "dev", name: "Dev", color: "#3B82F6", is_focusable: true },
          { slug: "dev", name: "Dev Duplicate", color: "#10B981", is_focusable: true },
        ],
        apps: [
          {
            slug: "vscode",
            name: "VS Code",
            default_group_slug: "missing-group",
            icon_slug: "vscode",
            aliases: [
              { source_type: "desktop_app", raw_identifier: "code.exe" },
              { source_type: "desktop_app", raw_identifier: "CODE.EXE" },
            ],
          },
        ],
      }),
    ).toThrow(/Duplicate group slug.*Unknown default_group_slug.*Duplicate alias/);
  });

  it("executes all group, canonical app, and alias upserts inside one transaction", async () => {
    const insertedValues: Array<Record<string, unknown>> = [];

    const mockTx = {
      insert: vi.fn(() => ({
        values: vi.fn((row: Record<string, unknown>) => {
          insertedValues.push(row);
          return {
            onConflictDoUpdate: vi.fn(() => ({
              returning: vi.fn(async () => [{ id: row.id, slug: row.slug }]),
            })),
          };
        }),
      })),
    };

    const mockDb = {
      transaction: vi.fn(async (callback: (tx: typeof mockTx) => Promise<unknown>) =>
        callback(mockTx),
      ),
    } as unknown as DrizzleDb;

    const service = new CatalogSeedService(mockDb);
    const result = await service.seedCatalog({
      version: "1.0.0",
      groups: [{ slug: "development", name: "Development", color: "#3B82F6", is_focusable: true }],
      apps: [
        {
          slug: "visual-studio-code",
          name: "Visual Studio Code",
          default_group_slug: "development",
          icon_slug: "visual-studio-code",
          aliases: [
            { source_type: "desktop_app", raw_identifier: "code.exe" },
            { source_type: "web_domain", raw_identifier: "vscode.dev" },
          ],
        },
      ],
    });

    expect(result).toEqual({
      version: "1.0.0",
      groupsSeeded: 1,
      appsSeeded: 1,
      aliasesSeeded: 2,
    });
    expect(mockTx.insert).toHaveBeenCalledTimes(4);
    expect(insertedValues[0]).toMatchObject({ userId: null, slug: "development" });
    expect(insertedValues[1]).toMatchObject({
      slug: "visual-studio-code",
      defaultGroupId: insertedValues[0].id,
    });
    expect(insertedValues[2]).toMatchObject({
      canonicalAppId: insertedValues[1].id,
      sourceType: "desktop_app",
      rawIdentifier: "code.exe",
    });
  });
});
