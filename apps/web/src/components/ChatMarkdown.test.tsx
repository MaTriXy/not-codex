import ChatMarkdown from "./ChatMarkdown";
import { renderToStaticMarkup } from "react-dom/server";
import { PullRequestMarkdown, PullRequestPageContext } from "./pullRequest/PullRequestMarkdown";
import { EnvironmentId } from "@notcodex/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@effect/atom-react", () => ({ useAtomValue: () => null }));
vi.mock("../hooks/useTheme", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));
vi.mock("../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../state/session")>()),
  usePreparedConnection: () => ({ _tag: "Loading" }),
}));
vi.mock("../state/entities", () => ({
  readThreadShell: () => null,
  useProjects: () => [],
}));
vi.mock("../remoteOpen", () => ({
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }),
}));
vi.mock("../editorPreferences", () => ({
  PreferredEditorEnvironmentRequiredError: class extends Error {},
  useOpenInPreferredEditor: () => vi.fn(),
  usePreferredEditor: () => [null, vi.fn()],
}));
vi.mock("~/lib/openPullRequestLink", () => ({
  findProjectForChangeRequest: () => undefined,
  matchesLinkedPullRequestUrl: () => false,
  parseChangeRequestUrl: () => null,
  useOpenChangeRequestLink: () => vi.fn(),
}));

import {
  resolveMarkdownUrl,
  canUseMarkdownFileShellActions,
  hasMarkdownFilePrimaryAction,
  shouldUseMarkdownFileBrowserPrimaryAction,
} from "./ChatMarkdown";

describe("canUseMarkdownFileShellActions", () => {
  const environmentId = EnvironmentId.make("environment-1");

  it("allows shell actions only for a resolved local environment", () => {
    expect(canUseMarkdownFileShellActions(environmentId, "local-exec", true)).toBe(true);
    expect(canUseMarkdownFileShellActions(environmentId, "local-exec", false)).toBe(false);
    expect(canUseMarkdownFileShellActions(environmentId, "remote-links", true)).toBe(false);
    expect(canUseMarkdownFileShellActions(environmentId, "remote-unavailable", true)).toBe(false);
    expect(canUseMarkdownFileShellActions(null, "local-exec", true)).toBe(false);
  });
});

describe("hasMarkdownFilePrimaryAction", () => {
  it("requires an editor, browser, or panel target", () => {
    expect(
      hasMarkdownFilePrimaryAction({
        canOpenInEditor: false,
        canOpenInBrowser: false,
        canOpenInPanel: false,
      }),
    ).toBe(false);
    expect(
      hasMarkdownFilePrimaryAction({
        canOpenInEditor: false,
        canOpenInBrowser: false,
        canOpenInPanel: true,
      }),
    ).toBe(true);
  });
});

describe("shouldUseMarkdownFileBrowserPrimaryAction", () => {
  it("uses the browser when it is the only target or the file is browser-first", () => {
    expect(
      shouldUseMarkdownFileBrowserPrimaryAction({
        iconPath: "/tmp/report.html",
        canOpenInEditor: false,
        canOpenInBrowser: true,
        canOpenInPanel: false,
      }),
    ).toBe(true);
    expect(
      shouldUseMarkdownFileBrowserPrimaryAction({
        iconPath: "/tmp/report.pdf",
        canOpenInEditor: true,
        canOpenInBrowser: true,
        canOpenInPanel: true,
      }),
    ).toBe(true);
  });

  it("preserves editor and panel defaults for ordinary browser-preview files", () => {
    expect(
      shouldUseMarkdownFileBrowserPrimaryAction({
        iconPath: "/tmp/report.html",
        canOpenInEditor: true,
        canOpenInBrowser: true,
        canOpenInPanel: false,
      }),
    ).toBe(false);
  });
});

describe("Markdown in GitHub pull requests", () => {
  const page = "https://github.com/acme/web/pull/7";
  it("links GitHub issues, commits, users and teams only in PR prose", () => {
    const text = "Closes #123 and other/project#9. GH-26 @julius @team/mobile abc1234abcdef";
    const render = (url?: string) =>
      renderToStaticMarkup(
        <ChatMarkdown
          text={text}
          githubPageUrl={url}
          cwd="/repo"
          environmentId={EnvironmentId.make("env")}
        />,
      );
    const html = render(page);
    for (const path of [
      "acme/web/issues/123",
      "other/project/issues/9",
      "acme/web/issues/26",
      "julius",
      "orgs/team/teams/mobile",
      "acme/web/commit/abc1234abcdef",
    ]) {
      expect(html).toContain(`href="https://github.com/${path}"`);
    }
    expect(render()).not.toContain("github.com");
    expect(render("https://user:secret@github.com/acme/repo/pull/1")).not.toContain("github.com");
  });

  it("leaves code, escapes, emails, packages, decorators, bots and existing links alone", () => {
    const text = [
      "renovate[bot]@users.noreply.github.com @pytest.mark.skip @angular/* @renovate[bot] #ff00aa80 deadbeef.png",
      "\\#123 `#12` [#45](https://example.org/) <a href='https://example.com/'>@user</a>",
      "```\n#678\n```",
    ].join("\n\n");
    const html = renderToStaticMarkup(
      <ChatMarkdown
        text={text}
        githubPageUrl={page}
        cwd="/repo"
        environmentId={EnvironmentId.make("env")}
      />,
    );
    expect(html).not.toContain("github.com/acme");
    expect(html).not.toMatch(/href="https:\/\/github\.com\//u);
    expect(html).toContain('href="https://example.org/"');
  });
  it("respects escapes per occurrence of a repeated reference", () => {
    const html = renderToStaticMarkup(
      <ChatMarkdown
        githubPageUrl={page}
        text={"\\#123 #123 and #1234"}
        cwd="/repo"
        environmentId={EnvironmentId.make("env")}
      />,
    );
    expect(html.match(/href="https:\/\/github.com\/acme\/web\/issues\/123"/gu)).toHaveLength(1);
    expect(html).toContain('href="https://github.com/acme/web/issues/1234"');
  });
  it("offers a preview only for allowed, unlinked agent images", () => {
    const render = (allowRemoteImages = true) =>
      renderToStaticMarkup(
        <ChatMarkdown
          cwd="/repo"
          environmentId={EnvironmentId.make("env")}
          text="![chart](https://example.org/plot.png) [![linked](https://example.org/link.png)](https://example.org)"
          onImageExpand={() => {}}
          allowRemoteImages={allowRemoteImages}
        />,
      );
    const html = render();
    expect(html).toContain('aria-label="Preview chart"');
    expect(html).not.toContain('aria-label="Preview linked"');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(render(false)).not.toContain('aria-label="Preview');
    expect(render(false)).not.toContain("<img");
  });
  it("renders links and images in the PR body with the same page context", () => {
    const body = renderToStaticMarkup(
      <PullRequestPageContext.Provider value={page}>
        <PullRequestMarkdown
          text="[read](../blob/main/README) ![shot](../blob/main/shot.png?raw=true)"
          cwd="/repo"
          environmentId={EnvironmentId.make("env")}
        />
      </PullRequestPageContext.Provider>,
    );
    expect(body).toContain('href="https://github.com/acme/web/blob/main/README"');
    expect(body).toContain('src="https://github.com/acme/web/blob/main/shot.png?raw=true"');
    expect(body).not.toContain("/repo/");
  });
  it("resolves page-relative images, paths and fragments against the host", () => {
    expect(resolveMarkdownUrl("../blob/abc123/shot.png?raw=true", page)).toBe(
      "https://github.com/acme/web/blob/abc123/shot.png?raw=true",
    );
    expect(
      resolveMarkdownUrl("../issues/78#note", "https://git.local:8443/group/app/pull/34"),
    ).toBe("https://git.local:8443/group/app/issues/78#note");
  });
  it("keeps local links, external URLs and the normal URL filter", () => {
    expect(resolveMarkdownUrl("../src/app.ts")).toBe("../src/app.ts");
    expect(resolveMarkdownUrl("./src/app.ts", page)).toBe("./src/app.ts");
    expect(resolveMarkdownUrl("https://example.com/logo.svg", page)).toBe(
      "https://example.com/logo.svg",
    );
    expect(resolveMarkdownUrl("javascript:alert(1)", page)).toBe("");
    for (const base of [
      "invalid",
      "file:///local/pull/7",
      "https://name:pass@github.com/org/name/pull/7",
    ]) {
      expect(resolveMarkdownUrl("../src/app.ts", base)).toBe("../src/app.ts");
    }
  });
});
