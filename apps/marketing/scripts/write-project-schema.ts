/** Writes the JSON Schema that editors load for a `t3.json` project file. */
import * as NodeFS from "node:fs";

import { buildNotCodexProjectFileJsonSchema } from "@notcodex/shared/notCodexProjectFile";

const directory = new URL("../public/schema/", import.meta.url);
NodeFS.mkdirSync(directory, { recursive: true });
NodeFS.writeFileSync(
  new URL("t3.json", directory),
  `${JSON.stringify(buildNotCodexProjectFileJsonSchema(), null, 2)}\n`,
);
