import { defineConfig } from "vitest/config";

// node:test runs lib/*.test.ts (npm test); the S15 job-flow suite is Vitest and lives in *.vitest.ts.
export default defineConfig({ test: { include: ["lib/**/*.vitest.ts"] } });
