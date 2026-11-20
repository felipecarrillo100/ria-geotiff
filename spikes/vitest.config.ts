import {defineConfig} from "vitest/config";

// Spikes: exploratory measurements for the manifest freeze, run on demand (npx vitest run --config spikes/vitest.config.ts).
export default defineConfig({test: {include: ["spikes/**/*.spike.ts"], testTimeout: 600_000}});
