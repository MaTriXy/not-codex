// oxlint-disable effecttsgo/node-builtin-import -- The desktop app checks this before its Effect services exist.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/**
 * True for a state folder of the earlier Not Codex app. That app wrote `state.sqlite` with other
 * migrations under the same numbers, and settings and secrets under the same names. This version
 * writes `statev2.sqlite` and never `state.sqlite`.
 */
export const holdsEarlierData = (stateDir: string): boolean =>
  NodeFS.existsSync(NodePath.join(stateDir, "state.sqlite")) &&
  !NodeFS.existsSync(NodePath.join(stateDir, "statev2.sqlite"));
