import { expect, it } from "@effect/vitest";
import { HostProcessPlatform } from "@notcodex/shared/hostProcess";
import * as Effect from "effect/Effect";
import { ProviderNetwork, ownsListener, watchProviderNetwork } from "./ProviderNetwork.ts";

const card = (address: string, mac = "01:02:03:04:05:06") => ({
  address,
  mac,
  netmask: "255.255.255.0",
  family: "IPv4" as const,
  internal: false,
  cidr: null,
});

it.effect(
  "keeps the first available route across outages and switches between connected cards",
  () => {
    let address: string | undefined;
    let interfaces = [card("192.0.2.2"), card("192.0.2.3")];
    let scans = 0;
    return Effect.gen(function* () {
      const changed = yield* watchProviderNetwork(() => 42);
      address = "192.0.2.2";
      expect(yield* changed).toBe(false);
      address = undefined;
      expect(yield* changed).toBe(false);
      address = "192.0.2.3";
      expect(yield* changed).toBe(false);
      expect(scans).toBe(0);
      interfaces = [card(address)];
      expect(yield* changed).toBe(true);
      expect(yield* changed).toBe(true);
      address = "192.0.2.2";
      expect(yield* changed).toBe(false);
      expect(scans).toBe(2);
    }).pipe(
      Effect.provideService(HostProcessPlatform, "linux"),
      Effect.provideService(ProviderNetwork, {
        address: Effect.sync(() => address),
        interfaces: () => ({ en0: interfaces }),
        hasListener: async () => {
          scans++;
          return false;
        },
      }),
    );
  },
);

it.effect.each(["tunnel", "listener", "restricted", "scan failed", "windows"] as const)(
  "protects the session unless the route is lost and the process is idle (%s)",
  (state) => {
    let address = "192.0.2.2";
    let reads = 0;
    return Effect.gen(function* () {
      const changed = yield* watchProviderNetwork(() => 101);
      address = "192.0.2.3";
      expect(yield* changed).toBe(state === "tunnel");
      expect(reads).toBe(state === "windows" ? 0 : 2);
    }).pipe(
      Effect.provideService(HostProcessPlatform, state === "windows" ? "win32" : "darwin"),
      Effect.provideService(ProviderNetwork, {
        address: Effect.sync(() => {
          reads++;
          return address;
        }),
        interfaces: () => {
          if (state === "restricted") throw new Error("blocked");
          return { en0: [card("192.0.2.2")], utun: [card(address, "00:00:00:00:00:00")] };
        },
        hasListener: async () => {
          if (state === "scan failed") throw new Error("scan blocked");
          return state === "listener";
        },
      }),
    );
  },
);

it("protects listening descendants and ignores unrelated development servers", () => {
  const rows = " 10 1\n 20 10\n 30 20\n 40 1\n";
  expect(ownsListener(10, rows, [30])).toBe(true);
  expect(ownsListener(10, rows, [10])).toBe(true);
  expect(ownsListener(10, rows, [40])).toBe(false);
  expect(ownsListener(11, rows, [])).toBe(true);
});
