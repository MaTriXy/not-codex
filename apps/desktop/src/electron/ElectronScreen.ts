import { HostProcessEnvironment, HostProcessPlatform } from "@notcodex/shared/hostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as Electron from "electron";

export interface ScreenWorkAreas {
  readonly primary: Electron.Rectangle;
  readonly all: readonly Electron.Rectangle[];
}

export class ElectronScreenReadError extends Schema.TaggedErrorClass<ElectronScreenReadError>()(
  "ElectronScreenReadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to read the connected displays.";
  }
}

export class ElectronScreen extends Context.Service<
  ElectronScreen,
  {
    /** Work areas of the connected displays. Only valid after the app is ready. */
    readonly workAreas: Effect.Effect<ScreenWorkAreas, ElectronScreenReadError>;
    /** Wayland clients can neither read nor set their window position. */
    readonly canPositionWindows: Effect.Effect<boolean>;
  }
>()("@notcodex/desktop/electron/ElectronScreen") {}

export function isWaylandSession(input: {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly ozonePlatform: string;
}): boolean {
  if (input.platform !== "linux") return false;
  if (input.ozonePlatform === "wayland") return true;
  if (input.ozonePlatform === "x11") return false;
  return input.env.XDG_SESSION_TYPE === "wayland" || Boolean(input.env.WAYLAND_DISPLAY);
}

export const make = Effect.gen(function* () {
  const platform = yield* HostProcessPlatform;
  const env = yield* HostProcessEnvironment;

  return ElectronScreen.of({
    workAreas: Effect.try({
      try: () => ({
        primary: Electron.screen.getPrimaryDisplay().workArea,
        all: Electron.screen.getAllDisplays().map((display) => display.workArea),
      }),
      catch: (cause) => new ElectronScreenReadError({ cause }),
    }),
    canPositionWindows: Effect.sync(
      () =>
        !isWaylandSession({
          platform,
          env,
          ozonePlatform: Electron.app.commandLine.getSwitchValue("ozone-platform"),
        }),
    ),
  });
});

export const layer = Layer.effect(ElectronScreen, make);
