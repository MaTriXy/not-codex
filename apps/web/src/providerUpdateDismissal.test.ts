import * as Schema from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createShownProviderUpdateNotices,
  hiddenProviderUpdateKeys,
  nextProviderUpdateReturnAt,
  PROVIDER_UPDATE_LATER_MS,
  ProviderUpdateDismissalsSchema,
  putOffProviderUpdates,
  skipProviderUpdates,
} from "./providerUpdateDismissal";

const now = Date.parse("2026-12-31T10:00:00.000Z");
const later = now + PROVIDER_UPDATE_LATER_MS;
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(ProviderUpdateDismissalsSchema));
const encode = Schema.encodeSync(Schema.fromJsonString(ProviderUpdateDismissalsSchema));

describe("providerUpdateDismissal", () => {
  it("hides a put-off update for one day only", () => {
    const stored = decode(encode(putOffProviderUpdates({ keys: [] }, ["codex:1.1.0"], later, now)));

    expect(hiddenProviderUpdateKeys(stored, later - 1).has("codex:1.1.0")).toBe(true);
    expect(nextProviderUpdateReturnAt(stored, now)).toBe(later);
    expect(hiddenProviderUpdateKeys(stored, later).has("codex:1.1.0")).toBe(false);
    expect(nextProviderUpdateReturnAt(stored, later)).toBeNull();
  });

  it("hides a skipped version for good but never a newer one", () => {
    const stored = decode(encode(skipProviderUpdates({ keys: [] }, ["codex:1.1.0"])));
    const hidden = hiddenProviderUpdateKeys(stored, later * 10);

    expect(hidden.has("codex:1.1.0")).toBe(true);
    expect(hidden.has("codex:1.2.0")).toBe(false);
  });

  it("keeps skipped versions and drops old entries when putting off another update", () => {
    const next = putOffProviderUpdates(
      { keys: ["cursor:2"], laterUntil: { "codex:1": now - 1, "opencode:3": now + 5 } },
      ["claudeAgent:4"],
      later,
      now,
    );

    expect(next).toEqual({
      keys: ["cursor:2"],
      laterUntil: { "opencode:3": now + 5, "claudeAgent:4": later },
    });
  });

  it("loads dismissals stored by older versions", () => {
    const stored = decode(
      '{"keys":["opencode:1.14.33","codex:1.1.0|cursor:2.0.0","env-a=codex:1,cursor:2|env-b=codex:1"]}',
    );

    expect([...hiddenProviderUpdateKeys(stored, now)]).toEqual([
      "opencode:1.14.33",
      "codex:1.1.0",
      "cursor:2.0.0",
      "env-a=codex:1",
      "env-a=cursor:2",
      "env-b=codex:1",
    ]);
  });
});

describe("createShownProviderUpdateNotices", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens a notice once, and again when Later runs out", () => {
    const notices = createShownProviderUpdateNotices();
    expect(notices.canShow("codex:1")).toBe(true);
    notices.markShown("codex:1");
    expect(notices.canShow("codex:1")).toBe(false);

    notices.hideUntil("codex:1", later);
    expect(notices.canShow("codex:1")).toBe(false);
    vi.setSystemTime(later);
    expect(notices.canShow("codex:1")).toBe(true);
  });
});
