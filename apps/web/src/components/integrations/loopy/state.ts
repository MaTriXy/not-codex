import { createLoopyEnvironmentAtoms } from "@notcodex/client-runtime/integrations/loopy";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../../connection/runtime";

export const loopyEnvironment = createLoopyEnvironmentAtoms(connectionAtomRuntime);

/** The loop being written, or null before the first edit. Kept while the app is open, so that leaving Settings does not lose it. */
export const loopDraftAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-loopy-draft"),
);
