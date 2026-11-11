import { defineConfig } from "vitest/config";

// Unit tests by default. `vitest run --mode corpus` (npm run test:corpus) runs only the suites in
// test/corpus, which need CONFIG_CORPUS (a directory holding cluster checkouts) and
// CONFIG_CORPUS_EXPECT (the expected findings). Both live outside this repository.
export default defineConfig(({ mode }) => ({
  resolve: { conditions: ["source", "module", "node", "development|production"] },
  ssr: { resolve: { conditions: ["source", "module", "node", "development|production"] } },
  test:
    mode === "corpus"
      ? { include: ["test/corpus/**/*.test.ts"], reporters: ["verbose"], testTimeout: 600_000 }
      : { include: ["test/**/*.test.ts"], exclude: ["test/corpus/**", "**/node_modules/**"] },
}));
