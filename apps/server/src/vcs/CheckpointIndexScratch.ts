import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

const staleAfterMs = 60 * 60_000;
const indexPrefix = "notcodex-checkpoint-index-t";
const indexName = /^(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function makeCheckpointIndexScratch(fs: FileSystem.FileSystem, path: Path.Path) {
  const active = new Set<string>();
  const lastSweep = new Map<string, number>();

  // A copy can inherit a very old mtime from the real Git index. Require
  // both the creation stamp and the last write to be old. Never recurse
  // into the pre-rewind backups or remove another Git writer's lock.
  const sweep = Effect.fnUntraced(function* (dir: string, now: number) {
    const previous = lastSweep.get(dir);
    if (previous !== undefined && now - previous < staleAfterMs) return;
    if (lastSweep.size >= 128) lastSweep.clear();
    lastSweep.set(dir, now);
    const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
    for (const name of names) {
      if (!name.startsWith(indexPrefix)) continue;
      const match = indexName.exec(name.slice(indexPrefix.length));
      if (!match || now - Number(match[1]) <= staleAfterMs) continue;
      const target = path.join(dir, name);
      if (active.has(target)) continue;
      yield* Effect.gen(function* () {
        const info = yield* fs.stat(target);
        if (
          info.type !== "File" ||
          Option.isNone(info.mtime) ||
          now - info.mtime.value.getTime() <= staleAfterMs ||
          (yield* fs.exists(target + ".lock"))
        )
          return;
        yield* fs.remove(target, { force: true });
      }).pipe(Effect.ignore);
    }
  });

  return <A, E, R>(dir: string, capture: (index: string) => Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      yield* sweep(dir, now);
      const index = path.join(dir, indexPrefix + now + "-" + NodeCrypto.randomUUID());
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          active.add(index);
          return index;
        }),
        capture,
        (target) =>
          Effect.suspend(() => fs.remove(target, { force: true })).pipe(
            Effect.retry({
              times: 5,
              schedule: Schedule.exponential("50 millis"),
              while: ({ reason }) => reason._tag === "Busy" || reason._tag === "PermissionDenied",
            }),
            Effect.ignore({ log: "Warn" }),
            Effect.ensuring(
              Effect.sync(() => {
                active.delete(target);
              }),
            ),
          ),
      );
    });
}
