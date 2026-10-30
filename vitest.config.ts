import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["app/**/*.test.ts"],
    // DB tests each spin up a Prisma SQLite engine; running files in parallel made them flaky.
    fileParallelism: false,
  },
});
