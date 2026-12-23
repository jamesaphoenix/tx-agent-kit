import { defineConfig } from "vitest/config";
import floors from "./mutation.floors.json";

/** Only for Stryker: the unit test beside each file in mutation.floors.json. See stryker.config.mjs. */
export default defineConfig({
  test: {
    pool: "forks",
    include: Object.keys(floors).map((file) => file.replace(/\.ts$/, ".test.ts")),
  },
});
