import { pullRequestEntry as entry } from "./pullRequestEntry.fixture";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { PullRequestRow } from "./PullRequestRow";

it("keeps hidden description matches and authors accessible in compact rows", () => {
  const html = renderToStaticMarkup(
    <PullRequestRow
      entry={entry({
        number: 123456,
        title: "Long title ".repeat(20),
        repository: "example/" + "long-repository".repeat(8),
        author: { login: "long-actor-name".repeat(3), avatarUrl: null, name: null },
        additions: 99999,
        deletions: 10000,
        reviewDecision: "changes-requested",
      })}
      showProvider
      showProjectTitle
      selected
      environmentLabel={"Staging environment ".repeat(6)}
      matchedElsewhere
      onSelect={() => {}}
    />,
  );
  expect(html).toContain('aria-current="true"');
  expect(html).toContain("long-actor-name");
  expect(html).toContain("Changes requested");
  expect(html).toContain('class="sr-only">matched in the description');
  expect(html).toContain('aria-hidden="true"');
});
