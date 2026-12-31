# Hosted services

Not Codex runs no hosted service. T3 Code's keys, hosts and account ids are removed by the import. The names that replace them do not resolve, or stop a build.

| Service                                    | In this repository                                                                                 | To run your own                                                                                                                            |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Telemetry                                  | Off by default. No receiver, no key                                                                | Set `NOT_CODEX_TELEMETRY_HOST` on the server. See [telemetry](../user/telemetry.md)                                                        |
| Connect: sign-in, relay, tunnel, alerts    | Off. The apps hide it without its settings                                                         | Follow [Connect setup](../operations/02_connect-setup.md)                                                                                  |
| Hosted web app                             | None. `app.notcodex.bpro.dev` is reserved                                                          | Set `NOT_CODEX_HOSTED_APP_URL` on the server, and `VITE_HOSTED_APP_URL` when you build the web app. The mobile apps have no setting for it |
| Desktop updates                            | A build has no feed unless you name one                                                            | Set `NOT_CODEX_DESKTOP_UPDATE_REPOSITORY=<owner>/<repository>` when you build. A build in GitHub Actions uses its own repository           |
| `notcodex` package, installers, stores     | Not published                                                                                      | See the note below                                                                                                                         |
| Expo project, Apple team, App Store entry  | Placeholders. A build with EAS stops and names the missing variables. Over-the-air updates are off | Set `NOT_CODEX_EAS_PROJECT_ID`, `NOT_CODEX_EAS_OWNER` and `NOT_CODEX_APPLE_TEAM_ID`. Add `ascAppId` to `apps/mobile/eas.json` to submit    |
| Android app links                          | Placeholder certificates, so links open in the browser                                             | Put the certificates of your signing keys in `apps/web/public/.well-known/assetlinks.json`                                                 |
| Native mobile client (`apps/mobile-nitro`) | Its Connect settings point to `.invalid` hosts                                                     | Edit `apps/mobile-nitro/src/cloud/config.ts`                                                                                               |
| Shared task cache                          | Not configured. Builds run on your machine                                                         | See `infra/task-cache`                                                                                                                     |

Works without any of these: local use, pairing over the network, Tailscale, SSH, all providers, source control, the desktop app and self-built mobile apps.

**Package names.** No package named `notcodex` exists on npm. The messages of the app link to [Install](../user/install.md) for this reason (`packages/shared/src/installGuide.ts`). Some imported code still asks npm for `notcodex@<version>`, for example the update check, and an app that was started with `npx` prints the same command again. Reserve the name before the first release, because whoever owns it can run code on the machines of our users.

The app still contacts services that are not ours: the providers that you use, your source-control host, the ACP Registry, the model manifest and model price lists on GitHub.
