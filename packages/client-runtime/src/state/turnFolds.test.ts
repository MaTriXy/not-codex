import { TurnId } from "@notcodex/contracts";
import { expect, it } from "vite-plus/test";
import { initialTurnFolds, toggleTurnFold, updateTurnFolds } from "./turnFolds.ts";

const running = { turnId: TurnId.make("first"), state: "running" } as const;
const interrupted = { ...running, state: "interrupted" } as const;
const completed = { ...running, state: "completed" } as const;
const next = { ...running, turnId: TurnId.make("next") };
it("retains an explicitly expanded completed turn when a new run starts", () => {
  const manual = toggleTurnFold(initialTurnFolds, running.turnId);
  expect(updateTurnFolds(manual, completed, next)).toBe(manual);
  expect(manual.expandedTurnIds.has(running.turnId)).toBe(true);
  expect(initialTurnFolds.expandedTurnIds.size).toBe(0);
});

it("only closes the automatically opened interruption on the next run", () => {
  const other = TurnId.make("earlier");
  const existing = toggleTurnFold(initialTurnFolds, other);
  const automatic = updateTurnFolds(existing, running, interrupted);
  expect(automatic.expandedTurnIds.has(running.turnId)).toBe(true);
  expect([...updateTurnFolds(automatic, interrupted, next).expandedTurnIds]).toEqual([other]);
  expect(updateTurnFolds(existing, completed, interrupted)).toBe(existing);
});

it("a manual reopen takes ownership of an interrupted turn", () => {
  const automatic = updateTurnFolds(initialTurnFolds, running, interrupted);
  const closed = toggleTurnFold(automatic, running.turnId);
  const manual = toggleTurnFold(closed, running.turnId);
  expect(updateTurnFolds(manual, interrupted, next)).toBe(manual);
  expect(updateTurnFolds(manual, running, interrupted)).toBe(manual);
});
