import ts from "typescript";

/**
 * Lightweight Vite plugin that transpiles TypeScript files via the official
 * TypeScript compiler so NestJS `emitDecoratorMetadata` works identically
 * across sandboxed Windows, native dev machines, and Linux CI without
 * requiring native SWC addon cache directories.
 */
export function nestTypeScriptPlugin() {
  return {
    name: "lumetir-nest-tsc",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      const cleanId = id.split("?")[0];
      if (
        !cleanId.endsWith(".ts") ||
        cleanId.endsWith(".d.ts") ||
        cleanId.includes("node_modules")
      ) {
        return null;
      }

      const result = ts.transpileModule(code, {
        fileName: cleanId,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          esModuleInterop: true,
          sourceMap: true,
          inlineSources: true,
        },
      });

      return {
        code: result.outputText,
        map: result.sourceMapText ? JSON.parse(result.sourceMapText) : null,
      };
    },
  };
}
