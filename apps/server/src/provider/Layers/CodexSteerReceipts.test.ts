import * as Effect from "effect/Effect";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import { makeCodexSteerReceipts } from "./CodexSteerReceipts.ts";

const completed = { id: "turn", status: "completed", items: [] };
const ack = Effect.succeed({ turnId: "turn" });

it.effect(
  "matches steer receipts before the RPC returns, on completion and only on the right turn",
  () =>
    Effect.gen(function* () {
      const r = makeCodexSteerReceipts();
      r.initialize("codex/0.166.0 (linux)");
      const item = { type: "userMessage", clientId: "early" };
      yield* r.track(
        "turn",
        "early",
        Effect.sync(() => {
          r.record("turn", item);
          r.record("turn", item);
          return { turnId: "turn" };
        }),
      );
      yield* r.track("turn", "final", ack);
      yield* r.track("turn", "missing", ack);
      r.record("other", { ...item, clientId: "missing" });
      r.record("turn", { type: "agentMessage", clientId: "missing" });
      expect(yield* r.complete({ ...completed, items: [{ ...item, clientId: "final" }] })).toEqual({
        readSteerIds: ["early", "final"],
        unreadSteerIds: ["missing"],
      });
      expect(yield* r.complete(completed)).toBeUndefined();
    }),
);

it.effect(
  "does not infer unread messages from legacy servers, errors or wrong acknowledgements",
  () =>
    Effect.gen(function* () {
      const r = makeCodexSteerReceipts();
      for (const version of ["unknown", "codex/0.165.0"]) {
        r.initialize(version);
        yield* r.track("turn", "old", ack);
        expect(yield* r.complete(completed)).toBeUndefined();
      }
      r.initialize("codex/1.0.0");
      yield* Effect.exit(r.track("turn", "rejected", Effect.fail("rejected")));
      yield* r.track("turn", "wrong", Effect.succeed({ turnId: "other" }));
      expect(yield* r.complete(completed)).toBeUndefined();
      for (const status of ["interrupted", "failed"]) {
        yield* r.track("turn", "stop", ack);
        expect(yield* r.complete({ ...completed, status })).toEqual({ unreadSteerIds: ["stop"] });
        expect(yield* r.complete(completed)).toBeUndefined();
      }
    }),
);
