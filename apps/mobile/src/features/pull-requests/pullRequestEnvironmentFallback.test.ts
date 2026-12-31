import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentProject } from "@notcodex/client-runtime/state/models";
import type { EnvironmentConnectionPhase } from "@notcodex/client-runtime/connection";
import { EnvironmentId } from "@notcodex/contracts/baseSchemas";
import { pullRequestFallbackEnvironment } from "./pullRequestEnvironmentFallback";

const project = (environmentId: string, id: string, canonicalKey: string) =>
  ({
    environmentId,
    id,
    repositoryIdentity: { canonicalKey },
  }) as unknown as EnvironmentProject;

const projects = [
  project("laptop", "notcodex", "github.com/matrixy/not-codex"),
  project("desktop", "other", "github.com/matrixy/other"),
  project("server", "notcodex-copy", "github.com/matrixy/not-codex"),
];
const target = {
  environmentId: "laptop",
  projectId: "notcodex",
  repository: "matrixy/not-codex",
  host: "github.com",
};
const environment = (
  environmentId: string,
  connectionState: EnvironmentConnectionPhase = "connected",
  isEnabled = true,
) => ({ environmentId: EnvironmentId.make(environmentId), connectionState, isEnabled });

describe("pullRequestFallbackEnvironment", () => {
  it("moves to a connected copy of the repository when the original is down", () => {
    expect(
      pullRequestFallbackEnvironment(target, projects, [
        environment("desktop"),
        environment("server"),
      ]),
    ).toEqual({ environmentId: "server", projectId: "notcodex-copy" });
  });

  it("stays put while the original is connected or nothing else holds the repository", () => {
    expect(
      pullRequestFallbackEnvironment(target, projects, [
        environment("laptop"),
        environment("server"),
      ]),
    ).toBe(null);
    expect(pullRequestFallbackEnvironment(target, projects, [environment("desktop")])).toBe(null);
  });
});
