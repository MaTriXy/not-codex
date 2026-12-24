import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind } from "@notcodex/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { makeProviderInstallationLocks, sharesInstallation } from "./ProviderInstallationLocks.ts";

const codex = ProviderDriverKind.make("codex");
const cli = { provider: codex, installPath: "/tools/releases/1.2.3/codex", update: null };
const upgraded = { ...cli, installPath: "/tools/releases/1.2.4/codex" };
const other = { ...cli, installPath: "/other/releases/1.2.3/codex" };
const missing = { provider: codex, update: null };

it("matches a version change without combining different npm installations", () => {
  assert.isTrue(sharesInstallation(cli, upgraded));
  assert.isFalse(sharesInstallation(cli, other));
  assert.isFalse(
    sharesInstallation(
      { ...cli, installPath: "/node/v20.1.0/lib/node_modules/@openai/codex/bin/codex.js" },
      { ...cli, installPath: "/node/v22.1.0/lib/node_modules/@openai/codex/bin/codex.js" },
    ),
  );
});

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs.makeTempDirectoryScoped();
  return {
    fs,
    directory,
    first: makeProviderInstallationLocks(directory),
    second: makeProviderInstallationLocks(directory),
  };
});

it.layer(NodeServices.layer, { excludeTestServices: true })("shared installation locks", (it) => {
  it.effect("holds a shared lease past dispatch while a remote agent still works", () =>
    Effect.gen(function* () {
      const { first, second, directory, fs } = yield* setup;
      const track = first.makeTracker(yield* Effect.scope);
      let active = true;
      const dispatch = track(
        "agent",
        cli,
        Effect.sync(() => active),
      ).pipe(Effect.scoped);
      yield* dispatch;
      yield* dispatch;
      yield* Effect.sleep("400 millis");
      assert.isTrue(yield* second.hasWork(upgraded));
      assert.isTrue(yield* second.hasWork(missing));
      assert.isFalse(yield* second.hasWork(other));
      assert.equal((yield* fs.readDirectory(directory)).length, 1);
      active = false;
      yield* Effect.gen(function* () {
        while (yield* second.hasWork()) yield* Effect.sleep("25 millis");
      }).pipe(Effect.timeout("2 seconds"));
    }),
  );

  it.effect("keeps a launch out of the active work list until an install finishes", () =>
    Effect.gen(function* () {
      const { first, second } = yield* setup;
      const track = second.makeTracker(yield* Effect.scope);
      const started = yield* Deferred.make<void>();
      const install = yield* first
        .replacing(cli)
        .pipe(
          Effect.andThen(Deferred.succeed(started, undefined)),
          Effect.andThen(Effect.never),
          Effect.scoped,
          Effect.forkScoped,
        );
      yield* Deferred.await(started);
      const entered = yield* Deferred.make<void>();
      const turn = yield* track("work", upgraded, Effect.succeed(false)).pipe(
        Effect.andThen(Deferred.succeed(entered, undefined)),
        Effect.andThen(Effect.never),
        Effect.scoped,
        Effect.forkScoped,
      );
      yield* Effect.sleep("100 millis");
      assert.isFalse(yield* first.hasWork());
      assert.isFalse(yield* Deferred.isDone(entered));
      yield* Fiber.interrupt(install);
      yield* Deferred.await(entered);
      assert.isTrue(yield* first.hasWork(cli));
      yield* Fiber.interrupt(turn);
      yield* Effect.gen(function* () {
        while (yield* first.hasWork()) yield* Effect.sleep("25 millis");
      }).pipe(Effect.timeout("2 seconds"));
    }),
  );

  it.effect("holds matching and temporarily missing launches until the owning scope closes", () =>
    Effect.gen(function* () {
      const { first, second, directory, fs } = yield* setup;
      const ready = yield* Deferred.make<void>();
      const writer = yield* first
        .replacing(cli)
        .pipe(
          Effect.andThen(Deferred.succeed(ready, undefined)),
          Effect.andThen(Effect.never),
          Effect.scoped,
          Effect.forkScoped,
        );
      yield* Deferred.await(ready);
      const readers = yield* Effect.forEach([cli, upgraded, missing], (item) =>
        second.wait(item).pipe(Effect.forkScoped),
      );
      yield* second.wait(other).pipe(Effect.timeout("1 second"));
      yield* second
        .wait({ ...cli, provider: ProviderDriverKind.make("other") })
        .pipe(Effect.timeout("1 second"));
      yield* Effect.sleep("50 millis");
      for (const reader of readers) assert.isUndefined(reader.pollUnsafe());
      yield* Fiber.interrupt(writer);
      for (const reader of readers) yield* Fiber.join(reader);
      assert.deepEqual(yield* fs.readDirectory(directory), []);
    }),
  );

  it.effect("serializes installers across coordinators and releases a cancelled waiter", () =>
    Effect.gen(function* () {
      const { first, second, directory, fs } = yield* setup;
      const started = yield* Deferred.make<void>();
      const owner = yield* first
        .command("npm-global")
        .pipe(
          Effect.andThen(Deferred.succeed(started, undefined)),
          Effect.andThen(Effect.never),
          Effect.scoped,
          Effect.forkScoped,
        );
      yield* Deferred.await(started);
      const run = second.command("npm-global").pipe(Effect.scoped);
      assert.isTrue(Option.isNone(yield* run.pipe(Effect.timeoutOption("100 millis"))));
      yield* second.command("bun-global").pipe(Effect.scoped, Effect.timeout("1 second"));
      yield* Fiber.interrupt(owner);
      yield* run.pipe(Effect.timeout("1 second"));
      assert.deepEqual(yield* fs.readDirectory(directory), []);
    }),
  );

  it.effect("ignores stale markers after a crash and refuses an unusable lock directory", () =>
    Effect.gen(function* () {
      const { first, second, fs, directory } = yield* setup;
      const path = yield* Path.Path;
      const name = yield* first.replacing(cli).pipe(
        Effect.andThen(fs.readDirectory(directory)),
        Effect.map((names) => names[0]),
        Effect.scoped,
      );
      assert.isDefined(name);
      const file = path.join(directory, name);
      yield* fs.makeDirectory(file);
      yield* fs.utimes(file, 1, 1);
      yield* second.wait(cli).pipe(Effect.timeout("1 second"));
      yield* second.replacing(cli).pipe(Effect.scoped, Effect.timeout("1 second"));
      yield* fs.writeFileString(file, "unavailable");
      const unavailable = makeProviderInstallationLocks(file);
      yield* unavailable.wait(cli).pipe(Effect.timeout("1 second"));
      const error = yield* unavailable.replacing(cli).pipe(Effect.scoped, Effect.flip);
      assert.isFalse(error.held);
    }),
  );
});
