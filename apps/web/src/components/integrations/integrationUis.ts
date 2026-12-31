import type { IntegrationUi } from "./integrationUi";
import { loopAnyUi } from "./loopany/loopAnyUi";
import { loopyUi } from "./loopy/loopyUi";
import { openKrittUi } from "./openKritt/openKrittUi";

const ALL: ReadonlyArray<IntegrationUi | null> = [loopyUi, loopAnyUi, openKrittUi];

export const integrationUis = ALL.filter((ui) => ui !== null);
