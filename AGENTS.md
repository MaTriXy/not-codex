# Not Codex

Not Codex is a local-first GUI for coding agents. A Node WebSocket server connects web, desktop and mobile clients to provider CLIs and SDKs. The code is a pinned snapshot of [T3 Code](https://github.com/pingdotgg/t3code), renamed by script, with our own layer on top.

This file gives good defaults. The developer's request wins over it. Still ask before you lose data, open a security hole, touch a live install or publish a release.

## Priorities

1. Performance. Common costs are too much data over the WebSocket, animations that repaint, and long lists.
2. Reliability. Behavior stays predictable under load, reconnects, restarts and partial streams.
3. Every surface works: web, desktop, mobile, and a server on another machine.
4. No hosted service is needed. No telemetry, key or address of ours or of T3 is built in.

## Upstream code and our code

Read [docs/upstream](docs/upstream/README.md) before you change an imported file.

- `vendor/t3code` holds script output only. Never commit to it by hand.
- Put our code in our own files. A feature gets its own folder or package, and joins the app through one small hook.
- An imported file that we change is a hook. List it with its reason in `scripts/upstream/hooks.json`. Keep the change to a few lines.
- To change a name everywhere, or to drop an upstream file, edit `scripts/upstream/config.ts` and import the pin again.
- Never copy T3 names, logos, keys, hosts or app ids. `vp run upstream:check` finds them.
- Import a new snapshot only when asked. Never merge T3 Code's own branches, and never squash an import.

## Before you propose or ship

- Fix the cause before you add UI. Try a better default or automatic detection first.
- Protect the core paths: startup, opening a thread, sending a message, starting a turn, streaming. If the normal case now waits on something new, time it before and after.
- Don't kill the user's work. A provider session restart can kill dev servers and jobs. Skip one that the user did not ask for while such work runs.
- Say what the change costs: what gets slower, restarts, disappears, changes by default or went untested.
- Keep the diff the size of the request. Prefer the smallest model that makes the correct behavior unsurprising.
- Say "fixed" only after you saw it fail and then pass. Test a change to saved data or sign-in on a copy of a real install.

## Protect the running app

- Never serve from `~/.notcodex/userdata`, clean it up or link it into development. Linked worktrees seed a gitignored `.notcodex` of their own from small databases.
- For fresh history, stop the target dev server and check disk space. Then run `vp run migrate-dev-db` in a linked worktree. In a plain clone run `vp run migrate-dev-db --base-dir .notcodex` and `vp run dev --home-dir .notcodex`.
- Keep servers, Metro and builds attached to your shell. Never kill by name, path or pattern. Only stop a process that you started and checked.
- Limit build and replay loops in memory and time. After exit code 137, make the job smaller before you try again.

## Working locally

- Wait while `.notcodex/setup-running` names a live process. Read `.notcodex/setup-failed` for errors. Without such a file, run `vp i`.
- See [dev setup, ports and auth](docs/operations/00_development.md). Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset.
- To share a dev server, run `vp run dev --share --home-dir .notcodex` and give the user the full `pairingUrl:` unopened.

## Hit every surface

- Ship a visible change on web, desktop, `apps/mobile` and `apps/mobile-nitro` together. Follow [client parity](docs/internals/18_client-parity.md).
- Check chat, Settings, the command palette and keybindings. Every way in needs a way out.
- Decide support for each [provider adapter](docs/internals/03_providers.md). Gate on capabilities, and keep accounts apart by provider instance.
- Put client logic that renders nothing in `packages/client-runtime`. Search every app for copies and fix them together.
- Add each command field to the wire schema in `packages/contracts` and to the matching MCP input.
- [Translate UI changes](docs/internals/14_i18n.md). Run `vp run i18n:generate` in each affected app, translate, then run `vp run i18n:check` at the root.

## Code

See the [internal docs](docs/README.md#internals) for constraints that the code cannot show.

- Complexity belongs at the adapter boundary. Orchestration stays pure and UI stays simple. Prefer inferred types. Avoid `any`.
- `packages/contracts` holds schemas and small derived helpers only. `packages/shared` uses subpath exports, never a barrel.
- In `apps/server`, keep transport handlers thin. Use [Effect services](docs/internals/02_effect-services.md) with `Effect.fn("Service.operation")`. Look up Effect APIs in `.repos/effect/LLMS.md` after `vp run sync:repos`. Never edit or import `.repos/`.
- Client mutations use `createEnvironmentRpcCommand`. Declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, gate UI with `permissionAtom`, and enforce access on the server.
- [Web UI primitives](docs/internals/10_web-ui.md) own their styling. Derive state during render. Keep effects for outside systems, and explain each with `// oxlint-disable-next-line notcodex/no-unreasoned-state-sync -- <why>`.
- For auth, MCP, guest links and assets, read the [trust boundaries](docs/internals/04_environment-auth.md).

## Verify

- Run `vp test run <files>` and `vp run check <paths>`. Without paths, `vp run check` checks formatting, lint and types of the whole workspace and needs about 12 GB of memory. Plain `vp check` and `vp lint` fail on the `effecttsgo` plugin.
- Run `vp run upstream:check` before you call a task complete.
- After a native mobile change, run `vp run lint:mobile`.
- Prove every fix. Keep tests for [realistic, consequential regressions](docs/internals/15_testing.md#what-to-test). Wait for async work without sleeps or polling.
- For a visible change, walk the flow in a real client and look at it in light and dark. Use the `test-notcodex-app` or `test-notcodex-mobile` skill. Use free Replay (dev) unless the behavior needs a real provider.
- Before you change instructions, tool descriptions or schemas that a model reads, read [evals/README.md](evals/README.md).

## Pull requests and documentation

- Open a pull request only when asked. One request, one pull request. Follow [CONTRIBUTING.md](CONTRIBUTING.md) and the [template](.github/pull_request_template.md).
- Never commit images that serve only the pull request.
- Correct outdated guidance in place. `docs/user/` helps users finish a task, `docs/internals/` holds durable decisions, `docs/operations/` holds runbooks. Keep plans and research out of the repository.
