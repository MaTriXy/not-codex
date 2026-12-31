# Model manifest

The manifest says which models are current, and which need a newer CLI or app. Each app ships a copy and reads a newer one from `main` once an hour, so that a new model needs no release.

| App                                   | File on `main`                                 |
| ------------------------------------- | ---------------------------------------------- |
| Not Codex up to 0.0.x (old code base) | `apps/server/src/provider/model-manifest.json` |
| Not Codex on the T3 Code base         | `release-data/model-manifest.v2.json`          |

Both start with `version: 1`, but the new format has more fields. The new app rejects the old file. Two files let both apps read `main`.

- **Old path.** The import replaces this file with T3's newest one, which is also the copy that the new app ships. The old app ignores the fields that it does not know. Keep `version: 1` and `currentModels` there until nobody runs the old app.
- **New path.** We have not created the file yet. Until then the server gets a 404 and uses the copy that it ships. To publish a model between releases, copy the bundled file there, edit it and merge it to `main`.

An unreadable, missing or newer file never stops the app: it falls back to its last good download, then to its own copy. `t3CodeRange` holds T3 Code versions. Our apps keep T3 Code's version number, so the ranges stay correct.
