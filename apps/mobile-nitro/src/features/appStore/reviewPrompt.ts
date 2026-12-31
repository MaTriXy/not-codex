import { createReviewPrompt } from "@notcodex/client-runtime/app-store";

import { notCodexPlatform } from "../../platform/native.ts";
import {
  preferencesLoadedAtom,
  readPreferences,
  savePreferences,
} from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";

export const reviewPrompt = createReviewPrompt({
  load: () =>
    appAtomRegistry.get(preferencesLoadedAtom) ? readPreferences().reviewPrompt : undefined,
  save: (history) => void savePreferences({ reviewPrompt: history }),
  requestReview: () => notCodexPlatform().requestReview(),
});
