import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// realpath lets a symlink overlay, such as a mutation worker, read these sources.
const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  server: {
    fs: {
      allow: [here, realpathSync(here), process.cwd()],
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
