// @effect-diagnostics nodeBuiltinImport:off - Loopback HTTP exercises both the SDK and Effect clients.
import * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { OpenCodeSettings } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { expect, it } from "@effect/vitest";

import { checkOpenCodeProviderStatus } from "./Layers/OpenCodeProvider.ts";
import { OpenCodeRuntimeLive } from "./opencodeRuntime.ts";
import * as Owner from "./OpenCodeServerOwner.ts";

const decodeSettings = Schema.decodeSync(OpenCodeSettings);
const probe = Effect.fn("probe")(function* (
  input: { info?: unknown; broken?: boolean; unauthorized?: boolean } = {},
) {
  const requests: Array<{
    path: string;
    directory: string | null;
    authorization: string | undefined;
  }> = [];
  let reads = 0;
  const model = {
    providerID: "company",
    id: "vendor/model",
    name: "Zed",
    variants: [{ id: "high" }],
  };
  const server = NodeHttp.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    requests.push({
      path: url.pathname,
      directory: url.searchParams.get("location[directory]"),
      authorization: req.headers.authorization,
    });
    if (input.unauthorized) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end('{"message":"Unauthorized"}');
      return;
    }
    if (!url.pathname.startsWith("/api/")) {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>OpenCode</html>");
      return;
    }
    res.setHeader("Content-Type", "application/json");
    switch (url.pathname) {
      case "/api/info":
        res.end(JSON.stringify(input.info ?? { version: "2.5.1", pid: 32 }));
        break;
      case "/api/model": {
        reads++;
        res.end(
          JSON.stringify({
            data: input.broken
              ? [{}]
              : reads === 1
                ? []
                : [{ ...model, name: "Alpha", id: "alpha" }, model],
          }),
        );
        break;
      }
      case "/api/model/default":
        res.end(JSON.stringify({ data: model }));
        break;
      case "/api/provider":
        res.end(JSON.stringify({ data: [{ id: "company", name: "Company" }] }));
        break;
      case "/api/skill":
        res.end(
          JSON.stringify({
            data: [
              { id: "review", name: "Review", path: "/builtin/review.md", content: "private" },
            ],
          }),
        );
        break;
      case "/api/command":
        res.end(JSON.stringify({ data: [{ name: "run" }, { name: "run" }] }));
        break;
      default:
        res.writeHead(404);
        res.end();
    }
  });
  yield* Effect.acquireRelease(
    Effect.promise(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))),
    () => Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  const settings = decodeSettings({
    enabled: true,
    serverUrl: "http://127.0.0.1:" + address.port,
    serverPassword: "test",
    customModels: ["custom/model"],
  });
  const cwd = process.cwd();
  const snapshot = yield* Effect.scoped(
    Effect.gen(function* () {
      const owner = yield* Owner.make({ binaryPath: "unavailable", directory: cwd });
      return yield* checkOpenCodeProviderStatus(settings, cwd).pipe(
        Effect.provideService(Owner.OpenCodeServerOwner, owner),
      );
    }),
  ).pipe(Effect.provide(OpenCodeRuntimeLive.pipe(Layer.provide(NodeServices.layer))));
  return { snapshot, requests, reads };
});
it.live(
  "reads the verified OpenCode 2 directory catalog, retries a cold list and keeps its default",
  () =>
    Effect.gen(function* () {
      const { snapshot, requests, reads } = yield* probe();
      expect(snapshot.version).toBe("2.5.1");
      expect(reads).toBeGreaterThan(1);
      expect(snapshot.models).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            slug: "company/vendor/model",
            subProvider: "Company",
            isDefault: true,
          }),
          expect.objectContaining({ slug: "custom/model", isCustom: true }),
        ]),
      );
      expect(snapshot.skills).toEqual([
        expect.objectContaining({ name: "review", path: "skill://review" }),
      ]);
      expect(snapshot.skills[0]).not.toHaveProperty("content");
      expect(snapshot.status).toBe("warning");
      expect(snapshot.message).toContain("Interactive sessions");
      expect(snapshot.slashCommands.map((c) => c.name)).toEqual(["run"]);
      expect(
        requests.filter((r) => r.path === "/api/model").every((r) => r.directory === process.cwd()),
      ).toBe(true);
      expect(requests.every((r) => r.authorization === "Basic " + btoa("opencode:test"))).toBe(
        true,
      );
    }),
);
for (const info of [
  { version: "2.1.0" },
  { version: "invalid", pid: 3 },
  { version: "1.16.0", pid: 3 },
]) {
  it.live("rejects an unrelated info response " + JSON.stringify(info), () =>
    Effect.gen(function* () {
      const { snapshot, reads } = yield* probe({ info });
      expect(snapshot.status).toBe("error");
      expect(reads).toBe(0);
    }),
  );
}
it.live("treats malformed catalog data as a failed probe", () =>
  Effect.gen(function* () {
    const { snapshot, reads } = yield* probe({ broken: true });
    expect(reads).toBeGreaterThan(0);
    expect(snapshot.status).toBe("error");
  }),
);
it.live("does not try a second protocol on unauthorized responses", () =>
  Effect.gen(function* () {
    const { snapshot, requests } = yield* probe({ unauthorized: true });
    expect(snapshot.status).toBe("error");
    expect(requests).toHaveLength(1);
  }),
);
