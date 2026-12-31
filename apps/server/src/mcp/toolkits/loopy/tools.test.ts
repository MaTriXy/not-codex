import * as Tool from "effect/ai/Tool";
import * as Context from "effect/Context";
import { expect, it } from "vite-plus/test";

import { LoopyToolkit } from "./tools.ts";

it("offers only tools that read, and none that starts a loop", () => {
  const tools: ReadonlyArray<Tool.Any> = Object.values(LoopyToolkit.tools);
  expect(tools.map(({ name }) => name)).toEqual([
    "notcodex_loop_guide",
    "notcodex_loop_new",
    "notcodex_loop_infer",
    "notcodex_loop_verify",
  ]);
  for (const { annotations } of tools) {
    expect(Context.get(annotations, Tool.Readonly)).toBe(true);
    expect(Context.get(annotations, Tool.Destructive)).toBe(false);
    expect(Context.get(annotations, Tool.OpenWorld)).toBe(false);
  }
});
