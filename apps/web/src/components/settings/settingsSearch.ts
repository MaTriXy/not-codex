import { normalizeSearchText } from "../../lib/normalizeSearchText";

export const SETTINGS_SECTION_LABELS = {
  "/settings/general": "General",
  "/settings/appearance": "Appearance",
  "/settings/keybindings": "Keybindings",
  "/settings/providers": "Providers",
  "/settings/tools": "Tools",
  "/settings/source-control": "Source Control",
  "/settings/connections": "Connections",
  "/settings/integrations": "Integrations",
  "/settings/beta": "Beta",
  "/settings/archived": "Archive",
} as const;
export type SettingsPath = keyof typeof SETTINGS_SECTION_LABELS;

type Availability = Record<
  | "cloud"
  | "days"
  | "delay"
  | "desktop"
  | "device"
  | "macos"
  | "manage"
  | "preview"
  | "primary"
  | "settlement"
  | "updates"
  | "windows"
  | "worktrees"
  | "wsl",
  boolean
>;

function setting<const Id extends string>(
  id: Id,
  title: string,
  to: SettingsPath,
  keywords: string,
  ...requires: (keyof Availability)[]
) {
  return { id, title, to, searchTerms: [title, SETTINGS_SECTION_LABELS[to], keywords], requires };
}

export const SETTINGS_SEARCH_ITEMS = [
  setting(
    "slash-skills",
    "Show skills in slash menu",
    "/settings/general",
    "composer commands autocomplete",
  ),
  setting("theme", "Theme", "/settings/general", "light dark system color scheme"),
  setting(
    "project-grouping",
    "Project Grouping",
    "/settings/general",
    "checkout repository workspace folders",
  ),
  setting(
    "recording",
    "Browser recording frame rate",
    "/settings/general",
    "preview video fps capture",
    "preview",
  ),
  setting(
    "side-chat-target",
    "Open side chats in",
    "/settings/general",
    "navigation side panel tab main view thread",
  ),
  setting(
    "time-format",
    "Time format",
    "/settings/general",
    "timestamp clock locale browser os hours System default 12-hour 24-hour",
  ),
  setting("word-wrap", "Word wrap", "/settings/general", "diff code long lines"),
  setting("whitespace", "Hide whitespace changes", "/settings/general", "diff ignore spaces"),
  setting(
    "new-threads",
    "New threads",
    "/settings/general",
    "workspace worktree local checkout branch",
  ),
  setting(
    "start-from-origin",
    "Start from origin",
    "/settings/general",
    "latest remote branch worktree",
    "worktrees",
  ),
  setting(
    "project-directory",
    "Add project starts in",
    "/settings/general",
    "base directory path folder",
  ),
  setting("archive-confirmation", "Archive confirmation", "/settings/general", "threads prompt"),
  setting("delete-confirmation", "Delete confirmation", "/settings/general", "threads prompt"),
  setting("unpin-confirmation", "Unpin confirmation", "/settings/general", "threads prompt"),
  setting(
    "text-generation-model",
    "Text generation model",
    "/settings/general",
    "git commit messages pull request pr titles",
  ),
  setting("plan-mode", "Plan mode", "/settings/general", "legacy features planning interaction"),
  setting(
    "stream-tokens",
    "Stream token by token",
    "/settings/general",
    "legacy features response streaming",
  ),
  setting("about", "About", "/settings/general", "version update release"),
  setting(
    "update-track",
    "Update track",
    "/settings/general",
    "stable nightly release channel about",
    "updates",
  ),
  setting(
    "diagnostics",
    "Diagnostics",
    "/settings/general",
    "about processes traces resource history failures logs",
  ),
  setting(
    "appearance",
    "Appearance",
    "/settings/appearance",
    "themes library colors palette import custom editor",
  ),
  setting(
    "setting-glass-opacity",
    "Glass opacity",
    "/settings/appearance",
    "transparency menus dialogs toasts composer",
  ),
  setting(
    "terminal-font",
    "Terminal font",
    "/settings/appearance",
    "typography monospace size family",
  ),
  setting(
    "font-smoothing",
    "Font smoothing",
    "/settings/appearance",
    "typography text thin thick weight antialiased macos",
    "macos",
  ),
  setting(
    "keybindings",
    "Keybindings",
    "/settings/keybindings",
    "keyboard shortcuts hotkeys commands",
  ),
  setting(
    "providers",
    "Providers",
    "/settings/providers",
    "codex claude opencode agent binary path credentials login models",
    "device",
  ),
  setting(
    "automation-model",
    "Automation default model",
    "/settings/providers",
    "scheduled tasks fallback reasoning effort",
    "device",
  ),
  setting(
    "provider-checks",
    "Provider update checks",
    "/settings/providers",
    "updates versions cli",
    "device",
  ),
  setting(
    "provider-updates",
    "Automatically update provider CLIs",
    "/settings/providers",
    "updates install packages agents",
    "device",
  ),
  setting(
    "mcp-servers",
    "MCP servers",
    "/settings/tools",
    "agent imports project thread tools startup commands environment secrets",
    "device",
  ),
  setting(
    "skills",
    "Skills",
    "/settings/tools",
    "enable disable agents skill switches device",
    "device",
  ),
  setting(
    "version-control",
    "Version Control",
    "/settings/source-control",
    "git repository rescan server environment",
  ),
  setting(
    "source-providers",
    "Source Control Providers",
    "/settings/source-control",
    "github gitlab cli authentication hosting rescan",
  ),
  setting(
    "git-fetch-interval",
    "Fetch interval",
    "/settings/source-control",
    "automatic git security keys background refresh",
    "primary",
  ),
  setting(
    "connections-environment",
    "This environment",
    "/settings/connections",
    "local remote pairing links qr code server backend authorized clients administrative access sessions revoke endpoint",
  ),
  setting(
    "network-access",
    "Network access",
    "/settings/connections",
    "remote pairing local lan server exposure",
    "manage",
  ),
  setting(
    "tailscale-https",
    "Tailscale HTTPS",
    "/settings/connections",
    "serve vpn magicdns port endpoint",
    "desktop",
    "manage",
  ),
  setting(
    "wsl-backend",
    "WSL backend",
    "/settings/connections",
    "windows subsystem linux distro second server projects wsl only restart",
    "windows",
    "desktop",
    "manage",
    "wsl",
  ),
  setting(
    "not-codex-connect",
    "Not Codex Connect",
    "/settings/connections",
    "managed tunnel cloud remote other devices",
    "cloud",
  ),
  setting(
    "publish-agent-activity",
    "Publish agent activity",
    "/settings/connections",
    "mobile push notifications live activities phone",
    "cloud",
  ),
  setting(
    "remote-environments",
    "Remote environments",
    "/settings/connections",
    "add pair backend host code ssh config agent tunnel saved",
  ),
  setting(
    "loopy",
    "Monkey.D.Loopy",
    "/settings/integrations",
    "verified agent workflow recipes loopspec run validate",
  ),
  setting(
    "validate-loop",
    "Validate a LoopSpec",
    "/settings/integrations",
    "monkey loopy verification",
  ),
  setting("run-loop", "Run this LoopSpec", "/settings/integrations", "monkey loopy provider"),
  setting(
    "kritt",
    "Open Kritt",
    "/settings/integrations",
    "connector server url authentication snapshot private addresses polling rescan",
  ),
  setting(
    "loopany",
    "LoopAny",
    "/settings/integrations",
    "connector server url device token project roots long poll wait",
  ),
  setting("sidebar-v2", "Sidebar v2", "/settings/beta", "beta features threads"),
  setting(
    "settle-merge",
    "Auto-settle threads after merge",
    "/settings/beta",
    "sidebar v2 pull request closed",
    "settlement",
  ),
  setting(
    "settle-delay",
    "Keep recent threads active for one hour",
    "/settings/beta",
    "settle merge idle delay",
    "delay",
  ),
  setting(
    "settle-inactive",
    "Auto-settle inactive threads",
    "/settings/beta",
    "sidebar v2 inactivity",
    "settlement",
  ),
  setting(
    "settle-days",
    "Days of inactivity before auto-settle",
    "/settings/beta",
    "sidebar v2 inactive",
    "days",
  ),
  setting(
    "keep-pr",
    "Keep threads with a PR",
    "/settings/beta",
    "pull requests auto-settle",
    "days",
  ),
  setting("archive", "Archived threads", "/settings/archived", "restore reopen history projects"),
] as const;
export type SettingsSearchItem = (typeof SETTINGS_SEARCH_ITEMS)[number];

export function filterAvailableSettingsSearchItems(availability: Availability) {
  return SETTINGS_SEARCH_ITEMS.filter((item) => item.requires.every((key) => availability[key]));
}
export type SettingsSearchItemId = (typeof SETTINGS_SEARCH_ITEMS)[number]["id"];

const SEARCH_ITEMS_BY_ID = new Map(SETTINGS_SEARCH_ITEMS.map((item) => [item.id, item] as const));

/**
 * `id` and `title` props for the element a search item anchors to. Panels
 * spread (or pick from) this instead of restating the strings, so the catalog
 * and the rendered settings cannot drift apart.
 */
export function searchableSetting(id: SettingsSearchItemId): {
  readonly id: string;
  readonly title: string;
} {
  const { id: anchorId, title } = SEARCH_ITEMS_BY_ID.get(id)!;
  return { id: anchorId, title };
}

export function searchSettings(
  query: string,
  items: ReadonlyArray<SettingsSearchItem>,
): ReadonlyArray<SettingsSearchItem> {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length === 0) return [];
  const queryTokens = normalizedQuery.split(" ");

  return items
    .flatMap((item, index) => {
      const title = normalizeSearchText(item.title);
      const fields = item.searchTerms.map(normalizeSearchText);
      if (!queryTokens.every((token) => fields.some((field) => field.includes(token)))) return [];

      const exactPhraseField = fields.findIndex((field) => field.includes(normalizedQuery));
      const rank =
        title === normalizedQuery
          ? 5
          : title.startsWith(normalizedQuery)
            ? 4
            : title.includes(normalizedQuery)
              ? 3
              : queryTokens.every((token) => title.includes(token))
                ? 2
                : exactPhraseField >= 0
                  ? 1
                  : 0;
      return [{ item, index, rank }];
    })
    .toSorted((left, right) => right.rank - left.rank || left.index - right.index)
    .map(({ item }) => item);
}
