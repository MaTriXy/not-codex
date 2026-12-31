import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  hiddenProviderUpdateKeys,
  nextProviderUpdateReturnAt,
  PROVIDER_UPDATE_LATER_MS,
  ProviderUpdateDismissals,
  putOffProviderUpdate,
  restoreProviderUpdate,
  skipProviderUpdate,
} from "./providerUpdateDismissal";

const now = Date.parse("2026-12-31T10:00:00.000Z");
const later = now + PROVIDER_UPDATE_LATER_MS;
const json = Schema.fromJsonString(ProviderUpdateDismissals);
const stored = (value: ProviderUpdateDismissals) =>
  Schema.decodeSync(json)(Schema.encodeSync(json)(value));

describe("provider update dismissals", () => {
  it("hides a put-off update for one day only", () => {
    const value = stored(putOffProviderUpdate({ keys: [] }, "codex:1.1.0", now));
    expect(hiddenProviderUpdateKeys(value, later - 1).has("codex:1.1.0")).toBe(true);
    expect(nextProviderUpdateReturnAt(value, now)).toBe(later);
    expect(hiddenProviderUpdateKeys(value, later).has("codex:1.1.0")).toBe(false);
    expect(nextProviderUpdateReturnAt(value, later)).toBeNull();
  });

  it("hides a skipped version for good but never a newer one", () => {
    const hidden = hiddenProviderUpdateKeys(
      stored(skipProviderUpdate({ keys: [] }, "codex:1.1.0", now)),
      later * 10,
    );
    expect([...hidden]).toEqual(["codex:1.1.0"]);
  });

  it("lets the last choice win and drops updates that already returned", () => {
    const putOff = putOffProviderUpdate(
      { keys: ["cursor:2"], laterUntil: { "codex:1": now - 1 } },
      "claudeAgent:4",
      now,
    );
    expect(putOff).toEqual({ keys: ["cursor:2"], laterUntil: { "claudeAgent:4": later } });
    expect(skipProviderUpdate(putOff, "claudeAgent:4", now)).toEqual({
      keys: ["cursor:2", "claudeAgent:4"],
      laterUntil: {},
    });
    expect(restoreProviderUpdate(putOff, "cursor:2", now).keys).toEqual([]);
  });

  it("reads the choices saved before Later existed", () => {
    const value = Schema.decodeSync(json)('{"keys":["codex:1.1.0"]}');
    expect(hiddenProviderUpdateKeys(value, now).has("codex:1.1.0")).toBe(true);
  });
});
