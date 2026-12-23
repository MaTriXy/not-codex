import { AtomRegistry } from "effect/unstable/reactivity";
import { expect, it } from "vite-plus/test";
import { armFreshSession, disarmFreshSession, freshSessionArms } from "./threads.ts";
import { isClearComposerCommand } from "@notcodex/shared/composerTrigger";

it("only arms a fresh session for the complete command", () => {
  expect(isClearComposerCommand("  /CLEAR ")).toBe(true);
  expect(isClearComposerCommand("/clear my cache")).toBe(false);
  expect(isClearComposerCommand("explain /clear")).toBe(false);
});

it("keeps a newer arm and other threads intact when a send completes", () => {
  const registry = AtomRegistry.make();
  try {
    armFreshSession(registry, "a");
    const first = registry.get(freshSessionArms).get("a")!;
    armFreshSession(registry, "b");
    armFreshSession(registry, "a");
    const latest = registry.get(freshSessionArms).get("a")!;
    disarmFreshSession(registry, "a", first);
    expect(registry.get(freshSessionArms).get("a")).toBe(latest);
    disarmFreshSession(registry, "a", latest);
    expect([...registry.get(freshSessionArms).keys()]).toEqual(["b"]);
  } finally {
    registry.dispose();
  }
});
