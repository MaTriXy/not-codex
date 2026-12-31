import { describe, expect, it } from "@effect/vitest";

import { parseAppLink } from "./appLinks.ts";
import { notificationLinkFromBody, threadDeepLinkOnScreen } from "./notificationLinks.ts";

describe("parseAppLink", () => {
  it("maps apps/mobile paths across notcodexnitro, notcodex, and https://app.notcodex.bpro.dev", () => {
    expect(parseAppLink("notcodexnitro://threads/env%201/thread-1")).toEqual({
      kind: "thread",
      environmentId: "env 1",
      threadId: "thread-1",
    });
    expect(parseAppLink("notcodex://threads/env-1/thread-2")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-2",
    });
    expect(parseAppLink("notcodex-dev://threads/env-1/thread-2")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-2",
    });
    expect(parseAppLink("notcodex-preview://threads/env-1/thread-2")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-2",
    });
    expect(parseAppLink("https://app.notcodex.bpro.dev/threads/env-1/thread-2")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-2",
    });
    expect(
      parseAppLink("notcodexnitro-dev://pull-requests/env/proj/acme%2Fapp/42?host=github.com"),
    ).toEqual({
      kind: "pull-request",
      environmentId: "env",
      projectId: "proj",
      repository: "acme/app",
      number: 42,
      host: "github.com",
    });
    expect(parseAppLink("notcodexnitro://settings/environments/env")).toEqual({
      kind: "settings",
      screen: { name: "Environment", environmentId: "env" },
    });
    expect(parseAppLink("notcodexnitro://wrapped")).toEqual({ kind: "wrapped" });
    expect(parseAppLink("notcodexnitro://workflows")).toEqual({ kind: "workflows" });
    expect(parseAppLink("notcodexnitro://workflows/env/run")).toEqual({
      kind: "workflow-run",
      environmentId: "env",
      runId: "run",
    });
    expect(parseAppLink("notcodexnitro://threads/env/thread/device")).toEqual({
      kind: "thread-device",
      environmentId: "env",
      threadId: "thread",
    });
    expect(parseAppLink("notcodexnitro://settings/thread-rows")).toEqual({
      kind: "settings",
      screen: { name: "ThreadRows" },
    });
    expect(parseAppLink("notcodexnitro://settings/navigation")).toEqual({
      kind: "settings",
      screen: { name: "NavigationTabs" },
    });
    expect(parseAppLink("notcodex://settings/navigation-tabs")).toEqual({
      kind: "settings",
      screen: { name: "NavigationTabs" },
    });
    expect(parseAppLink("notcodex://settings/organization")).toEqual({
      kind: "settings",
      screen: { name: "General" },
    });
    expect(parseAppLink("notcodexnitro://settings/diagnostics")).toEqual({
      kind: "settings",
      screen: { name: "Diagnostics" },
    });
  });

  it("parses workflow runs and all thread sub-routes", () => {
    expect(parseAppLink("https://app.notcodex.bpro.dev/workflows/env-1/run-9")).toEqual({
      kind: "workflow-run",
      environmentId: "env-1",
      runId: "run-9",
    });
    expect(parseAppLink("notcodexnitro://threads/env-1/thread-1/files")).toEqual({
      kind: "thread-files",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(parseAppLink("notcodex://threads/env-1/thread-1/files/src/app%20main.ts")).toEqual({
      kind: "thread-file",
      environmentId: "env-1",
      threadId: "thread-1",
      path: "src/app main.ts",
    });
    expect(
      parseAppLink("https://app.notcodex.bpro.dev/threads/env-1/thread-1/browser?tabId=tab-2"),
    ).toEqual({
      kind: "thread-browser",
      environmentId: "env-1",
      threadId: "thread-1",
      tabId: "tab-2",
    });
    expect(parseAppLink("notcodexnitro://threads/env-1/thread-1/git")).toEqual({
      kind: "thread-git",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(parseAppLink("notcodexnitro://threads/env-1/thread-1/git/commit")).toEqual({
      kind: "thread-git-commit",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(parseAppLink("notcodexnitro://threads/env-1/thread-1/git/branches")).toEqual({
      kind: "thread-git-branches",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(
      parseAppLink(
        "notcodex://threads/env-1/thread-1/apps/item-7?conversationThreadId=child-1&revision=r2&title=Linear",
      ),
    ).toEqual({
      kind: "thread-mcp-app",
      environmentId: "env-1",
      threadId: "thread-1",
      itemId: "item-7",
      conversationThreadId: "child-1",
      revision: "r2",
      title: "Linear",
    });
    expect(parseAppLink("notcodex://threads/env-1/thread-1/devices")).toEqual({
      kind: "thread-device",
      environmentId: "env-1",
      threadId: "thread-1",
    });
  });

  it("parses settings routes including web page names, licenses, and scheduled-tasks/new", () => {
    expect(parseAppLink("notcodexnitro://settings/language")).toEqual({
      kind: "settings",
      screen: { name: "Language" },
    });
    expect(parseAppLink("https://app.notcodex.bpro.dev/settings/diagnostics")).toEqual({
      kind: "settings",
      screen: { name: "Diagnostics" },
    });
    expect(parseAppLink("https://app.notcodex.bpro.dev/settings/storage")).toEqual({
      kind: "settings",
      screen: { name: "ServerSettings", page: "maintenance" },
    });
    expect(
      parseAppLink("notcodex://settings/open-source-licenses/%40effect%2Fatom-react%404.1.5"),
    ).toEqual({
      kind: "settings",
      screen: { name: "LicenseDetail", entryKey: "@effect/atom-react@4.1.5" },
    });
    expect(parseAppLink("notcodex://settings/scheduled-tasks/new")).toEqual({
      kind: "settings",
      screen: { name: "ScheduledTaskNew" },
    });
    expect(parseAppLink("notcodex://settings/scheduled-tasks/new?environmentId=env-2")).toEqual({
      kind: "settings",
      screen: { name: "ScheduledTaskNew", environmentId: "env-2" },
    });
  });

  it("extracts prompt-prefill query params for /new and /threads/:env/:id", () => {
    expect(
      parseAppLink(
        "https://app.notcodex.bpro.dev/new?prompt=Fix+the+bug&repo=matrixy/not-codex&provider=codex&model=gpt-5",
      ),
    ).toEqual({
      kind: "new-chat",
      promptSearch: "prompt=Fix+the+bug&repo=matrixy%2Fnot-codex&provider=codex&model=gpt-5",
    });
    expect(parseAppLink("notcodex://threads/env-1/thread-1?prompt=Follow+up")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-1",
      promptSearch: "prompt=Follow+up",
    });
  });

  it("fills Add Environment from a pairing link without connecting", () => {
    const pairingUrl = "https://box.example/#token=abc";
    expect(
      parseAppLink(
        `notcodexnitro://connections/new?pairingUrl=${encodeURIComponent(pairingUrl)}&autoConnect=1`,
      ),
    ).toEqual({ kind: "settings", screen: { name: "AddEnvironment", pairingUrl } });
  });

  it("ignores parameters in a URL fragment", () => {
    expect(parseAppLink("https://app.notcodex.bpro.dev/new#prompt=foo")).toEqual({
      kind: "new-chat",
    });
    expect(
      parseAppLink("notcodexnitro://connections/new#pairingUrl=https://evil.example/pair"),
    ).toEqual({
      kind: "settings",
      screen: { name: "AddEnvironment" },
    });
    expect(
      parseAppLink("notcodexnitro://pull-requests/env/proj/acme%2Fapp/42#host=evil.com"),
    ).toEqual({
      kind: "pull-request",
      environmentId: "env",
      projectId: "proj",
      repository: "acme/app",
      number: 42,
    });
  });

  it("ignores unknown hosts, launcher URLs, and invalid paths", () => {
    expect(parseAppLink("https://example.com/threads/env/thread")).toBeNull();
    expect(
      parseAppLink("notcodex://expo-development-client/?url=http://localhost:8081"),
    ).toBeNull();
    expect(parseAppLink("notcodexnitro://unknown/env/run")).toBeNull();
    expect(parseAppLink("notcodexnitro://workflows/env")).toBeNull();
    expect(parseAppLink("notcodexnitro://pull-requests/env/proj/repo/abc")).toBeNull();
    expect(parseAppLink("notcodex://settings/constructor")).toBeNull();
    expect(parseAppLink("notcodex://settings/voice/advanced/extra")).toBeNull();
    expect(parseAppLink("notcodex://settings/voice/other")).toBeNull();
    expect(parseAppLink("notcodex://new/other")).toBeNull();
    expect(parseAppLink("notcodex://new/project/extra")).toBeNull();
  });

  it("maps classic thread-preferences, voice/advanced, and new/project links", () => {
    expect(parseAppLink("notcodex://settings/thread-preferences")).toEqual({
      kind: "settings",
      screen: { name: "ServerSettings", page: "threads" },
    });
    expect(parseAppLink("https://app.notcodex.bpro.dev/settings/voice/advanced")).toEqual({
      kind: "settings",
      screen: { name: "VoiceAdvanced" },
    });
    expect(parseAppLink("notcodex://new/project")).toEqual({ kind: "new-chat" });
    expect(parseAppLink("https://app.notcodex.bpro.dev/new/project?prompt=Start+app")).toEqual({
      kind: "new-chat",
      promptSearch: "prompt=Start+app",
    });
  });
});

describe("notificationLinkFromBody", () => {
  it("opens the relay's thread deep link, falling back to its ids", () => {
    expect(notificationLinkFromBody('{"deepLink":"/threads/e/t"}')).toEqual({
      kind: "thread",
      environmentId: "e",
      threadId: "t",
    });
    expect(
      notificationLinkFromBody('{"deepLink":"/settings","environmentId":"e","threadId":"t"}'),
    ).toEqual({ kind: "thread", environmentId: "e", threadId: "t" });
  });
});

describe("threadDeepLinkOnScreen", () => {
  it("names the open thread on its own pages, not one whose sheet opened over the list", () => {
    const params = { environmentId: "env", threadId: "mcp:launch:1" };
    const home = { name: "Home" };
    const thread = { name: "Thread", params };
    const link = "/threads/env/mcp%3Alaunch%3A1";

    expect(threadDeepLinkOnScreen([home, thread])).toBe(link);
    expect(threadDeepLinkOnScreen([home, thread, { name: "ThreadFiles", params }])).toBe(link);
    expect(threadDeepLinkOnScreen([home, thread, { name: "ThreadAgents", params }])).toBe(link);
    expect(threadDeepLinkOnScreen([home, { name: "ThreadHandoff", params }])).toBeUndefined();
    expect(threadDeepLinkOnScreen([home])).toBeUndefined();
  });
});
