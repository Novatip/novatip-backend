import { fileURLToPath } from "node:url";
import { createDefaultEsmPreset } from "ts-jest";

// `npm test` must never reach the Postgres integration suite, even with
// DATABASE_URL set in the shell. Only `npm run test:integration`, which passes
// --testPathPattern=integration, collects that directory.
const integrationRun = process.argv.some((arg) => arg.startsWith("--testPathPattern") && arg.includes("integration"));

/**
 * jest.config.mjs
 *
 * Plain ESM rather than TypeScript. Jest reads its config before any transform
 * is registered, so a .ts config needs ts-node to parse it — and under
 * "type": "module" that combination failed on Node 18 with
 * "SyntaxError: Unexpected token 'export'", which kept CI red on the lower half
 * of the matrix while Node 20 passed. The config itself is plain data, so it
 * gains nothing from being TypeScript. JSDoc keeps the editor types.
 *
 * @type {import("jest").Config}
 */
const config = {
  ...createDefaultEsmPreset({
    tsconfig: "<rootDir>/tsconfig.json",
    compiler: fileURLToPath(
      new URL("./test/ts-jest-compiler.cjs", import.meta.url),
    ),
    // TS151002 suggests isolatedModules, which would skip import type checking.
    diagnostics: { ignoreCodes: [151002] },
  }),
  testEnvironment: "node",
  // Only run the TypeScript sources. Without this, a prior `npm run build`
  // leaves compiled copies in dist/ and every suite runs twice.
  //
  // Jest's default testMatch claims every .ts file under __tests__, so shared
  // fixtures living there would be collected as suites and fail with "must
  // contain at least one test". Helpers are named *.helper.ts and skipped.
  testPathIgnorePatterns: [
    "/node_modules/",
    "/dist/",
    "\\.helper\\.ts$",
    ...(integrationRun ? [] : ["/src/__tests__/integration/"]),
  ],
  moduleNameMapper: {
    // Rewrite .js imports to their .ts source so ts-jest can resolve them
    "^(\\.{1,2}/.*)\\.js$": "$1",
  },
};

export default config;
