/**
 * zod stays outside the server bundle, because the Cursor SDK loads it from disk. The loop engine is
 * inside the bundle and imports it, which a single executable cannot do. `require` can.
 */
export const loopyZod = {
  name: "notcodex:loopy-zod",
  transform: {
    filter: { id: /@loopyc[\\/]core[\\/]dist[\\/]index\.js$/ },
    handler(this: { error: (message: string) => never }, source: string) {
      const code = source.replace(
        /^import \{ z \} from ['"]zod['"];/m,
        'import { createRequire as requireForZod } from "node:module"; const { z } = requireForZod(import.meta.url)("zod");',
      );
      if (code === source) this.error("The loop engine changed how it loads zod.");
      return { code, map: null };
    },
  },
};
