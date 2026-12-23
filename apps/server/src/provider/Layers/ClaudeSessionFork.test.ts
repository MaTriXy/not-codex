import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { claudeResumeOptions } from "../ClaudeResume.ts";
import { forkClaudeSession, readClaudeResumeOptions } from "./ClaudeSessionFork.ts";

it("skips only trailing Claude abort rows and keeps the last usable resume point", () => {
  const user = (uuid: string, content: unknown) => ({
    type: "user" as const,
    uuid,
    message: { content },
  });
  const prompt = user("original", "go");
  const tool = {
    type: "assistant" as const,
    uuid: "call",
    message: { content: [{ type: "tool_use" }] },
  };
  const result = user("result", [
    {
      type: "tool_result",
      is_error: true,
      content: "The user doesn't want to proceed with this tool use. Cancelled.",
    },
  ]);
  const stop = user("stop", "[Request interrupted by user for tool use]");
  const steer = { ...user("steer", "follow-up"), isQueuedCommand: true };
  expect(claudeResumeOptions([prompt, tool, steer, result, stop])).toEqual({
    resumeSessionAt: "call",
  });
  expect(claudeResumeOptions([prompt, tool, result])).toEqual({});
  expect(claudeResumeOptions([prompt, tool, result, stop, user("later", "new")])).toEqual({});
  expect(claudeResumeOptions([stop])).toBeUndefined();
  expect(claudeResumeOptions([])).toBeUndefined();
});

it.layer(NodeServices.layer)("Claude native session forks", (it) => {
  it.effect("copies only through a known reply in the selected instance home", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fs.makeTempDirectoryScoped({ prefix: "nc-claude-" });
      const cwd = yield* fs.realPath(base);
      const home = path.join(base, "provider");
      const project = path.join(home, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
      yield* fs.makeDirectory(project, { recursive: true });
      const sessionId = "15f7c30a-b1e0-4922-bbb4-74c22fa28b52";
      const user = "bb9d5b1b-da12-41e0-93d5-08ef3dc29633";
      const messageId = "0f477d5b-c105-45a5-962b-13a7da680d56";
      const next = "7aa2c46c-523c-458d-9066-9f15deb0f551";
      const row = (type: string, uuid: string, parentUuid: string | null, text: string) =>
        JSON.stringify({
          cwd,
          sessionId,
          type,
          uuid,
          parentUuid,
          isSidechain: false,
          timestamp: "2026-12-23T00:00:00.000Z",
          message: { role: type, content: [{ type: "text", text }] },
        });
      const transcript = [
        row("user", user, null, "question"),
        row("assistant", messageId, user, "chosen reply"),
        row("user", next, messageId, "excluded message"),
        "",
      ].join("\n");
      const file = path.join(project, sessionId + ".jsonl");
      yield* fs.writeFileString(file, transcript);
      const point = { sessionId, messageId };
      const env = { CLAUDE_CONFIG_DIR: home, HOME: base };
      expect(yield* readClaudeResumeOptions(sessionId, cwd, env)).toEqual({});
      expect(
        yield* readClaudeResumeOptions(sessionId, cwd, { CLAUDE_CONFIG_DIR: "provider" }),
      ).toEqual({});
      expect(
        yield* readClaudeResumeOptions(sessionId, cwd, {
          ...env,
          CLAUDE_CONFIG_DIR: path.join(base, "other"),
        }),
      ).toBeUndefined();
      expect(yield* readClaudeResumeOptions("bad-id", cwd, env)).toBeUndefined();
      const id = yield* forkClaudeSession(point, cwd, env);
      expect(id).toBeDefined();
      expect(id).not.toBe(sessionId);
      const copy = yield* fs.readFileString(path.join(project, id + ".jsonl"));
      expect(copy).toContain("chosen reply");
      expect(copy).not.toContain("excluded message");
      expect(yield* fs.readFileString(file)).toBe(transcript);
      expect(
        yield* forkClaudeSession({ ...point, messageId: sessionId }, cwd, env),
      ).toBeUndefined();
      expect(
        yield* forkClaudeSession(point, cwd, {
          ...env,
          CLAUDE_CONFIG_DIR: path.join(base, "other"),
        }),
      ).toBeUndefined();
    }),
  );
});
