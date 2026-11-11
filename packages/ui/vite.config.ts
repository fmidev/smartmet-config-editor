import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// "source" resolves workspace packages to their TypeScript source; tests run in jsdom.
export default defineConfig({
  plugins: [react()],
  resolve: { conditions: ["source", "module", "browser", "development|production"] },
  ssr: { resolve: { conditions: ["source", "module", "node", "development|production"] } },
  server: { proxy: { "/api": { target: "http://127.0.0.1:8766", changeOrigin: true } } },
  test: { environment: "jsdom", include: ["test/**/*.test.{ts,tsx}"] },
});
