import { ProviderDriverKind } from "@notcodex/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { ComposerCommandMenu } from "./ComposerCommandMenu";
it("renders slash skill results with only the skill prefix dimmed", () => {
  const markup = renderToStaticMarkup(
    <ComposerCommandMenu
      items={[
        {
          id: "skill:codex:browser",
          type: "skill",
          provider: ProviderDriverKind.make("codex"),
          skill: {
            name: "browser",
            path: "/skills/browser/SKILL.md",
            enabled: true,
          },
          label: "skill:browser",
          description: "Open and control the in-app browser",
        },
      ]}
      resolvedTheme="dark"
      isLoading={false}
      triggerKind="slash-command"
      activeItemId="skill:codex:browser"
      onHighlightedItemChange={() => {}}
      onSelect={() => {}}
    />,
  );

  expect(markup).toContain('<span class="text-muted-foreground">skill:</span>browser');
  expect(markup).toContain("Open and control the in-app browser");
  expect(markup).not.toContain("font-medium text-muted-foreground");
  expect(markup).not.toContain("<svg");
});

it("shows the matched part of a slash result in bold", () => {
  const markup = renderToStaticMarkup(
    <ComposerCommandMenu
      items={[
        {
          id: "tools:review",
          type: "provider-slash-command",
          provider: ProviderDriverKind.make("codex"),
          command: { name: "tools:Review" },
          label: "/tools:Review",
          description: "",
        },
      ]}
      resolvedTheme="dark"
      isLoading={false}
      triggerKind="slash-command"
      activeItemId={null}
      matchQuery="rev"
      onHighlightedItemChange={() => {}}
      onSelect={() => {}}
    />,
  );

  expect(markup).toContain('/tools:<strong class="font-semibold">Rev</strong>iew');
});
