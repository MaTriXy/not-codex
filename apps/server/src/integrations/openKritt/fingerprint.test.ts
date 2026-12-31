import { describe, expect, it } from "vite-plus/test";

import { compareFindings, fingerprintFinding, sameConfiguration } from "./fingerprint.ts";
import { finding } from "./testing/finding.ts";

const at = (path: string, line: number | null = 42) => ({ location: { path, line, column: null } });
const changed = { sameSource: false, sameConfiguration: true };

describe("fingerprintFinding", () => {
  it("uses the type and the file, and ignores ids, lines and labels that a model wrote", () => {
    const print = fingerprintFinding(finding());
    expect(fingerprintFinding(finding({ id: "other", scanId: "scan-2" }))).toBe(print);
    expect(fingerprintFinding(finding(at("src/example.ts", 96)))).toBe(print);
    expect(fingerprintFinding(finding({ rootBug: "another label", duplicateOf: "4" }))).toBe(print);
    expect(
      fingerprintFinding(finding({ ...at("./src/../src/example.ts"), type: "Command Injection" })),
    ).toBe(print);
    expect(fingerprintFinding(finding(at("src/other.ts")))).not.toBe(print);
  });
});

describe("compareFindings", () => {
  it("finds a problem again after its line moved", () => {
    expect(
      compareFindings([finding()], [finding(at("src/example.ts", 96))], changed),
    ).toMatchObject({ conclusion: "still-present", disappeared: [], reason: null });
  });

  it("says fixed only for new code, the same settings and a scan that found something", () => {
    const other = finding(at("src/other.ts"));
    expect(compareFindings([finding()], [other], changed)).toMatchObject({ conclusion: "fixed" });
    expect(compareFindings([finding()], [], changed)).toMatchObject({
      conclusion: "not-reproduced",
      reason: "nothing-found",
    });
    expect(compareFindings([finding()], [other], { ...changed, sameSource: true })).toMatchObject({
      conclusion: "not-reproduced",
      reason: "same-source",
    });
    expect(
      compareFindings([finding()], [other], { ...changed, sameConfiguration: false }),
    ).toMatchObject({ conclusion: "uncertain", reason: "configuration-changed" });
    expect(compareFindings([], [other], changed)).toMatchObject({
      conclusion: "uncertain",
      reason: "nothing-to-compare",
    });
  });
});

describe("sameConfiguration", () => {
  const configuration = { postScriptIds: ["a", "b"], thinkingEffort: "low", jobLimit: 8 };
  it("ignores the order of scripts", () => {
    expect(sameConfiguration(configuration, { ...configuration, postScriptIds: ["b", "a"] })).toBe(
      true,
    );
  });
  it("sees every other change", () => {
    expect(sameConfiguration(configuration, { ...configuration, thinkingEffort: "high" })).toBe(
      false,
    );
    expect(sameConfiguration(configuration, { ...configuration, jobLimit: 1 })).toBe(false);
    expect(sameConfiguration(configuration, { ...configuration, scope: "src" })).toBe(false);
  });
});
