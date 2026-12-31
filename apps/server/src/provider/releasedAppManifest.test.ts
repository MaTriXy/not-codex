import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import manifest from "./model-manifest.json" with { type: "json" };

/** What Not Codex 0.0.x reads from this path on main. See docs/upstream/model-manifest.md. */
const ReleasedAppManifest = Schema.Struct({
  version: Schema.Literal(1),
  currentModels: Schema.Record(Schema.String, Schema.Array(Schema.String)),
});

const decodeReleasedAppManifest = Schema.decodeUnknownSync(ReleasedAppManifest);

it("stays readable for the Not Codex versions that people already run", () => {
  const { currentModels } = decodeReleasedAppManifest(manifest);
  expect(currentModels["codex"]).not.toHaveLength(0);
  expect(currentModels["claudeAgent"]).not.toHaveLength(0);
});
