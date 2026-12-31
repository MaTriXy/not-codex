import { msg } from "gt-i18n";

export const OPTIONAL_NAVIGATION_ENTRIES = [
  "pullRequests",
  "issues",
  "integrationRuns",
  "security",
  "usage",
] as const;

export const NAVIGATION_ENTRY_LABELS = {
  pullRequests: msg("Pull requests"),
  issues: msg({ context: "sidebar link to the list of issues" })`Issues`,
  integrationRuns: msg("Integration runs"),
  security: msg({ context: "page with the security scans" })`Security`,
  usage: msg("Usage"),
};
