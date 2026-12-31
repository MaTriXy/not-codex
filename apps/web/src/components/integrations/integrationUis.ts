import type { IntegrationUi } from "./integrationUi";
import { loopyUi } from "./loopy/loopyUi";
import { openKrittUi } from "./openKritt/openKrittUi";

export const integrationUis: ReadonlyArray<IntegrationUi> = [loopyUi, openKrittUi];
