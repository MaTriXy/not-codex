import { HostProcessPlatform } from "@notcodex/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

export type WatchCodexProgram = (pid: number) => Effect.Effect<Effect.Effect<boolean>>;

const unchanged = Effect.succeed(false);

export const watchCodexPath = Effect.fn("watchCodexPath")(function* (
  fs: FileSystem.FileSystem,
  path: string,
  missingMeansDeleted = false,
) {
  const identify = fs.stat(path).pipe(
    Effect.map(
      (info) =>
        `${Option.getOrUndefined(info.ino)}:${info.size}:${Option.getOrUndefined(info.mtime)?.getTime()}`,
    ),
    Effect.catch((error) => Effect.succeed(error.reason._tag === "NotFound" ? null : undefined)),
  );
  const launched = yield* identify;
  // A container can expose a path that never existed on this host.
  if (launched == null) return Effect.succeed(launched === null && missingMeansDeleted);
  return identify.pipe(
    Effect.map((current) => current !== undefined && current !== launched),
    Effect.timeout("500 millis"),
    Effect.orElseSucceed(() => false),
  );
});

export const makeCodexProgramWatcher = Effect.fn("makeCodexProgramWatcher")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcessPlatform;
  const readLink = (pid: string) =>
    fs.readLink(`/proc/${pid}/exe`).pipe(Effect.orElseSucceed(() => ""));
  const command = (path: string, args: string[]) =>
    spawner.string(ChildProcess.make(path, args)).pipe(
      Effect.timeout("4 seconds"),
      Effect.orElseSucceed(() => ""),
    );
  // npm starts a launcher. Inspect only that process and its own direct children.
  return Effect.fn("watchCodexProgram")(function* (pid: number) {
    if (!Number.isSafeInteger(pid) || pid <= 0) return unchanged;
    const programs: string[] = [];
    const linuxPids: string[] = [];
    if (platform === "linux") {
      const children = yield* fs
        .readFileString(`/proc/${pid}/task/${pid}/children`)
        .pipe(Effect.orElseSucceed(() => ""));
      for (const id of [String(pid), ...children.trim().split(/\s+/).filter(Boolean)]) {
        linuxPids.push(id);
        programs.push(yield* readLink(id));
      }
    } else if (platform === "darwin") {
      const children = yield* command("/usr/bin/pgrep", ["-P", String(pid)]);
      const ids = [String(pid), ...children.split(/\s+/).filter((id) => /^\d+$/.test(id))];
      const files = yield* command("/bin/sh", [
        "-c",
        'ulimit -n 256 2>/dev/null; LC_ALL=en_US.UTF-8 exec /usr/sbin/lsof "$@"',
        "lsof",
        "-nP",
        "-w",
        "-a",
        "-p",
        ids.join(","),
        "-d",
        "txt",
        "-Fn",
      ]);
      for (const line of files.split("\n")) if (line.startsWith("n")) programs.push(line.slice(1));
    }
    const path = programs.find((program) =>
      /^\/(?:.*\/)?codex(?:-[^/]*)?(?: \(deleted\))?$/.test(program),
    );
    if (!path) return unchanged;
    if (platform === "linux" && path.endsWith(" (deleted)")) return Effect.succeed(true);
    const check = yield* watchCodexPath(fs, path, platform === "darwin");
    // The installer can rename the old program between readLink and stat.
    // Recheck the same process after sampling the path, including npm children.
    const owner = linuxPids[programs.indexOf(path)];
    if (owner && (yield* readLink(owner)).endsWith(" (deleted)")) return Effect.succeed(true);
    return check;
  });
});
