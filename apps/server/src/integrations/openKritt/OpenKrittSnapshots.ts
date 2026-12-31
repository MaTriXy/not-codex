import type { IntegrationRequestError } from "@notcodex/contracts/integrations/base";
import type {
  OpenKrittCreateSnapshotInput,
  OpenKrittCreateSnapshotResult,
  OpenKrittSnapshotPreview,
} from "@notcodex/contracts/integrations/openKritt";
import { isFinishedIntegrationRun } from "@notcodex/contracts/integrations/runs";
import type { ProjectId } from "@notcodex/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as IntegrationRunStore from "../IntegrationRunStore.ts";
import * as WorkspaceReads from "../WorkspaceReads.ts";
import { asRequestError, failWith } from "./errors.ts";
import * as OpenKrittStore from "./OpenKrittStore.ts";
import * as SnapshotFolder from "./snapshotFolder.ts";

/** A snapshot that no scan uses is deleted after this time. */
const UNUSED = { hours: 1 } as const;

/** Copies of project files that Open Kritt reads, so that code can be scanned without a push. */
export class OpenKrittSnapshots extends Context.Service<
  OpenKrittSnapshots,
  {
    readonly preview: (input: {
      readonly projectId: ProjectId;
    }) => Effect.Effect<OpenKrittSnapshotPreview, IntegrationRequestError>;
    readonly create: (
      input: OpenKrittCreateSnapshotInput,
    ) => Effect.Effect<OpenKrittCreateSnapshotResult, IntegrationRequestError>;
    /** Deletes the snapshots that no active scan needs. */
    readonly clean: Effect.Effect<void, IntegrationRequestError>;
  }
>()("notcodex/integrations/openKritt/OpenKrittSnapshots") {}

const make = Effect.gen(function* () {
  const store = yield* OpenKrittStore.OpenKrittStore;
  const runs = yield* IntegrationRunStore.IntegrationRunStore;
  const workspace = yield* WorkspaceReads.WorkspaceReads;
  const folder = yield* SnapshotFolder.make;

  const place = Effect.fnUntraced(function* (projectId: ProjectId) {
    const { snapshotRoot } = yield* store.settings;
    if (snapshotRoot === null) {
      return yield* failWith(
        "invalid-config",
        "Set a folder for snapshots in Settings, under Integrations.",
      );
    }
    const project = yield* workspace.project(projectId);
    if (Option.isNone(project)) {
      return yield* failWith("not-found", "The project does not exist on this server.");
    }
    return { root: snapshotRoot, workspaceRoot: project.value.workspaceRoot };
  });

  return OpenKrittSnapshots.of({
    preview: Effect.fn("OpenKrittSnapshots.preview")(function* ({ projectId }) {
      const { root, workspaceRoot } = yield* place(projectId);
      const { digest, fileCount, byteCount, includedPaths, excludedPaths } = yield* folder.preview(
        root,
        workspaceRoot,
      );
      return { manifestDigest: digest, fileCount, byteCount, includedPaths, excludedPaths };
    }, asRequestError),
    create: Effect.fn("OpenKrittSnapshots.create")(
      function* ({ projectId, manifestDigest }) {
        const { root, workspaceRoot } = yield* place(projectId);
        const snapshotId = yield* folder.create(root, workspaceRoot, manifestDigest);
        yield* store
          .addSnapshot({
            snapshotId,
            projectId,
            manifestDigest,
            runId: null,
            createdAt: DateTime.formatIso(yield* DateTime.now),
          })
          .pipe(Effect.tapError(() => folder.remove(root, snapshotId).pipe(Effect.ignore)));
        return { snapshotId };
      },
      (effect) => store.exclusive(Effect.uninterruptible(effect)),
      asRequestError,
    ),
    clean: Effect.gen(function* () {
      const { snapshotRoot } = yield* store.settings;
      if (snapshotRoot === null) return;
      const known = new Set<string>();
      const unusedBefore = DateTime.subtract(yield* DateTime.now, UNUSED);
      for (const { snapshotId, runId, createdAt } of yield* store.snapshots) {
        const run = runId === null ? Option.none() : yield* runs.get(runId);
        const needed =
          runId === null
            ? DateTime.isGreaterThan(DateTime.makeUnsafe(createdAt), unusedBefore)
            : Option.exists(run, (value) => !isFinishedIntegrationRun(value));
        if (needed) {
          known.add(snapshotId);
          continue;
        }
        yield* folder.remove(snapshotRoot, snapshotId);
        yield* store.removeSnapshot(snapshotId);
      }
      yield* folder.removeOrphans(snapshotRoot, known);
    }).pipe(store.exclusive, asRequestError, Effect.withSpan("OpenKrittSnapshots.clean")),
  });
});

export const layer = Layer.effect(OpenKrittSnapshots, make);
