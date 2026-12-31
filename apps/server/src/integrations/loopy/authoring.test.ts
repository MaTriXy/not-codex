import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, layer } from "@effect/vitest";
import type { LoopyInferInput } from "@notcodex/contracts/integrations/loopy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { guide, newSpec } from "./authoring.ts";
import * as LoopyAuthoring from "./LoopyAuthoring.ts";

const check = (yaml: string) =>
  LoopyAuthoring.LoopyAuthoring.pipe(Effect.flatMap((authoring) => authoring.check({ yaml })));
const infer = (input: LoopyInferInput) =>
  LoopyAuthoring.LoopyAuthoring.pipe(Effect.flatMap((authoring) => authoring.infer(input)));

const errorsOf = (yaml: string) =>
  check(yaml).pipe(
    Effect.map((result) => {
      assert.isFalse(result.ready);
      return result.diagnostics.filter(({ level }) => level === "error").map((e) => e.message);
    }),
  );

layer(LoopyAuthoring.layer.pipe(Layer.provide(NodeServices.layer)), { excludeTestServices: true })(
  "loop authoring",
  (it) => {
    it("offers recipes and blueprints of the pinned engine", () => {
      assert.strictEqual(guide.engineVersion, "0.8.0");
      assert.isAbove(guide.recipes.length, 0);
      assert.isAbove(guide.blueprints.length, 0);
    });

    it.effect("verifies the loop that the app starts with", () =>
      Effect.gen(function* () {
        const result = yield* check(guide.starter);
        assert.isTrue(result.ready, JSON.stringify(result.diagnostics));
        // Our own example must not teach what its own check advises against.
        assert.notInclude(JSON.stringify(result.diagnostics), "caps.budget");
        assert.strictEqual(result.name, "Not Codex review loop");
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
          const { valid, ready, diagnostics } = yield* check(yaml);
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
        const error = yield* Effect.flip(
          newSpec({ id: "x", from: { kind: "recipe", name: "no" } }),
        );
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

    it.effect("checks a loop of many rounds quickly", () =>
      Effect.gen(function* () {
        const yaml = guide.starter
          .replace("max_iterations: 2", "max_iterations: 5000")
          .replace("agent_runs >= 1", "agent_runs >= 4000");
        const result = yield* check(yaml);
        assert.isTrue(result.ready, JSON.stringify(result.diagnostics));
        assert.isTrue(result.diagnostics.some(({ message }) => message.includes("can do 5000")));
      }),
    );

    it.effect("ends a check that never ends, while the server keeps working", () =>
      Effect.gen(function* () {
        // Ten nested rounds over ten items are ten billion pretend steps.
        let steps = "{ id: s, kind: agent, harness: not-codex, prompt: x, on_done: { incr: n } }";
        for (let depth = 0; depth < 10; depth += 1) {
          steps = `{ id: r${depth}, kind: reduce, over: inputs.items, body: [${steps}] }`;
        }
        const yaml = `loopspec: "0.1"
id: endless
pattern: map-reduce
inputs: { items: { type: json, default: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] } }
state: { store: journal, vars: { n: { type: int, init: 0 } } }
body: [${steps}]
terminate: { signal: state-predicate, until: "\${state.n >= 1}" }
caps: { max_iterations: 1, on_cap_exceeded: fail }
`;
        const before = performance.eventLoopUtilization();
        const error = yield* Effect.flip(check(yaml));
        assert.strictEqual(error.code, "invalid-spec");
        assert.match(error.reason, /could not finish/);
        assert.isBelow(performance.eventLoopUtilization(before).active, 1_000);
      }),
    );

    it.effect("reports text that is not a loop", () =>
      Effect.gen(function* () {
        assert.isAbove((yield* errorsOf("a: [")).length, 0);
        assert.isAbove((yield* errorsOf("hello: world")).length, 0);
      }),
    );
  },
);
