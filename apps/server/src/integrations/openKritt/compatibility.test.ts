import { expect, it } from "vite-plus/test";

import { OPEN_KRITT_PROTOCOL_COMPATIBILITY } from "./compatibility.ts";
import fixture from "./fixtures/open-kritt-v1.2.0.json" with { type: "json" };

// The recorded answers and the connector must be of the same release. After a change of either one,
// record the answers of a running Open Kritt again.
it("pins the connector to the release that the fixture was recorded from", () => {
  const { endpoints, limits, statuses, ...pinned } = OPEN_KRITT_PROTOCOL_COMPATIBILITY;
  expect({
    ...fixture.metadata,
    version: fixture.metadata.connectorCompatibilityVersion,
  }).toMatchObject(pinned);
  expect(fixture.metadata.release).toBe("v1.2.0");
  expect(fixture.endpoints).toMatchObject(endpoints);
  expect(Object.keys(fixture.endpoints)).toEqual(Object.keys(endpoints));
  expect(fixture.statuses).toEqual(statuses);
  expect(fixture.limits).toEqual(limits);
});

it("says that no scan with a model was recorded", () => {
  expect(fixture.metadata.modelBackedScanVerified).toBe(false);
  expect(fixture.metadata.verificationNote).toMatch(
    /No model-backed vulnerability scan was executed/,
  );
});

it("records that Open Kritt keeps our request marker", () => {
  expect(fixture.metadata.markerRoundTripVerified).toBe(true);
  expect(fixture.responses.scans.items[0]?.configuration.not_codex.request_id).toBeTypeOf("string");
});

it("holds no credential", () => {
  expect(fixture.metadata.authData).toBe("synthetic-and-redacted");
  expect(JSON.stringify(fixture)).not.toMatch(/Authorization|Bearer /);
});
