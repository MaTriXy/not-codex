# Integrations

An integration connects a tool such as Monkey D. Loopy. The shared part owns runs, threads, secrets and pages. The integration owns its engine or connection.

## Rules

- **`AgentRuns` is the only way to an agent.** It starts, follows and stops ordinary threads. A `key` names a piece of work: the same key returns the first run, also after a restart. An approval or a question waits in the thread for the person.
- **`WorkspaceReads` is the only way to threads and projects.** An integration does not read the upstream tables directly.
- **`IntegrationRunStore` keeps only text that is safe to show.** Specs, inputs and credentials go in `IntegrationSecrets`, which keeps them under the server's secret store. Pass provider and engine text through `runText.ts` before you store it.
- **Our tables have their own migration history.** Call `runOwnMigrations` with a table name for each integration. Never add an id to the upstream list.
- **A stopped server does not fail a run.** It becomes `interrupted`, and the person continues it. Do not start work again by yourself: it costs the person's money.
- **An RPC that a page polls is a query.** Its scope goes in `X_QUERY_SCOPES`. An RPC that changes something goes in `X_COMMAND_SCOPES`, which clients use to disable the button.

## Add an integration

LoopAny has its place reserved. An integration changes only its own files:

| Part      | File                                                      | Exports                                                              |
| --------- | --------------------------------------------------------- | -------------------------------------------------------------------- |
| Contracts | `packages/contracts/src/integrations/<name>.ts`           | `<Name>RpcGroup`, `<NAME>_QUERY_SCOPES`, `<NAME>_COMMAND_SCOPES`     |
| Server    | `apps/server/src/integrations/<name>/integration.ts`      | `layer`, `layerRpc`, `connector` (an `IntegrationConnector` or null) |
| Client    | `packages/client-runtime/src/integrations/<name>.ts`      | Atoms for its RPCs                                                   |
| Web       | `apps/web/src/components/integrations/<name>/<name>Ui.ts` | An `IntegrationUi`: its settings section, and extra run details      |

For a new one, also add its id in `integrations/base.ts` and its name in `integrationUi.ts`, and one line in each of `rpc.ts`, `connectors.ts` and `integrationUis.ts`.

MCP tools of an integration are a toolkit in `apps/server/src/mcp/toolkits/<name>`. They add text to every agent session, so keep them few. A tool that starts or changes something needs its own review of [trust](./04_environment-auth.md).

## Monkey D. Loopy

- The engine (`@loopyc/*`) is pinned, and its journals are the source of truth for finished steps. They are in `integrations/monkey-d-loopy` in the state directory, which only the owner can read. A run continues only with the same engine version.
- Shell and HTTP steps are off. A loop can act only through agent steps, so permissions and history always apply.
- A step that was cut off is "uncertain" in the journal. Continue uses the same key again, so a step that ended while nobody listened gives its reply and does not run twice.
- The dry run of a check never yields, and its time grows fast with the rounds. `LoopyAuthoring` runs checks and drafts in the hidden command `__loopy-authoring`, with a time and memory limit. Never call the engine's `verifyLoop` on the server's thread: agents can send any loop.
- MCP tools only read and check. Starting a loop stays with the person.

## Open Kritt

- Open Kritt is a separate AGPL-3.0 server. We use its HTTP API and copy none of its code. See the [review notes](../legal-review/open-kritt.md) before you change that.
- `compatibility.ts` names the one supported release. The fixtures come from a running server, but no scan with a real model was seen. To support another release, record the fixtures again.
- **A request that starts a scan is never sent twice.** Open Kritt has no key against repeats, and a scan costs money. We put our run id in `configuration.not_codex.request_id`. When the answer is lost, the poller searches for that marker. If a full search after ten minutes does not find it, the run fails and the person decides. The marker also guards every later read and every stop or pause: a scan with our id but another marker is not ours, for example after Open Kritt was installed again.
- `url.ts` and `httpClient.ts` guard the connection: the address is resolved once and pinned, private addresses need the person's list, link-local addresses are always refused, and only a `GET` follows one redirect on the same server.
- Finding text comes from a model that read hostile code. `FindingText.tsx` shows it as plain text. `evidence.ts` gives it to the agent that makes the fix as one line of JSON between two markers, so the text cannot write the end marker.
- A snapshot is copied from the list that the person saw. When the files changed after that, the digest differs and the copy is refused.
- `testing/fakeServer.ts` serves the recorded answers over real HTTP. `OpenKritt.test.ts` runs whole scans against it.
