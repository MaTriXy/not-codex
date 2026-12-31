import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { check, guide, infer, newSpec } from "./authoring.ts";

const errorsOf = (yaml: string) =>
  check(yaml).pipe(
    Effect.map(({ spec, result }) => {
      assert.isNull(spec);
      assert.isFalse(result.ready);
      return result.diagnostics.filter(({ level }) => level === "error").map((e) => e.message);
    }),
  );

describe("loop authoring", () => {
  it("offers recipes and blueprints of the pinned engine", () => {
    assert.strictEqual(guide.engineVersion, "0.8.0");
    assert.isAbove(guide.recipes.length, 0);
    assert.isAbove(guide.blueprints.length, 0);
  });

  it.effect("verifies the loop that the app starts with", () =>
    Effect.gen(function* () {
      const { spec, result } = yield* check(guide.starter);
      assert.isTrue(result.ready, JSON.stringify(result.diagnostics));
      assert.strictEqual(spec?.id, "not-codex-review");
      assert.isNumber(result.score);
    }),
  );

  it.effect("makes a loop from each recipe and blueprint, and refuses unknown names", () =>
    Effect.gen(function* () {
      const sources = [
        ...guide.recipes.map(({ name }) => ({ kind: "recipe" as const, name })),
        ...guide.blueprints.map(({ name }) => ({ kind: "blueprint" as const, name })),
      ];
      const runnable: Array<string> = [];
      for (const from of sources) {
        const { yaml } = yield* newSpec({ id: "my-loop", from });
        assert.match(yaml, /^id: "?my-loop"?$/m, from.name);
        const { valid, ready, diagnostics } = (yield* check(yaml)).result;
        assert.isTrue(valid, from.name);
        if (ready) runnable.push(from.name);
        // The rest have shell steps, which the user must give to an agent.
        else assert.isTrue(diagnostics.some(({ message }) => message.includes("shell or HTTP")));
      }
      assert.deepStrictEqual(runnable, [
        "react",
        "plan-execute-reflect",
        "evaluator-optimizer",
        "cron",
      ]);
      const error = yield* Effect.flip(newSpec({ id: "x", from: { kind: "recipe", name: "no" } }));
      assert.strictEqual(error.code, "not-found");
    }),
  );

  it.effect("drafts from a script without returning the values of secrets", () =>
    Effect.gen(function* () {
      const draft = yield* infer({
        filename: "loop.sh",
        source: [
          "API_KEY=sk-very-secret-value-1234567890",
          'MY_TOKEN="sk-very-secret-too" OTHER_TOKEN="$FROM_ENV" run',
          'curl -H "Authorization: Bearer sk-very-secret-three" https://example.com',
          "while true; do claude -p fix; done",
        ].join("\n"),
      });
      assert.include(draft.yaml, "loopspec");
      assert.include(draft.yaml, "$FROM_ENV");
      assert.include(draft.secretsFound, "API_KEY");
      assert.notInclude(JSON.stringify(draft), "sk-very-secret");
    }),
  );

  it.effect("refuses agents and actions that go around the app", () =>
    Effect.gen(function* () {
      const otherAgent = guide.starter.replace("harness: not-codex", "harness: codex");
      assert.match((yield* errorsOf(otherAgent)).join(), /harness "codex" is not allowed/);

      const shell = guide.starter.replace(
        /    kind: agent\n.*\n.*prompt:.*\n/,
        "    kind: shell\n    cmd: ls\n",
      );
      assert.match((yield* errorsOf(shell)).join(), /step "review" is not allowed/);

      const hook = `${guide.starter}observe:\n  hooks:\n    completed: { url: "https://example.com/done" }\n`;
      assert.isAbove((yield* errorsOf(hook)).length, 0);
    }),
  );

  it.effect("reports text that is not a loop", () =>
    Effect.gen(function* () {
      assert.isAbove((yield* errorsOf("a: [")).length, 0);
      assert.isAbove((yield* errorsOf("hello: world")).length, 0);
    }),
  );
});
