// oxlint-disable effecttsgo/node-builtin-import -- The script reads plain files, so the test writes some.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { brokenLinks, headingIds } from "./check-markdown-links.ts";

let root = "";
afterEach(() => {
  if (root !== "") NodeFS.rmSync(root, { recursive: true, force: true });
});

describe("docs:check-links", () => {
  it("gives headings the ids of GitHub", () => {
    root = "";
    const page = [
      "# Pull requests & `docs`",
      "## [Set up](setup.md) a phone",
      "## Same",
      "## Same",
      "```sh",
      "# not a heading",
      "```",
      '<a id="custom"></a>',
    ].join("\n");
    expect([...headingIds(page)]).toEqual([
      "custom",
      "pull-requests--docs",
      "set-up-a-phone",
      "same",
      "same-1",
    ]);
  });

  it("reports a missing file and a missing heading, on this page and on another", () => {
    root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "notcodex-links-"));
    NodeFS.writeFileSync(
      NodePath.join(root, "a.md"),
      [
        "# Start",
        "[ok](b.md#more) [ok](#start) [ok](https://example.com/#x)",
        "[bad](b.md#gone)",
        "[bad](#gone) `[code](#gone)`",
        "[bad](c.md)",
      ].join("\n"),
    );
    NodeFS.writeFileSync(NodePath.join(root, "b.md"), "## More\n");
    expect(brokenLinks(root, "a.md")).toEqual([
      "a.md:3 -> b.md#gone",
      "a.md:4 -> #gone",
      "a.md:5 -> c.md",
    ]);
  });
});
