import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: {
    // Supplied frontend imports use the @/ alias (tsconfig paths).
    alias: { "@": path.resolve(__dirname, ".") },
  },
  test: { include: ["test/**/*.test.ts", "test/**/*.test.tsx"], environment: "node" },
});
