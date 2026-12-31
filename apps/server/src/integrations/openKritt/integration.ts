import type { ProjectId } from "@notcodex/contracts/baseSchemas";
import {
  OPEN_KRITT_WS_METHODS,
  OpenKrittRpcGroup,
  type OpenKrittCatalogItem,
} from "@notcodex/contracts/integrations/openKritt";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import type { IntegrationConnector } from "../IntegrationConnector.ts";
import * as WorkspaceReads from "../WorkspaceReads.ts";
import { asRequestError, failWith } from "./errors.ts";
import * as OpenKrittClient from "./OpenKrittClient.ts";
import * as OpenKrittConfiguration from "./OpenKrittConfiguration.ts";
import * as OpenKrittFindings from "./OpenKrittFindings.ts";
import * as OpenKrittScans from "./OpenKrittScans.ts";
import * as OpenKrittSnapshots from "./OpenKrittSnapshots.ts";
import * as OpenKrittStore from "./OpenKrittStore.ts";
import * as ProjectRepository from "./projectRepository.ts";

export const layer = Layer.mergeAll(OpenKrittConfiguration.layer, OpenKrittFindings.layer).pipe(
  Layer.provideMerge(OpenKrittScans.layer),
  Layer.provideMerge(Layer.mergeAll(OpenKrittClient.layer, OpenKrittSnapshots.layer)),
  Layer.provideMerge(OpenKrittStore.layer),
);

export const layerRpc = OpenKrittRpcGroup.toLayer(
  Effect.gen(function* () {
    const configuration = yield* OpenKrittConfiguration.OpenKrittConfiguration;
    const client = yield* OpenKrittClient.OpenKrittClient;
    const store = yield* OpenKrittStore.OpenKrittStore;
    const scans = yield* OpenKrittScans.OpenKrittScans;
    const snapshots = yield* OpenKrittSnapshots.OpenKrittSnapshots;
    const findings = yield* OpenKrittFindings.OpenKrittFindings;
    const workspace = yield* WorkspaceReads.WorkspaceReads;
    const repository = yield* ProjectRepository.make;
    const projectSource = Effect.fn("OpenKritt.projectSource")(function* (projectId: ProjectId) {
      const project = yield* workspace.project(projectId);
      if (Option.isNone(project)) {
        return yield* failWith("not-found", "The project does not exist on this server.");
      }
      const { snapshotRoot } = yield* store.settings;
      return {
        remote: yield* repository.head(project.value.workspaceRoot),
        snapshots: snapshotRoot !== null,
      };
    }, asRequestError);
    return {
      [OPEN_KRITT_WS_METHODS.status]: () => configuration.status,
      [OPEN_KRITT_WS_METHODS.configure]: (input) => configuration.configure(input),
      [OPEN_KRITT_WS_METHODS.testConnection]: () => configuration.test,
      [OPEN_KRITT_WS_METHODS.catalog]: () =>
        client.connection.pipe(
          Effect.flatMap(client.catalog),
          // The text of a ranker stays on the server.
          Effect.map((catalog) => ({
            ...catalog,
            severityRankers: catalog.severityRankers.map(
              ({ id, name, description }): OpenKrittCatalogItem => ({
                id,
                name,
                ...(description === undefined ? {} : { description }),
              }),
            ),
          })),
        ),
      [OPEN_KRITT_WS_METHODS.projectSource]: ({ projectId }) => projectSource(projectId),
      [OPEN_KRITT_WS_METHODS.previewSnapshot]: (input) => snapshots.preview(input),
      [OPEN_KRITT_WS_METHODS.createSnapshot]: (input) => snapshots.create(input),
      [OPEN_KRITT_WS_METHODS.launch]: (input) => scans.launch(input),
      [OPEN_KRITT_WS_METHODS.choosePolicy]: (input) => scans.choosePolicy(input),
      [OPEN_KRITT_WS_METHODS.pause]: ({ runId }) =>
        scans.pause(runId).pipe(Effect.map((run) => ({ run }))),
      [OPEN_KRITT_WS_METHODS.scans]: ({ projectId }) =>
        scans.list(projectId).pipe(Effect.map((list) => ({ scans: list }))),
      [OPEN_KRITT_WS_METHODS.scan]: ({ runId }) => scans.get(runId),
      [OPEN_KRITT_WS_METHODS.findings]: ({ runId }) => findings.list(runId),
      [OPEN_KRITT_WS_METHODS.remediate]: (input) => findings.remediate(input),
      [OPEN_KRITT_WS_METHODS.compare]: ({ runId }) => findings.compare(runId),
    };
  }),
);

export const connector = Effect.gen(function* () {
  const { detail, cancel, resume, retry, forget } = yield* OpenKrittScans.OpenKrittScans;
  const { describe } = yield* OpenKrittConfiguration.OpenKrittConfiguration;
  return {
    id: "open-kritt",
    describe,
    detail,
    cancel,
    resume,
    retry,
    forget,
  } satisfies IntegrationConnector;
});
