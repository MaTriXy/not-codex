// oxlint-disable effecttsgo/node-builtin-import -- Runs before the app's Effect services, which write into the state folder.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { holdsEarlierData } from "@notcodex/shared/earlierData";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import * as ElectronApp from "../electron/ElectronApp.ts";
import { applyLanguage, m } from "../i18n/messages.ts";
import { resolveDesktopBaseDir, resolveDesktopStateDir } from "./DesktopStatePaths.ts";

function currentStateDir(): string {
  const joinPath = NodePath.join;
  const notCodexHome = Option.fromUndefinedOr(process.env.NOT_CODEX_HOME);
  return resolveDesktopStateDir({
    baseDir: resolveDesktopBaseDir({ homeDirectory: NodeOS.homedir(), joinPath, notCodexHome }),
    isDevelopment: Boolean(process.env.VITE_DEV_SERVER_URL?.trim()),
    joinPath,
    notCodexHome,
  });
}

/**
 * In a folder of the earlier Not Codex app, shows why the app cannot start and quits. The server
 * refuses that folder too, but by then the desktop app has written settings, logs and caches there.
 */
export function stopOnEarlierData(): boolean {
  const stateDir = currentStateDir();
  if (!holdsEarlierData(stateDir)) return false;
  // Electron's default profile is the one of the earlier app.
  Electron.app.setPath("userData", NodePath.join(Electron.app.getPath("appData"), "notcodex-v2"));
  void Electron.app.whenReady().then(async () => {
    await Effect.runPromise(applyLanguage("system").pipe(Effect.provide(ElectronApp.layer))).catch(
      () => undefined,
    );
    Electron.dialog.showErrorBox(
      m(msg("Not Codex could not start")),
      [
        m(
          msg`The folder ${{ stateDir }} holds the data of an earlier Not Codex app. This version cannot read that data and did not change it.`,
        ),
        m(
          msg`To start with an empty app, rename the folder, for example to ${{ newName: `${NodePath.basename(stateDir)}-old` }}. Then open Not Codex again.`,
        ),
        m(
          msg(
            "To keep the earlier app working in the same place, set NOT_CODEX_HOME to another folder for this version.",
          ),
        ),
      ].join("\n\n"),
    );
    Electron.app.exit(1);
  });
  return true;
}
