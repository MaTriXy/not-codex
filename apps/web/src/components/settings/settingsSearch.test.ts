import { describe, expect, it } from "vite-plus/test";
import {
  SETTINGS_SEARCH_ITEMS,
  filterAvailableSettingsSearchItems,
  searchSettings,
  searchableSetting,
} from "./settingsSearch";
const full = {
  windows: true,
  macos: true,
  desktop: true,
  wsl: true,
  preview: true,
  updates: true,
  cloud: true,
  device: true,
  primary: true,
  manage: true,
  worktrees: true,
  settlement: true,
  delay: true,
  days: true,
};
describe("settings search", () => {
  it.each(["12-hour", "24-hour", "System default", "locale clock", "12 hour"])(
    "finds Time format by %s",
    (term) => {
      expect(searchSettings(term, SETTINGS_SEARCH_ITEMS).map((item) => item.id)).toContain(
        "time-format",
      );
    },
  );
  it("finds controls by detail, accents and section name", () => {
    for (const [query, id] of [
      ["  ", ""],
      ["  terminal  FONT  ", "terminal-font"],
      ["wrap general", "word-wrap"],
      ["git security keys", "git-fetch-interval"],
      ["binary path", "providers"],
      ["push notifications", "publish-agent-activity"],
      ["authorized clients", "connections-environment"],
      ["distro linux", "wsl-backend"],
      ["thèmes", "appearance"],
      ["agent imports", "mcp-servers"],
      ["loopany token", "loopany"],
      ["kritt snapshot", "kritt"],
      ["loopy workflow", "loopy"],
      ["settle inactive", "settle-inactive"],
      ["model automation", "automation-model"],
    ] as const)
      expect(searchSettings(query, SETTINGS_SEARCH_ITEMS)[0]?.id ?? "", query).toBe(id);
  });
  it("keeps each search destination unique and returns anchor props", () => {
    const ids = SETTINGS_SEARCH_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(searchableSetting("word-wrap")).toEqual({ id: "word-wrap", title: "Word wrap" });
  });
  it("requires a visible Windows desktop backend or recovery row", () => {
    for (const key of ["windows", "desktop", "wsl", "manage"]) {
      const items = filterAvailableSettingsSearchItems({ ...full, [key]: false });
      expect(searchSettings("WSL", items)).toEqual([]);
    }
    expect(searchSettings("WSL", filterAvailableSettingsSearchItems(full))[0]?.id).toBe(
      "wsl-backend",
    );
  });
  it("offers font smoothing only on macOS", () => {
    const find = (macos: boolean) =>
      searchSettings("antialiased", filterAvailableSettingsSearchItems({ ...full, macos }));
    expect(find(true).map((item) => item.id)).toEqual(["font-smoothing"]);
    expect(find(false)).toEqual([]);
  });
  it("omits controls when their prerequisites are missing", () => {
    const ids = filterAvailableSettingsSearchItems({
      ...full,
      primary: false,
      cloud: false,
      preview: false,
      device: false,
      days: false,
      worktrees: false,
      manage: false,
    }).map((item) => item.id);
    for (const id of [
      "git-fetch-interval",
      "network-access",
      "publish-agent-activity",
      "mcp-servers",
      "providers",
      "recording",
      "settle-days",
      "start-from-origin",
    ])
      expect(ids).not.toContain(id);
    expect(ids).toContain("connections-environment");
  });
});
