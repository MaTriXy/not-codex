import * as NodeAssert from "node:assert/strict";

import * as NodeServices from "@effect/platform-node/NodeServices";
import type { OpencodeClient } from "@opencode-ai/sdk/v2";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import {
  HostProcessEnvironment,
  HostProcessExecutablePath,
  HostProcessPlatform,
} from "@notcodex/shared/hostProcess";

import { OpenCodeRuntime, OpenCodeRuntimeLive } from "./opencodeRuntime.ts";

const testLayer = OpenCodeRuntimeLive.pipe(Layer.provideMerge(NodeServices.layer));

it.layer(testLayer)("OpenCodeRuntime inventory", (it) => {
  it.effect("authenticates a spawned server and keeps both pipes draining after readiness", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-opencode-serve-" });
      const isWindows = (yield* HostProcessPlatform) === "win32";
      const binaryPath = path.join(directory, isWindows ? "opencode.cmd" : "opencode");
      const scriptPath = path.join(directory, "serve.mjs");
      yield* fs.writeFileString(
        scriptPath,
        [
          'import {createServer} from "node:http";',
          'const port = Number(process.argv.find(a=>a.startsWith("--port=")).slice(7));',
          "const password = process.env.OPENCODE_SERVER_PASSWORD;",
          'const expected = "Basic " + Buffer.from("opencode:" + password).toString("base64");',
          "const server = createServer((req,res) => {",
          "  if (!password || req.headers.authorization !== expected) { res.writeHead(401);res.end();return; }",
          '  const data = "x".repeat(1024 * 1024);',
          "  process.stdout.write(data, () => process.stderr.write(data, () => {",
          '    res.writeHead(200,{"Content-Type":"application/json"});',
          '    res.end(JSON.stringify({healthy:true,version:"2.5.1"}));',
          "  }));",
          "});",
          'server.listen(port,"127.0.0.1",()=>console.log("server listening on http://127.0.0.1:"+port));',
        ].join("\n"),
      );
      yield* fs.writeFileString(
        binaryPath,
        isWindows
          ? '@echo off\r\n"%NC_NODE%" "%NC_SCRIPT%" %*\r\n'
          : '#!/bin/sh\nexec "$NC_NODE" "$NC_SCRIPT" "$@"\n',
      );
      if (!isWindows) yield* fs.chmod(binaryPath, 0o755);
      const runtime = yield* OpenCodeRuntime;
      const server = yield* runtime.startOpenCodeServerProcess({
        binaryPath,
        directory,
        environment: {
          ...(yield* HostProcessEnvironment),
          OPENCODE_SERVER_PASSWORD: "",
          NC_NODE: yield* HostProcessExecutablePath,
          NC_SCRIPT: scriptPath,
        },
      });
      NodeAssert.equal(server.version, "2.5.1");
      NodeAssert.ok(server.serverPassword && /^[\w-]{43}$/.test(server.serverPassword));
    }).pipe(Effect.scoped, TestClock.withLive),
  );

  it.effect("aborts a blocked catalog read instead of publishing a successful empty list", () =>
    Effect.gen(function* () {
      const runtime = yield* OpenCodeRuntime;
      let cancelled = false;
      const client = {
        provider: {
          list: (_input: unknown, options: { signal: AbortSignal }) =>
            new Promise(() => {
              options.signal.addEventListener("abort", () => {
                cancelled = true;
              });
            }),
        },
        app: {
          agents: () => Promise.resolve({ data: [] }),
          skills: () => Promise.resolve({ data: [] }),
        },
      } as unknown as OpencodeClient;
      const fiber = yield* runtime
        .loadOpenCodeInventory(client)
        .pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("11 seconds");
      const error = yield* Fiber.join(fiber);
      NodeAssert.equal(error.operation, "provider.list");
      NodeAssert.equal(cancelled, true);
    }),
  );

  it.effect("keeps provider inventory when agent discovery fails", () =>
    Effect.gen(function* () {
      const runtime = yield* OpenCodeRuntime;
      const client = {
        provider: {
          list: () =>
            Promise.resolve({
              data: {
                connected: ["openai"],
                all: [],
                default: {},
              },
            }),
        },
        app: {
          agents: () => Promise.reject(new Error("agents endpoint unavailable")),
          skills: () => Promise.resolve({ data: [] }),
        },
      } as unknown as OpencodeClient;

      const inventory = yield* runtime.loadOpenCodeInventory(client);

      NodeAssert.deepEqual(inventory.providerList.connected, ["openai"]);
      NodeAssert.deepEqual(inventory.agents, []);
      NodeAssert.deepEqual(inventory.skills, []);
    }),
  );

  it.effect("keeps provider inventory when skill discovery fails", () =>
    Effect.gen(function* () {
      const runtime = yield* OpenCodeRuntime;
      const client = {
        provider: {
          list: () =>
            Promise.resolve({
              data: {
                connected: ["openai"],
                all: [],
                default: {},
              },
            }),
        },
        app: {
          agents: () => Promise.resolve({ data: [] }),
          skills: () => Promise.reject(new Error("skills endpoint unavailable")),
        },
      } as unknown as OpencodeClient;

      const inventory = yield* runtime.loadOpenCodeInventory(client);

      NodeAssert.deepEqual(inventory.providerList.connected, ["openai"]);
      NodeAssert.deepEqual(inventory.agents, []);
      NodeAssert.deepEqual(inventory.skills, []);
    }),
  );

  it.effect("keeps only SDK skill metadata in inventory", () =>
    Effect.gen(function* () {
      const runtime = yield* OpenCodeRuntime;
      const client = {
        provider: {
          list: () =>
            Promise.resolve({
              data: {
                connected: ["openai"],
                all: [],
                default: {},
              },
            }),
        },
        app: {
          agents: () => Promise.resolve({ data: [] }),
          skills: () =>
            Promise.resolve({
              data: [
                {
                  name: "review",
                  description: "Review code changes",
                  location: "/skills/review/SKILL.md",
                  content: "unused skill content",
                },
              ],
            }),
        },
      } as unknown as OpencodeClient;

      const inventory = yield* runtime.loadOpenCodeInventory(client);

      NodeAssert.deepEqual(inventory.skills, [
        {
          name: "review",
          description: "Review code changes",
          location: "/skills/review/SKILL.md",
        },
      ]);
    }),
  );

  it.effect("drops oversized CLI skill output without losing the model inventory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const hostEnvironment = yield* HostProcessEnvironment;
      const executablePath = yield* HostProcessExecutablePath;
      const hostPlatform = yield* HostProcessPlatform;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-opencode-inventory-" });
      const isWindows = hostPlatform === "win32";
      const binaryPath = path.join(tempDir, isWindows ? "opencode.cmd" : "opencode");
      const scriptPath = path.join(tempDir, "opencode.mjs");
      const oversizedContentBytes = 8 * 1024 * 1024 + 1;

      yield* fs.writeFileString(
        scriptPath,
        [
          'if (process.argv[2] === "models") {',
          '  process.stdout.write(`openai/gpt-test\\n{"id":"gpt-test","providerID":"openai","name":"GPT Test"}\\n`);',
          '} else if (process.argv[2] === "debug") {',
          `  const content = "x".repeat(${oversizedContentBytes});`,
          '  process.stdout.write(`[{"name":"oversized","content":"${content}"}]`);',
          "}",
          "",
        ].join("\n"),
      );
      yield* fs.writeFileString(
        binaryPath,
        [
          ...(isWindows ? ["@echo off"] : ["#!/bin/sh"]),
          isWindows
            ? '"%T3_TEST_NODE_BINARY%" "%T3_TEST_OPENCODE_SCRIPT%" %*'
            : 'exec "$T3_TEST_NODE_BINARY" "$T3_TEST_OPENCODE_SCRIPT" "$@"',
          "",
        ].join("\n"),
      );
      if (!isWindows) {
        yield* fs.chmod(binaryPath, 0o755);
      }

      const runtime = yield* OpenCodeRuntime;
      const inventory = yield* runtime.loadInventoryFromCli({
        binaryPath,
        cwd: tempDir,
        environment: {
          ...hostEnvironment,
          T3_TEST_NODE_BINARY: executablePath,
          T3_TEST_OPENCODE_SCRIPT: scriptPath,
        },
      });

      NodeAssert.deepEqual(inventory.providerList.connected, ["openai"]);
      NodeAssert.equal(inventory.skills.length, 0);
    }),
  );

  it.effect("caps and drains command stdout and stderr when requested", () =>
    Effect.gen(function* () {
      const runtime = yield* OpenCodeRuntime;
      const executablePath = yield* HostProcessExecutablePath;
      const outputBytes = 2 * 1024 * 1024;
      const result = yield* runtime.runOpenCodeCommand({
        binaryPath: executablePath,
        args: [
          "-e",
          `process.stdout.write("o".repeat(${outputBytes})); process.stderr.write("e".repeat(${outputBytes}));`,
        ],
        maxOutputBytes: 64,
      });

      NodeAssert.equal(result.stdout, "o".repeat(64));
      NodeAssert.equal(result.stderr, "e".repeat(64));
      NodeAssert.equal(result.code, 0);
    }),
  );
});
