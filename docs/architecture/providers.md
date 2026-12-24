# Provider architecture

The web app communicates with the server via WebSocket using a simple JSON-RPC-style protocol:

- **Request/Response**: `{ id, method, params }` → `{ id, result }` or `{ id, error }`
- **Push events**: typed envelopes with `channel`, `sequence` (monotonic per connection), and channel-specific `data`

Push channels: `server.welcome`, `server.configUpdated`, `terminal.event`, `orchestration.domainEvent`. Payloads are schema-validated at the transport boundary (`wsTransport.ts`). Decode failures produce structured `WsDecodeDiagnostic` with `code`, `reason`, and path info.

Methods are defined as Effect RPC schemas in `@notcodex/contracts`:

- `providers.startSession`, `providers.sendTurn`, `providers.interruptTurn`
- `providers.respondToRequest`, `providers.stopSession`
- `shell.openInEditor`, `server.getConfig`

The built-in provider catalog currently includes Codex, Claude Code, Cursor, and OpenCode. Each
configured provider **instance** has its own stable `ProviderInstanceId`, model catalog, credentials,
working-directory environment, and capability snapshot. Experimental drivers may exist in source
without being part of the supported product surface.

`ProviderService` is the only generic session/turn facade. The adapter registry resolves an instance
to its driver, and the adapter translates provider-native events into `ProviderRuntimeEvent`.
Orchestration, RPC, and UI code must not branch on provider-native thread IDs or event names.

## Model manifest

The model picker's legacy section is driven by `apps/server/src/provider/model-manifest.json`, which
lists the current (non-legacy) model slugs per driver kind. The `ModelManifest` service
(`apps/server/src/provider/ModelManifest.ts`) refreshes that data from the same file on `main` via
raw.githubusercontent.com, so moving a model in or out of the legacy section is a commit, not a
release. Preference order is remote fetch, then the on-disk copy of the last successful fetch (in
the state directory), then the bundled copy. Fetches are TTL-gated, run concurrently with provider
probes, respect the `enableProviderUpdateChecks` setting, and never fail a provider check. The
Codex and Claude drivers apply the classification to every snapshot with `applyModelManifest`;
driver kinds absent from the manifest have no legacy concept.

## Automatic CLI updates

Select **Settings → Providers** for the environment that owns the installation.
Turn on **Automatically update provider CLIs**. Each environment starts with this option off.
The server also requires provider update checks.

The first check runs five minutes after startup. The server checks again every 30 minutes.
A stable release must remain the latest for 24 hours. The server saves the release and retry time in SQLite.
A failed installation gets one retry after another 24 hours.

The server checks for queued and active V2 runs before installation.
Servers under the same user and temporary directory publish active provider work.
The installation waits for active work, including background agents.
The server checks the latest version again and requests that exact package version.

Automatic updates support compatible global npm, pnpm, Bun and Vite+ packages for Codex, Claude and OpenCode.
OpenCode interactive sessions still require version 1.x.
Manual installations and installers without a version argument need a manual update.

## Provider recovery after network changes

Before a normal turn, Codex and Claude check the local IPv4 route.
The server keeps the address in memory. The UDP route check sends no data.
Windows skips this check. Claude also skips automatic recovery when SDK debugging controls its process.

The server keeps the session if both physical network cards still have their addresses.
If an address disappears or a tunnel takes over, the server checks for work and listening TCP servers.
An unavailable route or failed process check keeps the session open.

The adapter checks the native conversation and idle state again before replacing the process.
Only then can the server replace the tool credentials and resume the same conversation.

## Client transport

`wsTransport.ts` manages connection state: `connecting` → `open` → `reconnecting` → `closed` → `disposed`. Outbound requests are queued while disconnected and flushed on reconnect. Inbound pushes are decoded and validated at the boundary, then cached per channel. Subscribers can opt into `replayLatest` to receive the last push on subscribe.

## Server-side orchestration layers

Provider runtime events flow through queue-based workers:

1. **ProviderRuntimeIngestion** — consumes provider runtime streams, emits orchestration commands
2. **ProviderCommandReactor** — reacts to orchestration intent events, dispatches provider calls
3. **CheckpointReactor** — captures git checkpoints on turn start/complete, publishes runtime receipts

All three use `DrainableWorker` internally and expose `drain()` for deterministic test synchronization.
