// @effect-diagnostics nodeBuiltinImport:off - The final save runs in the
// window's synchronous "close" event, after which the process may exit.
import * as NodeFS from "node:fs";

import type * as Electron from "electron";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as ElectronScreen from "../electron/ElectronScreen.ts";
import {
  FALLBACK_WINDOW_SIZE,
  resolveWindowPlacement,
  type SavedWindowState,
  type WindowPlacement,
} from "./windowPlacement.ts";

const SAVE_DEBOUNCE_MS = 500;

const SavedWindowStateJson = Schema.fromJsonString(
  Schema.Struct({
    width: Schema.Finite,
    height: Schema.Finite,
    position: Schema.optional(Schema.Struct({ x: Schema.Finite, y: Schema.Finite })),
    maximized: Schema.Boolean,
  }),
);
const decodeSavedWindowState = Schema.decodeEffect(SavedWindowStateJson);
const encodeSavedWindowState = Schema.encodeSync(SavedWindowStateJson);

const { logWarning } = makeComponentLogger("desktop-window-state");

export class DesktopWindowState extends Context.Service<
  DesktopWindowState,
  {
    /** Where to open the main window. Falls back to defaults and never fails. */
    readonly resolvePlacement: Effect.Effect<WindowPlacement>;
    /** Saves size, position and maximized state while the window changes. */
    readonly track: (window: Electron.BrowserWindow) => Effect.Effect<void>;
  }
>()("@notcodex/desktop/window/DesktopWindowState") {}

function replaceFile(filePath: string, contents: string): void {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  try {
    NodeFS.writeFileSync(temporaryPath, contents);
    NodeFS.renameSync(temporaryPath, filePath);
  } catch (cause) {
    NodeFS.rmSync(temporaryPath, { force: true });
    throw cause;
  }
}

export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronScreen = yield* ElectronScreen.ElectronScreen;
  const fileSystem = yield* FileSystem.FileSystem;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const statePath = environment.windowStatePath;

  const readSaved: Effect.Effect<SavedWindowState | null> = fileSystem
    .readFileString(statePath)
    .pipe(
      Effect.flatMap(decodeSavedWindowState),
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.succeed(null)
            : logWarning("could not read the saved window state", { cause }).pipe(Effect.as(null)),
        SchemaError: (cause) =>
          logWarning("ignored an invalid saved window state", { cause }).pipe(Effect.as(null)),
      }),
    );

  const resolvePlacement = Effect.gen(function* () {
    const saved = yield* readSaved;
    const workAreas = yield* electronScreen.workAreas.pipe(
      Effect.map(Option.some),
      Effect.catch((cause) =>
        logWarning("could not read the connected displays", { cause }).pipe(
          Effect.as(Option.none<ElectronScreen.ScreenWorkAreas>()),
        ),
      ),
    );
    if (Option.isNone(workAreas)) return { ...FALLBACK_WINDOW_SIZE, maximized: false };
    return resolveWindowPlacement({
      primary: workAreas.value.primary,
      workAreas: workAreas.value.all,
      saved,
      canPosition: yield* electronScreen.canPositionWindows,
    });
  }).pipe(Effect.withSpan("desktop.windowState.resolvePlacement"));

  const track = Effect.fn("desktop.windowState.track")(function* (window: Electron.BrowserWindow) {
    const canPosition = yield* electronScreen.canPositionWindows;
    let lastWritten: string | undefined;
    let dirty = false;
    let changedWhileWaiting = false;
    let saveFiber: Fiber.Fiber<void> | undefined;

    const save = () => {
      if (!dirty || window.isDestroyed()) return;
      // Neither mode is restored, and both hide the real maximized state. The
      // events that end them trigger the next save.
      if (window.isFullScreen() || window.isMinimized()) return;
      dirty = false;
      try {
        const { x, y, width, height } = window.getNormalBounds();
        const contents = encodeSavedWindowState({
          width,
          height,
          ...(canPosition ? { position: { x, y } } : {}),
          maximized: window.isMaximized(),
        });
        if (contents === lastWritten) return;
        NodeFS.mkdirSync(environment.stateDir, { recursive: true });
        replaceFile(statePath, contents);
        lastWritten = contents;
      } catch (cause) {
        runFork(logWarning("could not save the window state", { cause }));
      }
    };

    // Resize and move fire for every step of a drag. One waiting fiber absorbs
    // them all, and it saves after the first quiet interval.
    const saveWhenQuiet = Effect.gen(function* () {
      do {
        changedWhileWaiting = false;
        yield* Effect.sleep(SAVE_DEBOUNCE_MS);
      } while (changedWhileWaiting);
      saveFiber = undefined;
      save();
    });
    const scheduleSave = () => {
      dirty = true;
      changedWhileWaiting = true;
      saveFiber ??= runFork(saveWhenQuiet);
    };

    window.on("resize", scheduleSave);
    window.on("move", scheduleSave);
    window.on("maximize", scheduleSave);
    window.on("unmaximize", scheduleSave);
    window.on("restore", scheduleSave);
    window.on("leave-full-screen", scheduleSave);
    window.on("close", save);
    window.on("closed", () => {
      if (saveFiber) runFork(Fiber.interrupt(saveFiber));
      saveFiber = undefined;
    });
  });

  return DesktopWindowState.of({ resolvePlacement, track });
});

export const layer = Layer.effect(DesktopWindowState, make);
