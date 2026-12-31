import { DEFAULT_HOSTED_APP_URL } from "./connectAuth.ts";
import { parseUrl } from "./url.ts";

const RESERVED_HOST = new URL(DEFAULT_HOSTED_APP_URL).hostname;

/**
 * Whether a hosted web app answers at this address. Not Codex runs none, so the default host and its
 * channels (`nightly.`, `latest.`) are only names: we read links that use them, but never write one.
 * A build or server that names its own address has a hosted app.
 */
export function isHostedAppAvailable(hostedAppUrl: string | undefined): hostedAppUrl is string {
  const host = hostedAppUrl === undefined ? undefined : parseUrl(hostedAppUrl)?.hostname;
  return host !== undefined && host !== RESERVED_HOST && !host.endsWith(`.${RESERVED_HOST}`);
}
