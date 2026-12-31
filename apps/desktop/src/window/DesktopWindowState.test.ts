import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import type * as Electron from "electron";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronScreen from "../electron/ElectronScreen.ts";
import * as DesktopWindowState from "./DesktopWindowState.ts";

const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

function makeWindow() {
  const listeners = new Map<string, () => void>();
  const state = {
    bounds: { x: 10, y: 20, width: 1200, height: 800 },
    maximized: false,
    fullScreen: false,
  };
  const window = {
    on: (name: string, listener: () => void) => void listeners.set(name, listener),
    isDestroyed: () => false,
    isFullScreen: () => state.fullScreen,
    isMinimized: () => false,
    isMaximized: () => state.maximized,
    getNormalBounds: () => state.bounds,
  } as unknown as Electron.BrowserWindow;
  return { window, state, emit: (name: string) => listeners.get(name)?.() };
}

const withState = <A, E>(
  options: { readonly canPosition?: boolean },
  run: (input: {
    readonly windowState: DesktopWindowState.DesktopWindowState["Service"];
    readonly path: string;
    readonly directory: string;
    readonly fileSystem: FileSystem.FileSystem;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "notcodex-window-state-" });
    const environmentLayer = DesktopEnvironment.layer({
      dirname: "/repo/apps/desktop/dist-electron",
      homeDirectory: home,
      platform: "linux",
      processArch: "x64",
      appVersion: "1.2.3",
      appPath: "/repo",
      isPackaged: true,
      resourcesPath: "/repo/resources",
      runningUnderArm64Translation: false,
    }).pipe(
      Layer.provide(
        Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ NOT_CODEX_HOME: home })),
      ),
    );
    const screenLayer = Layer.succeed(ElectronScreen.ElectronScreen, {
      workAreas: Effect.succeed({ primary: workArea, all: [workArea] }),
      canPositionWindows: Effect.succeed(options.canPosition ?? true),
    });
    return yield* Effect.gen(function* () {
      const environment = yield* DesktopEnvironment.DesktopEnvironment;
      const windowState = yield* DesktopWindowState.DesktopWindowState;
      return yield* run({
        windowState,
        path: environment.windowStatePath,
        directory: environment.stateDir,
        fileSystem,
      });
    }).pipe(
      Effect.provide(
        DesktopWindowState.layer.pipe(
          Layer.provideMerge(environmentLayer),
          Layer.provide(screenLayer),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("DesktopWindowState", () => {
  it.effect("saves once after changes stop, and restores the result", () =>
    withState({}, ({ windowState, path, directory, fileSystem }) =>
      Effect.gen(function* () {
        const { window, state, emit } = makeWindow();
        yield* windowState.track(window);
        emit("resize");
        yield* TestClock.adjust(400);
        state.bounds = { x: 30, y: 40, width: 1300, height: 900 };
        emit("move");
        yield* TestClock.adjust(400);
        assert.isFalse(yield* fileSystem.exists(path));

        yield* TestClock.adjust(600);
        assert.deepEqual(yield* windowState.resolvePlacement, {
          width: 1300,
          height: 900,
          position: { x: 30, y: 40 },
          maximized: false,
        });
        assert.deepEqual(yield* fileSystem.readDirectory(directory), ["window-state.json"]);
      }),
    ),
  );

  it.effect("saves a pending change when the window closes", () =>
    withState({}, ({ windowState, path, fileSystem }) =>
      Effect.gen(function* () {
        const { window, state, emit } = makeWindow();
        yield* windowState.track(window);
        emit("close");
        assert.isFalse(yield* fileSystem.exists(path));

        state.maximized = true;
        emit("maximize");
        emit("close");
        emit("closed");
        assert.isTrue((yield* windowState.resolvePlacement).maximized);
      }),
    ),
  );

  it.effect("does not save the full-screen state", () =>
    withState({}, ({ windowState, path, fileSystem }) =>
      Effect.gen(function* () {
        const { window, state, emit } = makeWindow();
        yield* windowState.track(window);
        state.fullScreen = true;
        emit("resize");
        yield* TestClock.adjust(500);
        assert.isFalse(yield* fileSystem.exists(path));
      }),
    ),
  );

  it.effect("does not save or restore a position on Wayland", () =>
    withState({ canPosition: false }, ({ windowState }) =>
      Effect.gen(function* () {
        const { window, emit } = makeWindow();
        yield* windowState.track(window);
        emit("resize");
        emit("close");
        assert.deepEqual(yield* windowState.resolvePlacement, {
          width: 1200,
          height: 800,
          maximized: false,
        });
      }),
    ),
  );

  it.effect("uses the first-run size for a corrupt file", () =>
    withState({}, ({ windowState, path, directory, fileSystem }) =>
      Effect.gen(function* () {
        const firstRun = yield* windowState.resolvePlacement;
        yield* fileSystem.makeDirectory(directory, { recursive: true });
        for (const contents of ["", "{", "null", '{"width":"wide"}']) {
          yield* fileSystem.writeFileString(path, contents);
          assert.deepEqual(yield* windowState.resolvePlacement, firstRun);
        }
      }),
    ),
  );

  it.effect("keeps working when the state cannot be written", () =>
    withState({}, ({ windowState, directory, fileSystem }) =>
      Effect.gen(function* () {
        const { window, emit } = makeWindow();
        yield* fileSystem.writeFileString(directory, "not a directory");
        yield* windowState.track(window);
        emit("resize");
        emit("close");
        assert.equal((yield* windowState.resolvePlacement).maximized, false);
      }),
    ),
  );
});
