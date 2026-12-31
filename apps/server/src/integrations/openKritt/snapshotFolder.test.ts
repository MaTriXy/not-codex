import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@notcodex/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Only for the open flag.
import * as NodeFS from "node:fs";

import * as SnapshotFolder from "./snapshotFolder.ts";

const DAY = 24 * 60 * 60 * 1_000;

/** A project with one good file and one private file, and an empty folder for snapshots. */
const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-open-kritt-" });
  const project = path.join(directory, "project");
  const root = path.join(directory, "snapshots");
  yield* fs.makeDirectory(path.join(project, "src"), { recursive: true });
  yield* fs.writeFileString(path.join(project, "src", "main.ts"), "export const ok = true;\n");
  yield* fs.writeFileString(path.join(project, ".env"), "DO_NOT_COPY=secret\n");
  return { fs, path, directory, project, root, snapshots: yield* SnapshotFolder.make };
});

const copy = (
  project: string,
  target: string,
  manifest: { readonly byteCount: number },
  platform: NodeJS.Platform = "linux",
) =>
  Effect.promise(() =>
    SnapshotFolder.copyReviewedSnapshot(
      project,
      target,
      {
        digest: "",
        fileCount: 1,
        includedPaths: ["src/main.ts"],
        excludedPaths: [],
        ...manifest,
      },
      { platform, noFollowOpenFlag: platform === "win32" ? 0 : NodeFS.constants.O_NOFOLLOW },
    ),
  );

const refused = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.exit(effect), (exit) => assert.isTrue(Exit.isFailure(exit)));

it.layer(Layer.merge(NodeServices.layer, Layer.succeed(HostProcess.Platform, "linux")))(
  "SnapshotFolder",
  (it) => {
    it.effect("copies the files that were confirmed, and leaves out private ones", () =>
      Effect.gen(function* () {
        const { fs, path, project, root, snapshots } = yield* setup;
        yield* fs.writeFileString(path.join(project, "src", ".env"), "NESTED=secret\n");
        const preview = yield* snapshots.preview(root, project);
        assert.deepEqual(preview.includedPaths, ["src/main.ts"]);
        assert.deepEqual(preview.excludedPaths, [".env", "src/.env"]);
        assert.isFalse(yield* fs.exists(root));

        const id = yield* snapshots.create(root, project, preview.digest);
        assert.deepEqual(yield* fs.readDirectory(root), [id]);
        assert.deepEqual(yield* fs.readDirectory(path.join(root, id), { recursive: true }), [
          "src",
          path.join("src", "main.ts"),
        ]);

        yield* snapshots.remove(root, id);
        assert.deepEqual(yield* fs.readDirectory(root), []);
      }),
    );

    it.effect("copies a project that is opened through a link", () =>
      Effect.gen(function* () {
        const { fs, path, directory, project, root, snapshots } = yield* setup;
        const link = path.join(directory, "link");
        yield* fs.symlink(project, link);
        const preview = yield* snapshots.preview(root, link);
        const id = yield* snapshots.create(root, link, preview.digest);
        assert.isTrue(yield* fs.exists(path.join(root, id, "src", "main.ts")));
        yield* Effect.flip(snapshots.preview(path.join(link, "inside"), project));
      }),
    );

    it.effect("refuses a project that changed after the person looked at it", () =>
      Effect.gen(function* () {
        const { fs, path, project, root, snapshots } = yield* setup;
        const preview = yield* snapshots.preview(root, project);
        yield* fs.writeFileString(path.join(project, "src", "new.ts"), "export const leak = 1;\n");
        const error = yield* Effect.flip(snapshots.create(root, project, preview.digest));
        assert.match(error.message, /changed after/);
        assert.deepEqual(yield* fs.readDirectory(root), []);
      }),
    );

    it.effect("does not follow a link that takes the place of a file or a folder", () =>
      Effect.gen(function* () {
        const { fs, path, directory, project, root, snapshots } = yield* setup;
        const secret = path.join(directory, "outside");
        yield* fs.makeDirectory(secret);
        yield* fs.writeFileString(path.join(secret, "main.ts"), "PRIVATE KEY\n");
        const preview = yield* snapshots.preview(root, project);
        const file = path.join(project, "src", "main.ts");
        yield* fs.remove(file);
        yield* fs.symlink(path.join(secret, "main.ts"), file);
        yield* Effect.flip(snapshots.create(root, project, preview.digest));
        const target = path.join(directory, "target");
        yield* refused(copy(project, target, preview));

        yield* fs.remove(path.join(project, "src"), { recursive: true });
        yield* fs.symlink(secret, path.join(project, "src"));
        yield* refused(copy(project, target, preview));
        assert.isFalse(yield* fs.exists(path.join(target, "src", "main.ts")));
      }),
    );

    it.effect("stops when a file grows, and on a system that cannot refuse links", () =>
      Effect.gen(function* () {
        const { fs, path, directory, project, root, snapshots } = yield* setup;
        const preview = yield* snapshots.preview(root, project);
        const target = path.join(directory, "target");
        yield* refused(copy(project, target, preview, "win32"));
        yield* fs.writeFileString(path.join(project, "src", "main.ts"), "x".repeat(1_000_000));
        yield* refused(copy(project, target, preview));
        assert.isFalse(yield* fs.exists(path.join(target, "src", "main.ts")));
      }),
    );

    it.effect("refuses a folder inside the project, also through a link", () =>
      Effect.gen(function* () {
        const { fs, path, directory, project, snapshots } = yield* setup;
        const inside = path.join(project, "snapshots");
        assert.match(
          (yield* Effect.flip(snapshots.preview(inside, project))).message,
          /outside the project/,
        );
        assert.isFalse(yield* fs.exists(inside));
        const link = path.join(directory, "link");
        yield* fs.symlink(project, link);
        yield* Effect.flip(snapshots.preview(link, project));
      }),
    );

    it.effect("removes only old folders of its own that no scan knows", () =>
      Effect.gen(function* () {
        const { fs, path, root, snapshots } = yield* setup;
        const name = (letter: string) => `notcodex-${letter.repeat(32)}`;
        const [known, orphan, fresh] = [name("a"), name("b"), name("c")];
        const temporary = ".notcodex-open-kritt-snapshot-left";
        yield* TestClock.setTime(30 * DAY);
        for (const folder of [known, orphan, fresh, temporary, "notcodex-other"]) {
          yield* fs.makeDirectory(path.join(root, folder), { recursive: true });
          const time = DateTime.toDateUtc(DateTime.makeUnsafe(folder === fresh ? 30 * DAY : DAY));
          yield* fs.utimes(path.join(root, folder), time, time);
        }
        assert.sameMembers(yield* snapshots.removeOrphans(root, new Set([known])), [
          orphan,
          temporary,
        ]);
        assert.sameMembers(yield* fs.readDirectory(root), [known, fresh, "notcodex-other"]);
        yield* Effect.flip(snapshots.remove(root, "../project"));
      }),
    );
  },
);
