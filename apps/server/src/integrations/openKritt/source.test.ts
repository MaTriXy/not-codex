import { describe, expect, it } from "vite-plus/test";

import { validateOpenKrittRemoteIdentity } from "./source.ts";

describe("Open Kritt remote source identity", () => {
  it.each([
    ["https://github.com/Kritt-ai/open-kritt.git", "Kritt-ai/open-kritt"],
    ["git@github.com:Kritt-ai/open-kritt.git", "Kritt-ai/open-kritt"],
    ["ssh://git@github.com/Kritt-ai/open-kritt.git", "Kritt-ai/open-kritt"],
  ])("normalizes supported remote %s", (remote, expected) => {
    expect(validateOpenKrittRemoteIdentity(remote)).toMatchObject({ repoFull: expected });
  });

  it.each([
    "https://user:pass@github.com/Kritt-ai/open-kritt.git",
    "https://github.com/Kritt-ai/open-kritt.git?token=secret",
    "https://github.com/Kritt-ai/open-kritt.git#fragment",
    "https://gitlab.com/Kritt-ai/open-kritt.git",
    "github.com/Kritt-ai/open-kritt",
    "https://github.com//open-kritt.git",
    "https://github.com/Kritt-ai/open kritt.git",
  ])("rejects unsafe or unsupported remote %s", (remote) => {
    expect(() => validateOpenKrittRemoteIdentity(remote)).toThrow();
  });
});
