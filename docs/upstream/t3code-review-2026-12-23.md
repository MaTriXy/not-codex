# T3 Code review for December 23, 2026

## Scope

The public main branch reached `1485db88bf4f17aba7f22fb9a38bc98d9f868804`, 20,129 commits
after the August 26 audit. The upstream application, package and script directories alone
changed in 11,647 files. Upstream also tracks reference repositories under `.repos/`.
Keep these out of Not Codex source and release artifacts.

The [ledger](./t3code-sync.json) covers every commit from
`b0a0281269156295e2202d31198829bd3b500bdf` through
`49f6241ddeee2a5d20ec181b5b94ec0a9ac72f7b`. The 24 decisions include 11 adapted ports,
one existing fix, eight rejected changes and four deferrals. Another 22 ports from later
in the history are recorded individually. This leaves 20,083 unclassified commits at the
December snapshot. Earlier deferred work still holds back `lastIntegrated`.

## Compatibility decisions

- The re-entry timestamp uses migration 048. The fork already uses 043 through 047 for
  other columns and indexes. Older servers can omit the new field. The desktop and web
  active sidebar uses it while mobile keeps its user-selected ordering.
- The Codex transport follows the December reader, write failure and process exit behavior.
  The local schema generator still supports thread rollback. It accepts the newer account,
  agent, asynchronous question and error payloads covered by the tests. The asynchronous
  question schema from `d76b24dd15` is only part of the corresponding UI feature.
- The Grok port uses the local ACP adapter and the three existing runtime modes. The
  usage scanner distinguishes turns that reuse prompt IDs after a restart, adapting
  `47e24f6cc2`. The later Grok SDK transition in `2576936451` remains separate.
- The release pipeline, authenticated preview distribution, icons and provider settings
  architecture stay local. The ledger records the provider editor and native header
  prerequisites for follow-up.

## Attachment and retry follow-up

At public commit `3a3b65e21629477c35c2a4a2a14b48ad39e123b2`, the audit covers the
contiguous range through `84b9d9bc2d`. This pass recorded 11 ports, three deferrals
and one rejection, leaving 20,072 unclassified commits. The integration checkpoint
remains unchanged. The earlier ledger entry for `e9f50c3efc` lacked its upload route
and client queue in this checkout. Both now have implementation and regression tests.

The web and desktop composer uploads files before dispatch, retains a retry source and
uses per-thread copies. A transaction failure leaves previously committed files intact.
Mobile can read file links and continues sending inline images. The mobile upload queue
and the web stash are separate outstanding changes. Codex model discovery accepts
the audio modality advertised by CLI 0.179.0. Audio input support is a separate feature.

## Migration dependencies

- Automations, Monkey Loopy and LoopAny share [AgentHarnessRunner](../../apps/server/src/orchestration/Layers/AgentHarnessRunner.ts).
  Its interface covers creating a thread, starting and interrupting turns, and waiting for
  a projected result. Preserve the caller's model instance, runtime mode, worktree and run
  identity when moving these methods to the new orchestrator.
- Keep integration runs and connector state from migrations 034 through 038. Exercise
  cancellation, restart recovery and replay with the automation and integration suites
  before switching event sources. A delayed deletion must finish before the next session
  reuses a thread ID.
- Keep Pi alongside the upstream providers. Pi gets file paths in text and only images
  in its image array. OpenCode has a separate native file allowlist.
- The older draft storage version is still readable. When a logical project key contains a
  workspace path, preserve the concrete project ID across a reload. The remaining model
  selection changes in `84b9d9bc2d` must preserve explicit provider choices.

## Connection and navigation follow-up

The next four ports add a searchable project filter, constrain the popup width, restore
Android file actions and explain DPoP failures across the server, relay and clients.
The first-send retry at `a40aef4ccb` was covered by the attachment pass. The contiguous
review now reaches that commit, leaving 20,068 unclassified at `3a3b65e216`.

## Public head refresh

The four changes between `3a3b65e216` and `cf441f03a2` have individual ledger entries.
The web palette now relies on Base UI to highlight results. Moving the pointer to a
different result and then pressing Arrow Down used to trigger four filter passes in
the isolated development app. The same sequence now triggers zero. Enter still opens
the highlighted item. The citation, online update backup and side chat fixes depend
on features absent here. Track those fixes with their respective migrations.

At this snapshot 20,068 commits remain unclassified and 237 decisions are deferred.
The contiguous review boundary is unchanged.

## Orchestration V2 provider execution

The public snapshot at `eaed19f0cf` has 20,076 unclassified commits and 238 deferred
decisions after this pass. The review boundary stays at `a40aef4ccb`. The initial
engine replacement in `de34391427` remains open.

The event sink commits the existing wire events, projections, command receipt and
pending provider work together. Migration 049 preserves the existing integration
tables, receipts and event log. Only new requests enter the queue. On restart, the
reactor resumes pending requests in event order per thread. It claims each request
after session setup and before sending. A crash after claiming can leave the result
unknown. Automatically resending such a prompt could duplicate a provider action.

The transition policy compares driver, continuation identity, workspace, runtime and
model options. Incompatible sessions still need an explicit context handoff before
they can change providers. The server continues to serve existing web, desktop,
mobile, automation and connector clients through the current event protocol.
Further work includes native provider session ownership, checkpoints, context
handoff, V2 command intake and client event streams.

The SQLite fix from `fc480ea66a` preserves option arrays during migration 026.
Migration 050 repairs affected model selections for databases already upgraded.

## Run history and startup recovery

Migration 051 stores one V2 run per new turn request. An attempt starts when the
provider send is claimed. The run records the selected provider and model before
a later edit can change the thread defaults. The provider turn ID joins each
acknowledged attempt to its lifecycle, including a completion that arrived before
the acknowledgment. Reverting a thread rolls back runs whose messages disappeared.
Deleting the thread clears its run history before the ID can be reused.

A restart interrupts attempts whose provider is gone. Unacknowledged sends keep
an explicit unknown delivery outcome and are never automatically resent. Unclaimed
requests resume in sequence. Existing transcripts retain their original event
history, with no synthetic attempts for earlier work.

The authenticated `orchestration.getRunHistory` query reads up to 100 runs and
their attempts in one SQLite transaction. Pass `nextAfterOrdinal` as the next
`afterOrdinal` until the cursor is null. The existing thread subscriptions and
message formats remain available. This query is a compatibility API for Not Codex.

## Workspace recovery

The upstream fix in `2df0ccd63f` prevents a restart during worktree preparation
from sending a message into the project checkout. The Not Codex queue captures
the requested path in the event transaction. The reactor checks it before setup
and again when claiming the send. Older pending requests check intervening
workspace edits. A changed checkout interrupts the run and leaves a visible
reason on the thread. A failed worktree recreation also prevents delivery.

At public head `1d3926b46e` this pass leaves 20,077 unclassified commits and
238 deferred decisions. The two latest upstream changes concern web shortcuts
and report links. Neither changed the engine.

## Provider and web follow-up

The shared ACP adapter now explains an MCP initialization failure on session open
without passing private server details into the conversation. Chat diff, terminal
and panel toggles defer to open menus and dialogs. Narrow side sheets still accept
their own close shortcut. Track the report-link fix with the upstream inline HTML
renderer and document frame. After this review at `1d3926b46e`, 20,074 commits
remain unclassified and 239 decisions are deferred.

## Message dispatch

The web client now uses V2 `message.dispatch` for immediate sends when the
server advertises support. Older servers, thread bootstrap and inline image
uploads keep their existing path. Both commands share lifecycle and plan
validation and commit the message and run together.

An authenticated WebSocket test exercises upload, dispatch, retry, expiry,
rejection, cross-thread command reuse, provider response, run history and the
existing transcript. HTTP and WebSocket dispatch release unused attachment
copies and preserve the original receipt after an upload expires. Queue,
steering and restart modes still need their own lifecycle handling.
At `1d3926b46e`, 20,073 commits remain unclassified and 239 decisions are deferred.

## Run checkpoints

Paged history resolves the existing Not Codex Git checkpoints by thread and
provider turn in the same SQLite transaction as the runs. The checkpoint chain
can cross page boundaries. A rollback clears removed links while retaining the
rolled-back runs. A late provider acknowledgment can recover the link without a
second checkpoint write. Existing Git refs and transcript data stay in place.

Each V2 checkpoint sends at most 200 file summaries with totals for a longer
list. Keep complete lists on the legacy protocol until both clients can expand
a partial list. The diff panel now retains leading spaces in Git file names.
Nested scopes and context handoff remain open. At public head `45282bb549`,
20,076 commits remain unclassified and 240 decisions are deferred.

## Branch search and the latest upstream changes

At `45282bb549`, branch search matches accented names before server pagination
and during local filtering on web and mobile. Matching leaves actual Git names,
Not Codex branch prefixes and checkout actions intact. The remaining four changes
since `1d3926b46e` depend on the device hosts, Forgejo project cloning, the agent
thread-management toolkit and V2 Claude polling. Those integrations remain
deferred. This leaves 20,071 unclassified commits and 244 deferred decisions.

## Interrupting a running attempt

The V2 `run.interrupt` command checks the requested run against the active
provider attempt and session in the command transaction. The reactor checks
again before contacting the provider. Retrying the command acknowledges the
original request even after completion. Reusing that command ID to interrupt
a different run fails.

The existing Stop action also uses the run identity when its turn has a live
attempt. Session-only controls remain available for background work. Provider
adapters guard against a stale turn before stopping the session or its child
agents. The client runtime exposes the named command to callers with a run ID.
Queue holds, cross-agent stop attribution and restart following remain deferred.

## Claude personal plugin skills

At `196c184f2d`, Claude's picker recognizes personal plugins under the user
skills directory. Enabled installations take precedence over personal plugins
with the same name. Honor managed restrictions and check manifest paths against
the installation directory after resolving symlinks. Preserve project overrides
and ordinary skill names from frontmatter. The review still has 20,071
unclassified commits and 244 deferred decisions.

## Attempt ownership on restart

Capture the native conversation identifier at the provider send boundary for
Codex, Claude, Cursor, Grok, OpenCode and Pi. Keep opaque resume state out of
the run projection. Recovery retains an acknowledged attempt when the live
instance, turn and available native conversation identity match. Older attempts
can still match by instance and turn. Interrupt unmatched attempts locally
without resending a prompt or stopping a replacement session.

## Cancelling one waiting run

Use `queued-run.cancel` with a thread and run ID before provider delivery.
Cancel the pending send and run in the same transaction that records the
receipt. Replays restore the earlier waiting message and plan reference when
the newest send is cancelled. Keep the original user message in the transcript
and the cancelled status in run history. An idle session that finishes setup
can return to ready without stopping a live provider.

The shared client exposes the command. Queue editing, queue ordering controls
and a dedicated queue interface remain open.

## Text boundaries and font search

At `def979b0ed`, shared title truncation keeps joined emoji, Sinhala conjuncts
and normalized Thai and Lao AM vowels together. Imported theme names keep
whole characters within their 48-unit field and leave room for duplicate
suffixes. The font picker searches both its default label and font names
without requiring accents. Issue tracker cleanup and transient extension status
events await their respective upstream services. The ledger has 20,069
unclassified commits and 246 deferred decisions.

## Mobile message delivery

For text sent to an existing thread, persist the mobile V2 source with the
queued message when the selected server advertises `messageDispatch`. Keep
the same command ID and type after a reconnect. A queued V2 retry waits if
the connected server no longer supports the command. Old outbox records,
inline images, offline drafts with unknown server capabilities and new-thread
bootstrap keep the original protocol. Existing busy-thread sends still reach
the adapter.

## Waiting for the active turn

The server and shared client accept `message.dispatch` with
`queue_after_active`. Only the server releases the first eligible message in queue order.
Check eligibility again in the transaction that activates the pending send.
Keep the original run ID, workspace, model snapshot and receipt through release
and recovery. Wait for both the session and active run to settle, including
when the provider acknowledges a turn after completion.

Waiting messages leave the current pending turn and checkpoint baseline
alone. The release event activates the existing projections for older clients.
Advertise queue and cancellation support separately from immediate dispatch.
On the web, Queue appears beside Stop while a compatible server is running a
turn. It uses the current thread modes and the selected model. Waiting messages
can include uploaded attachments. Recheck capabilities after upload and leave
the draft intact when queueing is unavailable. Enter still sends immediately.
The thread stream and snapshots restore the ordered waiting list on reconnect.
Cancelling a waiting message targets its run ID and preserves the transcript.

The expanded mobile toolbar also offers Queue for text while a compatible
environment is busy. Save the requested delivery mode before clearing the
draft. Older apps skip version 4 outbox files. An older server leaves an
explicit wait pending until it supports that command again. Ordinary sends,
inline images and new tasks retain version 3. The server waiting list remains
separate from the local delivery count. Cancellation requires a live thread.

Both clients support `queued-run.reorder` while the server advertises it.
Move a waiting message before another one or to the end. The command checks
both positions inside the delivery transaction and swaps the affected slots.
A metadata event updates subscribed clients without introducing a new event
type for older installations. History remains in request order. A new message
joins the end even after earlier moves. An attempted move of a released run
or a stale destination fails without changing delivery order.

Steering restarts, automation notifications and delegated completion
priority remain open.

## Public head at `05541bb566`

Reviewed the 13 commits after `def979b0ed`. Web clipboard output groups
adjacent formatting and omits footnote return arrows in rich and plain text.
GitHub pull request links and images beginning with `../` use the page URL
in the description, timeline, review comments and editor preview. Ordinary
chat file links keep their local behavior.

Existing thread controls already query active records. Keep the current CI
cache configuration. Eight changes depend on further work in mobile row
layouts and thread groups, pooled usage, inline HTML, cross-repository
previews, fork targets and GitLab merge trains. The ledger has 20,069
unclassified commits and 254 deferred decisions at this head.

## Provider switching and context handoff

The audit at `ce9b60078923f519a6cd412e7fe457f7255d8d59` found 20,073
unclassified commits. The following work continues the engine port from
`de343914273eceb852a1d1d739cd1d38df7796ee`. The next review covers the four commits after
`05541bb566` and the following MCP change.

An idle thread can change providers from the web or mobile model picker
when the server advertises `providerSwitch`. Compatible instances retain
native resume. A switch across incompatible instances asks the user before
sharing conversation text. The server checks availability, open requests
and unfinished runs. It commits a `provider.switch` receipt and a metadata
event with the pending destination. Switch back before sending to cancel.
Ordinary sends cannot authorize a transfer.

Migration 052 stores a thread, destination and handoff ID. The next eligible
turn sends quoted text from up to 24 recent completed exchanges, bounded
to 3,072 characters per message and 32,768 characters of history. Earlier
attachment bodies, credentials and tool events stay out of the transfer.
The original conversation and message IDs remain intact. A slash command
or a prompt with insufficient room defers the transfer. Claiming the send
and consuming the pending handoff share a transaction. If delivery becomes
uncertain after the claim, the server does not resend history automatically.

Provider ownership uses both driver and configured instance. Replacements
do not inherit implicit cursors or runtime payloads. Delayed lifecycle and
checkpoint events from a retired instance cannot overwrite the new owner.
Native context injection, incremental handoffs when revisiting a provider
and nested checkpoint scopes still need integration.

## Public head at `a7224e44c5`

Web and mobile now distinguish a turn opened by the reader from one opened
automatically after an interruption. Only the latter closes on the next run.
A reader who closes and reopens an interrupted turn keeps it expanded.

Not Codex stores an explicit time zone with every calendar schedule. Changing
the machine zone leaves that schedule intact. When a local hour repeats,
the scheduler also checks the last scheduled slot. A late poll after the
first occurrence no longer schedules another run in the repeated hour.

Three fixes depend on services still to be ported. Validate blank project
arguments in the thread CLI, reject unknown delegation target keys in MCP
and restrict secret request polling to the selected run. At this head
20,069 commits remain unclassified. The audit baseline has not advanced.

## Model selection in V2

When a server advertises `threadModelSelection`, the web and mobile clients
use `thread.model-selection.set` to persist changes within the selected
instance. A model change leaves existing queued runs on their original
models. Switching to an incompatible provider still requires a separate
`provider.switch` command. A stale settings write cannot replace a pending
destination, including from an older client using `thread.meta.update`.

Mobile records the command choice with the outgoing message. A reconnect
to an older server waits for support before retrying that command. Both
clients compare provider options by ID and value so reordered settings do
not cause an extra write. The thread stream and its pagination cursor
include model changes.

## Checkpoints in nested Git repositories

A Git parent records only a submodule's commit. Not Codex now saves the
uncommitted files in each populated submodule under the same
`refs/notcodex/checkpoints` name in that repository. The diff panel receives
paths relative to the parent Git root. A rewind skips any child missing its
own ref, even if the parent can fall back to HEAD. Git discovery stays within
the selected workspace. Cleanup can find populated children after
`.gitmodules` is removed.

Before claiming a provider send, wait for the baseline capture for that
thread. Cancellation can still win while Git runs. A failed baseline produces
an activity and allows the conversation to continue. Child capture and
restore errors are logged independently. There is no atomic transaction
across Git repositories.

Migration 053 adds nullable workspace metadata to the existing turn
projection. A page of V2 history exposes root and repository scopes, with
the root retaining its aggregate file list and checkpoint ID. Child lists
reuse the same 200-file window and have full totals. Only the root advances
the turn count. Older turns retain their original refs and have no inferred
repository metadata. Replaying the completion event reconstructs the same
scope identities without consulting the current filesystem.

This ports the submodule behavior from `6e0cbb3ea9`, `70d55ba150` and
`a549e55a28`. The broader multi-folder project change in `60863edc41`
remains open. It includes separately selected projects and recovery after a
partial rewind. Keep reviewing the V2 migration in `de34391427`.

## Native Codex history transfer

On an explicit provider switch to Codex, send the selected exchanges through
`thread/inject_items` after the V2 send claim and before `turn/start`. The
active user prompt and current attachments stay separate. The server reads
only completed text, quotes past slash commands and clips at grapheme
boundaries. It preserves user and assistant roles in chronological order.

Codex error `-32601` means the method is unavailable. In that case send the
quoted history inline, as for other providers. Fail the attempt on other
errors because the history may already be present. A second request could
duplicate it. A successful handoff does not change the visible transcript.

This adapts the injection path in `de34391427`. The receiving session starts
fresh on a provider change. Reusing earlier native sessions with incremental
coverage, inherited fork history and side chats remain open. The local
Codex 0.179.0 app-server accepted an ephemeral history injection with no
model turn. Mock peers exercise the send order and both failure paths.

## Public head at `474fe55e41`

Reviewed the three public commits after `a7224e44c5`. Claude MCP jobs stay
visible as background work without creating empty subagent entries. Correct
the old agent stamp during display so reopening a saved thread needs no
rewrite. Top-level jobs remain active until completion. Jobs owned by a
nested agent stay under that agent, and genuine nested agents retain their
own lifecycle.

The CLI now defers loading the server and offline project orchestration
until the corresponding command path needs them. Live project operations
still use Not Codex's SQLite-backed local authentication to obtain and
revoke a short-lived session. Keep that access control in place. The Rust
checkout and cache workflow applies to three upstream native crates that
are absent here.

The audit at `02d4eee2c4` found 20,144 commits in the range and 2,941
conflicts in a simulated whole-tree merge. After classifying these three
changes, 20,065 commits remain unclassified. Several commits may cover the
same feature or already have a local equivalent. The continuous audit and
integration checkpoints stay in place.

## Public head at `bd8b923852`

GitHub pull request Markdown now turns issue references, commit IDs,
users and teams into links on the pull request's host. The parser skips
common false positives, including bot addresses, package scopes,
decorators, hexadecimal colors, file names and UUIDs. The renderer works
on prose before sanitization and skips code and existing links. Ordinary
chat and other forges keep their previous link handling.

Cursor and Grok use ACP in Not Codex. A sandbox startup refusal in either
adapter now tells the user to check the CLI and the host's sandbox policy
before reconnecting. The surfaced error omits the provider's diagnostic
and nested cause. The adapter keeps the user's access mode. Upstream's
SDK-specific text generation fallback and host setup instructions do not
apply to these ACP sessions.

The audit through this revision covered 20,146 commits and reported
2,944 simulated conflicts before this port. After the six decisions here,
20,061 commits remain unclassified. The continuous checkpoints remain
unchanged.

## Rewind recovery through `65564c6f2d`

The server now saves working files and each Git index before changing
a repository. It prepares the parent and participating submodules before
applying any restore. If Git or the provider refuses the rewind, the
scope restores files and staging in reverse order. A lock held by another
process remains intact. If recovery fails, the server logs the retained
`refs/notcodex/checkpoints/pre-rewind/` ref and backup directory.
Superseded refs are removed after the timeline records completion.

The recovery scope covers the filesystem restore and provider request.
Provider acceptance and database persistence remain separate operations.
A process crash or an ambiguous provider response can still require manual
reconciliation. Tests cover rejected requests, locked indexes, intent-to-add
in a linked worktree, and saved state when another process blocks recovery.

The public tip fixes PDF text matching across line breaks. Defer that change
until the client has a PDF search layer. Of 20,147 commits in the audited
range, 20,060 remain unclassified after these two decisions.

## Mobile images in the waiting queue

With `queuedImages`, `messageDispatch` and `queueAfterActive`, the mobile
composer can queue images with or without text. Save image bytes and the
command together in outbox version 5 before clearing the draft. Ordinary
messages still use version 3 and queued text still uses version 4.
A server downgrade leaves an unsupported image at the front of the thread.
A connection failure retries the same message and command IDs.

The server normalizes inline images before recording a V2 event. A failed
batch removes files it already wrote. A duplicate dispatch preserves the
original attachment and removes the extra copy. The tests cover storage,
version changes, WebSocket retries and delivery of an image-only request
after earlier work completes.

This adapts the queue ordering guarantee in `3e5c575acc` to the existing
inline transport. The audit through `65564c6f2d` has 20,059 unclassified
commits after this decision.

## Public head at `cdc5f80399`

A thread can have waiting work after a restart even though the command
worker starts without a transcript. Settle and snooze now read the stored
pending request counts and check indexed run statuses for that thread.
An explicit wait in the outbox blocks both commands, including after a
session error. A failed immediate start can still be dismissed after restart.
A running session still allows snoozing.
Older threads without V2 runs keep the adoption grace period. SQLite restart
tests cover queue cancellation and resolution of approval and input requests.

A host returning HTTP 500 now reports a server error in the shared connection
model. Web and mobile retain the trace ID and continue retrying. The user
can check Not Codex logs on the host without seeing internal error details.

The audit through this revision covered 20,149 commits. After these two
ports 20,059 remain unclassified. The continuous checkpoints remain unchanged.

## Returning to a provider through `6e24a682aa`

Migration 054 stores a pointer to the last claimed run per thread and provider
instance. Existing conversations have no inferred resume point. The pointer
includes a digest of the driver, continuation key, workspace, runtime mode
and model selection. It contains no messages or provider credentials.

The next eligible switch can resume a completed native conversation. The
run, its attempt and the visible user turn must agree. Only after the adapter
confirms the same conversation ID does the handoff omit exchanges the
provider already saw. The transfer uses turn insertion order so reordered
requests and identical timestamps remain distinguishable. A fresh session
gets the existing bounded history. A failed or uncertain send is ineligible.
Rewinding, deleting the thread or compacting context invalidates return
points. The claim checks for invalidation again before sending.

Tested round trips for Codex and Claude, a database restart, an instance
whose home changed, a missing native conversation, compaction and rewind.
The Codex CLI accepted a resume and a second injection across process
restart in an isolated home without a model call. Other drivers have cursor
format tests. Their live services were not contacted.

Of 20,155 commits in the audit range, 20,058 remain unclassified. The
current chat table spacing already protects the last column. The ledger
records five deferred changes for the server screencast encoder, compact
thread details, pasted text in forks, RTL label filters and Word previews.

## Desktop preview through `0e2905eb78`

Hidden tabs retain their viewport dimensions. While idle they suspend paint.
Concurrent automation calls keep the guest active until the last call finishes,
including failure and timeout paths. Status reads skip script execution in a
sleeping tab. Recording still requires a visible tab and stops on hide.

Scripted HTTP(S) sign-in popups retain their opener. Use isolated, sandboxed
windows with Node integration disabled. Block nested popups and deny requests
before registration. Ordinary web links still load inside the preview.

The two reviewed commits advance the continuous audit. At the same public
snapshot of `6e24a682aa`, 20,056 commits remain unclassified.

## Editing queued text

The Not Codex implementation of `queued-run.edit` from `de34391427` accepts
nonempty text for a waiting run. Web and mobile show the editor only for
loaded messages on servers advertising `queuedRunEdit`. The editor uses the
original text, including whitespace, even when an image name serves as the
display label. A failed save leaves the draft available while the run waits.

Resolve the target from the outbox and recheck it inside the event transaction.
Reusing the original message ID keeps the queue order, provider selection,
attachments and creation time. An accepted receipt can replay after delivery.
A new edit after release or cancellation fails. Reusing the receipt for
another run or different text also fails.

Model, context and attachment replacement remain separate work. Reject these
fields on this command until the server can apply and replay them together.
The larger engine port remains open.

## Timeline tasks through `0009aacdf1`

The upstream composer drawer later moved out of the composer in `bd3287b640`.
Apply its small-screen behavior to the Not Codex timeline. Preserve the
separate plan sidebar. The expanded list supports keyboard scrolling and
fits within 40 percent of the viewport height. Repeated step titles remain
distinct. Long plans use one progress bar and keep the current step visible.

At `6e24a682aa`, 20,055 commits remain unclassified. Earlier deferred work
continues to hold the integration checkpoint.

## OpenCode child requests and session teardown

The first part of `cb49e5d720` routes approvals and questions through the
parent thread. On a shared server, require a known parent or confirm the
ancestry with bounded session lookups. Keep unrelated messages and child
lifecycle events out of the parent transcript. A reply received during
lookup prevents a stale prompt from opening. On resume, subscribe first,
then recover pending permissions and questions from the server.

Close stalled teardown requests after one second and interrupt any lookup
still owned by that session. Interactive turn cancellation, server ownership
and model catalog changes in the same upstream commit still need review.
Leave the audit boundary at `0009aacdf1` until that work is accounted for.

## Claude plugin settings through `58deeea244`

The SDK, skill scanner and slash command probe now share the Claude
`--settings` parser. Launch plugin switches take precedence over local
project settings. Managed policy still wins. Inline JSON and paths with
spaces can be quoted. If reading fails, discovery uses the other settings
layers and startup reports an error without quoting the supplied value.

The periodic capability check keeps hooks and MCP servers off. Only
validated plugin switches and the three supported Anthropic authentication
and endpoint keys can pass through from launch settings. Ignore those keys
in relative files so a project cannot set account credentials for the probe.

The latest audit found 20,157 commits past the continuous checkpoint.
After these four decisions, 20,056 remain unclassified. The upstream
subagent paging cleanup is already satisfied. The Issues translation
and owned-task wait query depend on surfaces still missing here.

## Sidebar project filter

At `3dd7b33c78`, keep the selected project name in the existing sidebar
trigger. Show a separate reset button only while filtering by project.
Restore keyboard focus to the trigger when the button disappears. This
accounts for the fifth commit in the refresh through `58deeea244`, leaving
20,055 unclassified. The OpenCode work still holds the continuous audit.

## OpenCode interruption

Continue `cb49e5d720` with a single stop request per session. While it is in
flight, hold new prompts so they cannot steer the turn being stopped. Wait
at most ten seconds for confirmation. Keep the active turn on failure unless
a deferred idle notification established that the provider finished. On
confirmation, abort outstanding prompt requests for the interrupted turn,
clear its active state and start the next send with a fresh turn ID.

The adapter tests use controlled SDK promises to exercise concurrent stops,
timeouts, retries, late prompt acknowledgements and idle during both
successful and unsuccessful aborts. Model catalogs and server ownership
from the same commit remain open.

## OpenCode server ownership and discovery

Continue `cb49e5d720` by sharing one lazily started local server between
catalog reads and title, branch and commit generation per provider instance.
Release it after 30 seconds without a borrower, replace exited processes and
keep interactive session scopes and Not Codex MCP credentials isolated.
Explicit refresh still probes. Update preferences and periodic timers no
longer start background OpenCode processes. Failed probes retain known
models, skills and commands. A successful logout clears them.

Include the readiness fixes from `4408bf5a4f` and `5fa95d99af`. This leaves
20,053 unclassified commits at the reviewed head. Keep draining both pipes
after startup and bound diagnostic output as in `01f3e50eca`. Adapt the
OpenCode portion of `844d491ff8` to generate an in-memory local password if
none is configured. External servers receive only explicit settings credentials.

An isolated OpenCode 1.15.13 smoke test verified two concurrent catalog
reads and cleanup. OpenCode 2.5.1 has a different protocol. Recognizing
its ready line alone does not make the 1.x SDK support 2.x sessions.
The remaining client refresh, 2.x protocol and wider provider work need
separate review.

## OpenCode 2 discovery

Adapt version detection and the directory catalog from the public tree at
`58deeea244`, including default model selection from `b5b9a38d6a`. A legacy
health route that serves HTML or reports a missing path triggers a separate
JSON server identity check. Require a positive PID and a valid 2.x or later
version. Send credentials only to the configured server and stop on an
authentication error. Try an empty model list again once, preserve slash
delimiters in model IDs, keep custom models, and omit skill bodies.

In isolated profiles, two concurrent reads shared a server and shut it down
on release with both 1.15.13 and 2.5.1. The 2.5.1 run returned 13 models,
four commands and three skills. The 2.x snapshot stays in warning status
until the separate session and text generation adapters are integrated.
No model turn was submitted. Keep the parent orchestration disposition open.

## Changing a waiting run’s model

Continue the `queued-run.edit` contract in `de34391427` against the
`58deeea244` snapshot. Advertise `queuedRunModelEdit` separately so
older servers keep receiving text-only edits. Web and mobile offer an
unchecked option to apply the current model and its settings. Leaving it
unchecked preserves the admitted selection.

The command transaction validates queue membership, message identity
and provider instance before updating the run and saving its receipt.
Reject retries that change the model or options. At release resolve the
selection from the stored run again, since a concurrent edit may have
superseded the original request. Pin the model even when it matches
the thread default so an active session cannot apply a stale model. Preserve the thread default, queue
order and attachments. Verify both paths across SQLite restarts. Context
and attachment replacement remain open.

## Editing attachments on waiting runs

Continue the queue edit in `de34391427` against the `e97c1c7da0` snapshot.
Servers advertise `queuedRunAttachmentEdit` separately. Omitting the list
preserves files. An empty list clears them when text remains. Web can copy
ready composer uploads and mobile can pick images. Neither changes the
next message draft.

Verify ownership on the waiting message inside the transaction. Keep files
shared with other messages. Test stale references, duplicate uploads, clearing
text on a file-only request and retries after upload expiry or server restart.
Keep the parent disposition open for context edits and remaining engine work.
The refreshed range has 20,060 unclassified commits and 266 decisions remain
deferred across the ledger.

## Saved conversations and preview windows through `e97c1c7da0`

Port `345f7dd503` to the local router. An active cached conversation can
render while the environment list loads. Keep deleted and archived details
out of that fallback. Adapt `69af87b028` to the Not Codex right panel store.
Toggling DevTools, closing its panel or tab, archiving, settling or deleting
the thread closes its detached inspector. Merely hiding a row leaves it open.
Keep detached Ctrl+W handling scoped to DevTools on non-macOS hosts.

The other five changes in this window depend on upcoming V2 projections,
grouped sidebar rows, the integrated updater or the Word renderer. Record them
as deferred. Leave the continuous audit and import boundaries unchanged.

## Provider catalogs and saved selections

Continue `cb49e5d720` in both clients. Show a saved OpenCode model as
unavailable when a catalog refresh omits it. Keep the selection scoped to
its instance and preserve the saved options until discovery returns.
Honor hidden models and disabled plan mode. Validate known model options
against the catalog again after recovery. Other drivers keep their usual
fallbacks.

Mobile model settings can refresh discovery for new tasks and existing
threads. Concurrent taps share a request only within the same environment.
Do not commit a staged model on refresh. Leave the upstream disposition
open for connection readiness, stale idle events and steer admission.

## OpenCode event stream readiness

Continue `cb49e5d720` by waiting for the first `server.connected` event before
publishing a ready session, sending a prompt or restoring pending requests.
Concurrent starts share the published connection. Stop and startup cancellation
release waiters. A delayed stop cannot remove a replacement session on the same
thread. A timeout releases local resources after ten seconds of waiting without
aborting a resumed remote session.

Verified against OpenCode 1.15.13 in a temporary profile by creating a session,
reading its thread, stopping it, resuming the same cursor and shutting down.
No prompt was sent. Steer admission and idle reconciliation remain open.

## Composer menus on new tasks and existing threads

The earlier entries for `e723501227` and `9da0fab08e` missed two integration
points. The grouped web menu dropped skills and the client setting was absent.
The web and desktop setting now defaults to on. Disabling it leaves `$` available.
Mobile new tasks and threads share one menu. Only existing Codex threads offer
feedback. Legacy plan commands follow the local preference on both screens.

The shared skill search covers canonical Unicode equivalents, abbreviated names,
and exact names ahead of description matches. These changes cover `e898008959`,
`9301770ae9`, `3437fda0c3` and `c509e49a58` independently of the audit boundary.

## OpenCode follow-ups and completion through `0bbecfabf1`

Finish the OpenCode 1.x changes from `cb49e5d720`. Each submission gets an
OpenCode message ID. Match the user echo to that ID, keep a follow-up on
the active turn and discard status replies from older submissions. Recheck
uncertain idle events against the server. Serialize cleanup with prompt
submission and restore a pending idle check when a follow-up fails.
A reconnect that overlaps a request snapshot schedules another read.

An isolated OpenCode 1.15.13 process used a loopback model fixture. Two
prompts shared one turn, streamed replies and completed. The session
resumed with the same cursor after a stop. The [provider guide](../providers/opencode.md)
documents the separate 2.x discovery limitation.

The temporary settling policy in `0bbecfabf1` was superseded by `38154388d7`.
Keep the existing three-day default. Review merge-based settling separately.
The integration checkpoint stays in place.

## Work log and mobile composer through `ac3b2adf96`

Revisit the earlier `fa219001dc` and `4a9edff4c1` entries. Both the row
identity checks and the interleaved tool examples failed before this change.
Derive each immutable activity once, release cached rows when the activity
is collected and recognize both top-level and nested tool IDs. Keep turns
separate and preserve Not Codex subagent group anchors. The `b654911f8a`
test checks all 20,000 row identities and the appended command.

The mobile new-task change at `e898008959` is covered above. Defer the
shortcut label at `ac3b2adf96` until the composer supports stashing drafts.

## Unpin preference through `22c311ddec`

Use the same confirmation for the web and desktop keyboard shortcut, sidebar
button and context menu. The local sidebar routes both pointer actions through
`SidebarV2`. Keep the default off. A cancelled dialog leaves the thread pinned.
The preference participates in settings reset and desktop persistence.

## Holding a queue when stopping a turn

Continue `de34391427` with the manual queue commands and adapt `96f09c6558`
to Not Codex waiting messages. The separate **Stop and hold** action is
available when the server advertises `queueHold`. Both the named run and
the turn ID used by the clients must resolve to an active provider attempt.
Preserve plain Stop, individual cancellation and the session stop command.

Save the hold in the run projection in the interrupt transaction. A waiting
message added to a held queue inherits it. The delivery check reads the same
flag during normal operation and recovery. `queue.resume` releases the queue
in order. `queued-run.start` also moves the selected run to the front within
the same transaction. The original event and workspace remain authoritative
for the provider claim. Test both paths after a file-backed SQLite restart.

## Pausing waiting messages on provider failure

Continue the queue safeguards from `de34391427`. Hold pending user messages
when a provider start fails or the session enters the error state. A rejected
send must commit its hold before freeing the active slot. A session error can
arrive before the provider acknowledges the turn, so it also applies the hold
in the session event transaction. Include the server decision in the event
for connected clients. Snapshots read the same state after a restart.

Local adapters can report usage limits as ordinary errors. Pause on errors
without parsing translated provider text. This also pauses on a validation
error reported through those paths. The user can edit or cancel a waiting
message and explicitly resume once the problem is resolved. Provider-specific
reset timers, automatic continuations, worktree setup retries and delegated
completions still need their corresponding V2 state machines.

## Saving settings and expanding running tool groups

Reviewed eight more public commits through `c8f9d13bc74f1afaababda9aa7c213cd9e3e21b4`.
The server update waits for previous writes in its environment. Settings saves
can then proceed during the download. The separate update scheduler still
serializes upgrades through reconnect. On mobile, expanding a work group
shows the revealed rows immediately and keeps the fade for new events.

Adapted `70a416e5bf` to the Git driver. New checkpoint indexes carry a creation
time and a random UUID. Retry transient file locks on release and check each
repository at most hourly for stale temporary indexes. Both timestamps must
be over an hour old. Skip active captures, locked files and old naming formats.
The local driver writes to the shared Git object store.

Track the remaining five changes with their respective features in the ledger.
In particular, local Git pre-rewind backups can be the only recovery copy of
the index. Keep these out of automatic scratch cleanup. The contiguous review
boundary is unchanged. At this snapshot 20,043 commits remain unclassified.

## Settling threads and rendering the composer

Reviewed the contiguous range through `702a6ade3c69bf1c9ce06ad0451dbd8e0ecc7be9`.
Keep the three-day inactivity default and the one-hour guard for recent work.
Web and desktop now offer an independent merge switch. Closed pull requests,
pending work and explicit overrides retain their existing behavior.

The mobile composer sends the glass style directly to the native component.
Apply the rounded shadow to the outer surface and limit button shadows to
enabled primary actions. Keep the fallback for older Android devices.
Keep the standalone glass experiment, local package versions and
review policy. The Codex input reader already joins fragments at line breaks,
limits message size in bytes and handles a final line at end of stream.

The review covers 930 consecutive commits since the import. At `c8f9d13bc7`,
20,038 remain unclassified. Keep the integration baseline in place while
earlier deferrals remain open.

## Retrying preparation for an existing worktree

Continue `de34391427` with a server-owned `prepared-run.fail` and a capability-gated
`prepared-run.retry`. When recreating an existing worktree fails before provider
delivery, persist a failure with the original request pointer. The retry command
carries the run and thread IDs. Recover the server's request, preserve its model
and message, and commit a new event sequence against the same run. Recovery
after a restart follows the normal claim path.

A retry requires an unclaimed request with no provider attempt and a matching
project root, branch and path. The same workspace checks apply on activation
and at claim. A new send, stop, provider switch, archive or workspace change
invalidates the original retry. When the user resumes the waiting queue
instead, the failed message stays in history. New worktree creation at
bootstrap, setup scripts and deferred launches are separate work.

Reviewed the public snapshot through `67f3aacf66bce021d910e255bc6549774177a235`
for two additional changes. Local Codex follow-ups already use `turn/start`.
The new integration assertion covers skill text and the active interrupt target.
Keep the Nitro renderer patch with its mobile client. The current client uses
the Expo feed. The contiguous review boundary is unchanged.

## File comments and preview visibility

Reviewed through `de7f64b0533d372993c9cc01c1d6a66cf1d15858`. File annotations
follow the active composer. Returning to a file restores unsent comments whose
quoted lines still match. Edits can move their anchors. Removing a comment
from the prompt removes its annotation.

For `622ca3fb3c`, the desktop preview host now waits up to three seconds within
the request deadline for the target surface to become visible after a reveal.
It reads visibility after asynchronous viewport and page status calls. The
existing Electron host uses surface ownership. The server browser's streamed
viewer lifecycle still needs review when that transport is integrated.

## Preparation progress and cancellation

For an existing worktree that needs recreation, the V2 run enters `preparing`
before Git runs. Record its branch, project root and worktree path together.
Revalidate the destination after Git finishes and at provider claim. On
restart, resume the same run and skip worktree creation if the path already
exists. A targeted interrupt before claim can hold queued messages without
interrupting the provider. Clients still using queued cancellation can cancel
the pending send during preparation.

This adapts the preparation lifecycle in `de34391427` using the local outbox.
New worktree launch, setup-script progress and the public deferred dispatch
contract remain separate migration steps.

## Title generation and usage filtering

Reviewed through `5c789c2fab8a14f7000d32d56bdc6d7405d46241`. The first-turn
title task retries twice with exponential backoff. The user can still rename
the thread during generation. Only title generation is retried.

Claude Code's local placeholder model is excluded during both transcript
parsing and cache restore. Preserve other models in the same file. The Pi
scanner and the translated license catalog are separate additions. Carry
the faux-provider and accent-insensitive search fixes with those features.

## Deferred launch for new worktrees

Ported another part of the orchestration change in
`de343914273eceb852a1d1d739cd1d38df7796ee`. On servers advertising
`deferredWorktreeLaunch`, web, desktop and mobile can commit a new thread,
its first message and a preparing run together. A server-reserved worktree
path and persisted setup phase support recovery before provider delivery.
Verify an existing checkout against Git on restart. Carry unfinished setup
to the next message if the first one is skipped. A script whose launch was
interrupted needs user acknowledgement before the original run continues.

Keep Not Codex's branch naming, origin preference, project scripts and
bootstrap for older servers. The public workspace model, including tracked
worktrees, multiple repositories and cross-environment launches, still
requires separate integration and migration tests.

## New threads in the project root

The project-root strategy in `de343914273eceb852a1d1d739cd1d38df7796ee`
now uses the same atomic message and run intake as a new worktree. A separate
`deferredRootLaunch` capability keeps clients compatible with servers that
can only prepare new worktrees. Resolve the path from the project and retain
its optional branch. Wait for earlier thread deletion to finish, then check
the destination before opening a session. Root launches do not start project
setup scripts. Keep the existing bootstrap for drafts pointing to an existing
worktree until their path checks and recovery are integrated.

## New threads in an existing checkout

Adapt the existing-worktree strategy from
`de343914273eceb852a1d1d739cd1d38df7796ee` for drafts with a named branch
and selected checkout. Use `deferredExistingWorktreeLaunch` independently
of root and new worktree capabilities. Keep detached checkouts on the
original bootstrap path.

Verify the branch and path together across Git result pages. Restore a
missing managed checkout from the existing branch when the parent resolves
inside the server worktree directory. Keep the run retryable if a selected
external directory disappears or now belongs to another branch. Never start
project setup again for an existing checkout. Multi-repository task folders
and cross-environment launch remain separate migration work.

## Tailscale HTTPS and local-only mode

Reviewed through `97fe3948ddd0131c37abc6635d200630d41afdba`. Desktop
deliberately skips detection when both LAN access and Tailscale Serve are
off. Offer HTTPS setup with a pending MagicDNS address in that state and
keep the confirmation dialog. The configured switch remains available to
disable Serve when disconnected. No connection setting changes on page load.

The running tool labels already avoid animated background repaints. Review
the mixed native and delegated task ordering change with the provider-core
instructions when its delegation tools are integrated.

## GitHub review verdicts

Adapted `5941d0e241691953ec943a159e9c7a031cb3063f` for both PR listing
paths. Read the latest reviews and the latest reviews with verdicts so a
later comment does not erase a bot approval. Exclude minimized reviews and
preserve GitHub's explicit decisions. A visible approval cannot clear a
required review. The single-repository path reuses the existing avatar
lookup. Older Enterprise servers can fall back to the summary.

## Continuous review through `ebb9b9fda0`

The next 14 commits include four earlier ports. Two cover file attachments and
automatic titles. The Claude adapter already avoids extra context calls
and the project picker already clips long names. The PR comment change
refreshes the mounted activity query after the edit succeeds, using the
original environment, project, repository and number.

The Expo 57 upgrade and native header patches require a coordinated mobile
build. Keep the custom glass chrome and Not Codex title during that port.
The ledger also tracks outstanding settings, theme and stash work. Leave
the integration checkpoint in place while those changes remain open.

## Live Codex follow-ups

Continue `de34391427` against the public snapshot at `76e478689f`. The
`codexActiveSteering` capability lets web and mobile capture the active
turn when the user sends a follow-up. The server resolves that turn to its
run, or accepts the upstream `steer_active` target run directly. Check
ownership, workspace, modes and open requests during admission and again
when claiming delivery. Codex receives the native thread, expected turn,
message identity and input through `turn/steer`.

An accepted follow-up adds one user message to the existing turn. Cancellation
of unrelated queued work leaves the follow-up intact. A rejected delivery
adds an error activity while the run continues. Recovery can deliver pending
work to a surviving attempt. It marks an interrupted RPC with an unknown
outcome as failed and never repeats it. Only acknowledged follow-ups enter
the bounded history on a provider switch.

Keep slash commands and skill mentions on the ordinary send path, preserving
`67f3aacf66`. The mobile outbox stores the turn in version 6 and waits
during a server downgrade. Other adapters retain their existing behavior.
The audit baseline stays in place.

## Explicit restart of an active run

Continue the V2 port in `de34391427` with `message.dispatch` mode
`restart_active`. A caller can name the run directly. Web and mobile bind
the action to the turn on screen so a delayed command cannot move to a
new attempt. Mobile outbox version 7 retains the target and action across
reconnects and waits when the server lacks `restartActiveRun`.

Validate the provider instance, active run, open requests and checkout
before interrupting. Keep the original attempt active until a matching
terminal event is committed. In that transaction mark it superseded and
schedule the replacement on the same run. Each attempt has a distinct
root, message and ordinal. The checkpoint history retains earlier captures.
The current run links only to its own root checkpoint.

Stop cancels a pending restart. The interrupt response alone cannot release
the next send. Recovery can issue an unclaimed interrupt against the same
live attempt or deliver a committed replacement once. Warn on a lost reply
and hold dependent work on a lost session. If a provider reuses a superseded
turn ID, hold the queue to avoid confusing the two attempts.

## Restarting with another provider

Web and mobile show the destination instance and model before confirmation.
Both require the server's `restartWithProvider` capability. Mobile outbox
version 8 saves the confirmed source alongside the turn and selection.
Reject stale transfers and slash commands before interrupting. Check that
the destination is installed, enabled and available before claiming the
interrupt. Commit the model change and handoff with the replacement start.

For compatible instances, resume only a verified native conversation ID.
If the new session has a different ID or cannot share that conversation,
provide bounded text from completed turns and the interrupted prompts of
this run, including acknowledged follow-ups. Exclude unread work, prior
attachments, partial answers and session credentials. An ordinary switch
afterward still uses completed turns only. Codex uses native history
injection and other drivers receive quoted text.

Keep messages that were already queued with their original provider.
When one is released, return to its owner with recent completed context.
Test this across a server restart and check that reloading the web client
during an interrupt cannot start a second replacement. The broader engine
port remains open and the continuous audit baseline stays in place.

## Steering while a provider starts

A V2 caller that names the starting Codex run can now send a follow-up
before the turn acknowledgement or the session update. The request waits
in the editable queue with its original command receipt. When both signals
arrive, the server rechecks the run, attempt, model, workspace and current
message in the delivery transaction. A successful promotion retires only
the waiting run and binds the same message to the live turn. Its provider
send uses the existing steering outbox and recovery rules.

Stop, cancellation, maintenance commands and skill mentions keep their queue
semantics. If the original attempt is lost on restart, hold dependent work
until the user resumes the queue. Web and mobile still capture an existing
turn ID for their normal follow-ups. Both remove a promoted message from
their waiting list as soon as its turn binding arrives.

## Sending a queued message into the current turn

Continue the V2 queue integration in `de34391427` against `682f069469`.
Web and mobile can promote a waiting message to a Codex follow-up using
`queued-message.promote-to-steer` when the server advertises
`promoteQueuedMessage`. Clients send the waiting run ID and the active turn
or run ID. The server reads the current text and attachments and checks the
model, workspace, pending requests and live attempt before it retires the
waiting run. A retry has to match the original queue entry and target.

Automatic promotion still requires a follow-up parked for that specific
starting run. A manual promotion reuses the same delivery and unread-message
recovery path. An incompatible model, held queue or stale target leaves the
message waiting. This command does not switch providers or stop a turn.

## Recovery of unread Codex follow-ups

Continue `de34391427` against `b909bbbd0a`. Codex servers advertising version
0.166 or later can record a user message by client ID. Track each steering
request before sending it. Accept a receipt from the root conversation and
the targeted turn, including either item event or the final turn contents.
An unknown or older server keeps its previous delivery behavior.

When a turn completes normally, restore accepted follow-ups without receipts
in the same transaction as the session update. Keep their message IDs,
edits, attachments, model and queue positions. A promoted message retains
its position from before startup completed. Queued events and queue moves
keep web, mobile and reloaded snapshots in sync. Exclude unread messages
from the completed turn's context on a provider switch.

Stop, errors and a changed delivery target leave a warning instead of
automatically resending the message. A rejected or uncertain RPC never
authorizes a retry. Recovery after a server restart uses the committed
waiting queue. If the server restarts with a steering RPC in flight, publish
one warning for the original message before retiring the claimed delivery.
A stable command receipt prevents duplicate warnings after a second crash.
Web and mobile keep these warnings visible when turn work is collapsed.
Delivery after RPC acceptance but before turn completion can still be
uncertain if the server crashes.

## Commands during a Codex turn

Adapt `c385377544` to the existing V2 queue. On a running Codex session,
a slash command without attachments and a message mentioning a skill wait
for a new turn. Follow-ups to `/compact` or `/logout` wait too. Look up
the active request from the durable projection so the decision still works
after reconnecting. A path such as `/tmp/src/file.ts` remains ordinary text.

The existing queue handles edits, cancellation and release. The original
receipt retains the requested dispatch mode and the target run and turn
for a steer. Retrying after release cannot enqueue a second copy or change
the target. Legacy clients and the other provider adapters keep their
existing paths.

## Continuous review through `7980dfddb1`

The next ten commits include a composer banner rewrite and its revert.
Their combined web diff is empty. Keep the local terminal font helpers
because the settings preview and terminal drawer still use them.

Repeated desktop overlay notifications now preserve the preview state
object. Each tab still receives changes to navigation, loading, zoom and
control. Screen recording retains every frame. The sidebar shows each wake
time once, including Sunday mornings when both calendar choices point at
Monday and afternoons when a relative preset lands on the evening preset.

Metro can reuse its cache. The mobile client retains its custom schemes,
showcase port and runtime fingerprints. Use `vp run dev:client:reset` for a
clean start. Native performance changes, composer tabs, nested Markdown
images, mobile transitions and video playback remain in the review ledger.

## Grok model changes and PR checkout recovery

Through `7880a6e583`, Grok can select a different model on the next turn
without losing its native session. The adapter already supports this choice.
Remove the restriction from discovery and test the original resume cursor.

The five new commits through `71a6a2f8e2` include two applicable PR fixes.
A deleted checkout can still reserve its branch. Git can refuse the fetch
before it attempts to create the replacement worktree. Check the exact
branch after either failure and retry only after releasing a missing,
unlocked, prunable entry. Keep other checkouts registered.

The GitLab detail page waits up to three times for a pending conflict check
when the viewer can merge. A failed recheck retains the last successful
response. Separate permission and reviewer requests avoid this wait.
The remaining changes depend on the workflow test harness, Cursor account
history and rendered formula search.

## Usage estimates, command lookup and image previews

Review the seven commits through `5885a68adb`. A qualified rate no longer
overwrites the bare model's cached token rate. Keep an ambiguous model
unpriced and invalidate old estimates. Both shell probes drop stray Windows
quotes before merging PATH entries in preference order.

Assistant Markdown images use the existing Not Codex viewer. Leave linked
images inside their original link. When a caller blocks remote images, skip
the link favicon too. Keep the current window controls and place the viewer
above them. Mobile document transfers still need durable file ownership.
Repository-specific writing instructions need the corresponding style selector.

## Public head at `b909bbbd0a`

The work log now recognizes common buffering, session, sleep and I/O
priority wrappers and keeps the original command available. A separate
upstream change resolves symlink ties for CLI thread selection. Another
retains delegated questions and held answers across restarts. Carry those
two changes into the CLI thread resolver and V2 task service when porting
their respective data models.

## Workspace refresh after agent edits

Adapt `e09b88b6a5` to the Not Codex environment queries. Completed file
changes and shell commands refresh the Git status, live diff and open file
browser. A checkpoint also triggers a refresh when a provider omits tool
activity. A selected file with a pending local save waits for that save to
finish, then reads the latest version once. Historical checkpoint diffs
stay pinned. The existing text preview has no separate workspace image
endpoint to invalidate.

## Citations, template cards and tool failures

Adapt `c1e70b5f8c` and the backslash correction in `2efb8178d8` to both clients.
A file citation opens through the current file-link handler. Template cards offer
a prompt in the current draft and leave sending to the user. Code examples,
malformed directives and pull request bodies keep their literal text. The
clipboard uses the visible citation and template text.

The Windows setup in `e4f7b14fab` targets upstream project configuration.
Keep Not Codex project scripts and `NOT_CODEX_PROJECT_ROOT`. Settled turns
already fold interim messages as in `17c48f7fc1`. Apply `8b817cbcaa` to
warning and failure indicators while retaining the tool identity and details.

## Public head at `56e272e22c`

The seven changes since `b909bbbd0a` include two fixes for existing surfaces.
In the V2 sidebar, a new tab inherits the most recent project choice. Reloading
a tab restores its own filter, including an explicit selection of all projects.
An unavailable group falls back to showing all projects until it reconnects.

The effort menu looks for the typed letter in the visible labels before
using the physical key on a non-Latin layout. Keep the menu's existing
handling of Latin letters, modified shortcuts and text composition.

The PR review guide, merge tool description, translated settings search and
calendar labels depend on their respective upstream features. Keep the five
corresponding commits deferred in the ledger.

## Public head at `3431383162`

When the Codex CLI returns a ChatGPT sharing rejection for unsupported input,
show which inputs are supported. Preserve the original notification for
diagnostics and keep the same guidance on the failed turn. Only explicit
sharing codes qualify. This does not change authentication or retry policy.

The Claude idle compaction fix needs cache-expiry scheduling and a way to
query pending background results. The peer transfer fix needs a record of
where a limited-link thread originated. Both remain deferred.

## Public head at `550ef763ca`

The newer group dialog retries partial changes after re-reading the affected
threads. Apply that behavior with V2 thread grouping. Preserve the local
Android header and logo.

## Public head at `682f069469`

The project dialog offers a choice of SSH or HTTPS when the original address
can be converted. Keep the original transport until the user switches. Map
GitHub and GitLab SSH aliases to their web hosts, including explicit port 443.
Keep self-hosted custom ports unchanged. Automatic retry on authentication
failure remains a separate server change.

## Pull request layout and public head at `d06fc84f61`

The continuous review now reaches `7963ac7404`. Keep local package versions.
The early iOS voice change used a patched Apple package. Upstream now loads
a dedicated native module. Bring over the current implementation with the
capture lifecycle and checks that protect edits made during transcription.

Pull request metadata and line counts share separate grid columns. Expanded
search keeps the page heading accessible and leaves room for filters. Both
detail headers indicate that the number opens the host. The accent-insensitive
workflow search change needs the workflow inbox and its questions.

## Public head at `4e92abc0ca`

The latest Git status fix moves file operations outside the event loop
while preserving the lock around the final index swap. Carry this with the
copied-index refresh implementation. The new mobile provider settings span
89 files and include shared secret handling and web onboarding changes.
Bring over the shared editing and save logic with the mobile screens.
Restart already uses the configured instances and checks their availability.

## Mobile attachments through `f9137a0c89`

The compact and expanded thread composers and the new task screen use
the same attachment picker. Keep the existing image paste path and the
aggregate size limit for incoming screenshots. Apply the destination
environment's file limit when a share enters a project. Only release a
saved file once no draft, pending message or shared item references it.

Persist file references before dispatch. Recheck pending uploads on retry,
including after an environment reconnect. An edit during upload invalidates
the old attempt. Files can travel alongside inline images on existing V2
queue and restart commands. The server test deletes the pending upload
before replay and verifies that one run retains both attachments in order.

Use theme colors for native menu icons. Keep the Not Codex Android menu
and explicit queue and restart controls. The separate iOS voice input
port still needs its native module and recording controls. The integration
checkpoint stays in place while earlier deferred work remains open.

## Web activity and composer through `3f62e6fa65`

Ported `30175a8af0`, `9842518c9a` and `3f62e6fa65` together. Group consecutive
updates into a single expandable row, keep agent controls separate, and attach
current tasks and sync state above the composer. Preserve local command normalization,
completed task history, per-environment drafts, queue actions, provider restarts,
compaction and the Not Codex theme. Keep the existing overlay measurement for the
scroll button and the timeline. Both need the full height after the last spacing fix.

The prompt stash uses its own Not Codex storage key. Uploaded files remain bound
to their environment. A failed verification, thread change or full destination
leaves the stash intact. Test the transfer by saving text, an image and a file,
restarting a V2 run on a second provider instance, reloading and restoring the entry.
The test uses isolated state and a simulated Codex peer.

The public branch reached `5ee8ba2899` during this port. The contiguous integration
checkpoint remains at `1a6599437b` while deferred work is outstanding.

## Claude follow-ups on a running V2 attempt

Continue the port of `de34391427` using the Claude adapter at `917cbf39fd`.
Gate web and mobile delivery and queue promotion on `claudeActiveSteering`.
Check the provider instance, turn and native session before offering a prompt
to the live SDK query with next priority. A late send cannot open a new turn.
Keep explicit Stop, approvals, skill expansion and manual queuing intact.

Track prompt UUIDs across command lifecycle events and result echoes. Hold
an earlier successful result while the next reply is pending. Retry explicit
discards in queue order on normal completion. Older CLIs that omit echoes
cannot establish that a message went unread, so avoid automatic redelivery.
See [Claude model changes](#claude-model-changes) for live model selection.

## Browser recording and desktop tab ownership

Port 3958111057 with the display media implementation from ef7014d851,
the bitrate and format choices in 3941c2a1de, the bounded warmup from
a31f1f2086 and the resize correction in d50a6fdc30. Use the local General
panel for the frame rate. Keep the Not Codex preview partition, screenshot
controls, detached inspector and existing automation commands.

Each pending capture is valid for one video request from the app frame that
owns the guest. Match desktop state to the environment, thread and tab before
routing an automation request. Changing panels keeps a recording alive.
Closing a tab retires its capture. Reserve a unique filename even when
two encoders finish in the same millisecond.

Check the built Linux desktop with an isolated profile and an animated guest.
Start at 800 by 450, switch to portrait, then decode the saved clip and sample
both colors. Also verify the inspector toggle and Ctrl+W. Keep the broader
picture-in-picture work in 32af2f0024 open. Server-hosted capture, file
transfer to remote agents and optional input overlays still need their own ports.

## V2 client attribution and draft submission

The review through `35da581331` includes the CLI origin change in `2921050c69`.
The engine accepts optional client information per command. Record the original
surface and version in event metadata, including when one V2 message emits
multiple events. A retry returns its original receipt. No attribution is required
for older clients, and a claimed client surface never grants privileges.

The mobile draft waits for submission and share handling before the parent
sheet navigates. Preserve the offline outbox and live activity setup. The
existing Expo glass module covers the remaining controls with the same
non-glass fallbacks. The app configuration stays under `apps/mobile`.

## Live tools in the work log

Adapt `5ee8ba2899` to the Claude adapter used by Not Codex. A qualified MCP
name gets a readable label while its arguments arrive. A matching display name
from the assistant snapshot supersedes it. Keep the original name and inputs
for details and permission requests. Route named starts through the same
client presentation logic as subsequent updates without rewriting saved events.

Port `5ce92c2f19` and the timer change in `006d7e38f0` to the mobile work log.
Only highlight tools on a running turn with a live work indicator. Keep the
existing disclosure, copy actions and colors. Pause the animation on loss
of focus, in the background or with reduced motion enabled.

## Desktop runtime

Use Electron 44.13.3 from `c0594dce53` with the guest storage cleanup in
`4a9d2d0ced` and the async clipboard APIs in `299404a754`. Report rejected
text and PNG writes to callers. Preserve the preview artifact checks, app
identity, profile locations and packaging. Native window capture is separate
from recording an embedded preview and still needs review.

On isolated Linux X11 and Wayland displays the built app opened a new thread,
cleared guest cookies, copied text and PNGs, recorded decodable H.264 across
a resize and closed detached DevTools without closing the main window.
Chromium's displayless Ozone mode crashed at first window creation. Use a
virtual display for Linux smoke tests. Windows and macOS remain untested.

## Claude foreground work during steering

Adapt `efc6af690a`, `1b7ab49875` and `f13285daba` to the V2 steering
outbox. A direct web, desktop or mobile follow-up can ask Claude to move
a blocking shell or agent call to the background. Other origins allow
three seconds for task registration. Keep the prompt at next priority
and use its receipt for delivery. A failed move never resends the prompt.

Use the root assistant message and tool ID to avoid nested tools and
earlier commands that later calls might depend on. Recheck pending input,
approvals, task state and the live turn on retries. Apply the prompt
clarification from `0633beaea7` with our product name. See [Claude background waits](#claude-background-waits) for the MCP tool.

## Bounded live streams

Adapt the V2 live buffer through `1b6a4dd77c` to the existing WebSocket
shell and thread subscriptions. Subscribe before reading the snapshot or
replay cursor. Limit each live buffer to 1,000 events and 8 MiB of estimated
serialized event data. Filter thread events before charging the buffer.
Keep database replay and snapshots independent of the live queue.

Overflow releases the source and reports a typed snapshot error even if
closing the source interrupts a waiting pull. The shared client retries on
the same session from its last applied sequence. Preserve the local shell
coalescer, thread activity projection, snapshot fallback and older clients.
The remaining V2 wire format and producer changes still need review.

## Claude model changes

Apply `5984bbb36e` and `a732caa7d2` to direct and promoted Claude
follow-ups. Record the picker change and the delivery in one transaction.
A retry uses the original receipt. Unread recovery uses the stored selection
even if a later prompt switched back. Web and mobile negotiate the ability
to change models. Mobile saves the selection with the target turn so an
offline retry cannot issue a separate settings command.

Serialize model and flag changes on the existing SDK query. If either
fails, stop delivery and reapply the selection on the next request.
Recheck the target, Stop and pending approvals before offering the prompt.
Changes that need a fresh query keep the current settings for this prompt
and the new selection for the next turn. Retain Codex steering constraints
and the existing restart and provider handoff paths.

## Claude follow-ups at the end of a turn

Adapt `0c90f2b889` to the Not Codex Claude adapter. The CLI can abort a
stream or a tool to answer the next prompt. Keep the current run and
attempt open across that event, even after an earlier result arrived.
An explicit Stop still closes the session.

Record a follow-up before preparing attachments or changing models.
If Claude completes the turn during preparation, the terminal event
identifies the unsent message. The server restores it in queue order.
The same transaction cancels and restores pending deliveries that the
worker has not yet claimed. It does not retry a delivered message solely
because a CLI omitted its prompt UUID.

The queued promotion optimization in `2eae88f4b5` already applies here.
`ActiveSteering.promotion` reads the selected queued message by run ID.
The target lookup checks the active attempt and provider session. No
completed conversation history is needed to promote the message.

## Worktree preparation

Adapt `ef84bc9873` to the Not Codex draft and durable launch paths. Wait
for the first provider turn, a terminal startup status or a failed preparation
before leaving the draft. Keep the original message anchored through the
transition. Show connected mobile submissions with the existing live work
label. Offline submissions retain their queue controls. Filter routine
setup notices in the shared work log while keeping errors and retry actions.

## Long-thread provider switches

Adapt `c0d02a7b37` to the existing Not Codex handoff query. Our projection
already omits tool payloads and reads up to 24 exchanges. Migration 55
adds an index for turns in thread order and partial indexes for superseded
attempts and delivered steers. The query can stop at the history limit
without sorting the full thread. Verify the plan against the SQL issued by
the handoff service and compare history before and after the upgrade.

## Subscription replay

Adapt `73223b1c29` and `a2a1f2b50f` to the Not Codex event store.
Record the latest change for each of the 50 most recently changed projects
and threads after commit, including replay after failed projection. Never
retain message bodies in this log. Only trust an uninterrupted range through
the captured head. Cold shell replay reads up to 1,000 headers within an
8 MiB payload budget, then falls back to a fresh snapshot. A failed row
refetch interrupts delivery before a later row can advance the cursor.

Use the same SQLite predicate for thread paging watermarks and replay.
Check at most 129 matching rows to enforce the 128-event limit and
measure both raw and projected data against separate 1 MiB budgets.
Live events start after the captured replay or snapshot sequence. Queue
holds and releases reach active and reconnecting clients alike.

## Compact shell delivery

Adapt `005e265698` to the Not Codex sidebar. Web and mobile request compact
initial and archived snapshots and live rows. Reconstruct required defaults
and repeated strings before validating the original schemas. Preserve the
distinction between absent and cleared fields for pins, snoozes, plan
progress and background activity. Existing clients continue to get complete
rows without the new flags.

Diff coalesced thread rows per subscription. Retain up to 2,048 baselines.
Send a complete row on first delivery, after eviction or removal, when an
optional field disappears or when more than 12 fields change. Keep every
sequence and timestamp update for optimistic command acknowledgements.
A patch without a baseline forces a fresh snapshot. Older settled paging
depends on the separate projection migration.

## Thread history transport

Adapt `80455376f0` to Not Codex HTTP thread snapshots, older pages and
WebSocket fallback snapshots. Web and mobile opt into per-response ID
tables. The shared codec leaves unique and short IDs inline. Expand
references before schema validation and keep provider payloads, attachments,
text, paging cursors and model options outside the table. Verify that the
decoded snapshots match legacy HTTP output for both Codex and Claude.
Live events and stored history retain their existing representation.

## Handoff routes, assets and client compatibility

Review through `929f7e6479`. Serve long escaped handoff IDs over the
authenticated snapshot route. Limit usage cache pruning to the directories
actually scanned. Keep shell and inherited Windows PATH entries ahead of
fallback CLI directories. Adapt `057c693a9c` for bare Windows shell names.

Adapt the chat layout to fit long project and workspace names. Keep the
project first in the Not Codex header and retain the mobile context selector.
Apply `aaccfe0e4b` to the model picker so a fresh search starts with an
empty query. Revisit `e44e647819` with the spreadsheet viewer.

Support single byte ranges for video assets. Preserve download headers,
use full files for unsupported ranges and reject out-of-bounds reads.
The native video player, local attachment cache and image and PDF
presentation from `31c1c5996f` and `f8e4accf27` remain deferred.

## Moving threads between workspaces

The Not Codex command engine now accepts `thread.workspace.move` from clients
that detect `threadWorkspaceMove`. Web, desktop and mobile share the same
destination checks. Choose **Move thread…** from a thread menu. Select a
project on the same environment. Leave the folder blank to use the project
root, or enter an existing absolute folder on that machine.

The move keeps the thread ID, messages and run history. It clears the old
branch, linked pull request and provider session. Files and terminals stay
in place. The next turn starts a fresh session with recent conversation
context. A restart between the move and the next turn preserves this rule.

The server checks the expected project and folder. It rejects moves during
active work, pending requests, queued runs and checkpoint capture. Tests
cover delayed provider events, replay after restart, symbolic links and a
folder that disappears after a move.

Migration 56 records the starting checkpoint for each moved thread. Git
worktrees can share refs. The destination gets its own baseline so rollback
preserves any local changes that existed when the first new turn started.
Earlier checkpoints stay in history. Rollback cannot cross the move.

### Repairing a missing project folder

The `projectWorkspaceRepair` capability enables explicit repair from the
move dialog. The server verifies that the original folder is missing and
resolves the replacement directory. An unreadable path or a timeout stops
the repair. The server stores the requested paths for retries after restart.

The repair changes all threads that use the project folder in one transaction.
Separate worktrees keep their sessions. Background work, pending requests,
queued runs and checkpoint captures can block the change. The checkpoint
guard includes archived threads, completing `56d114d516`.

### Detecting a missing workspace

The provider reactor checks the working directory before opening or reusing
a session. It still tries to restore an existing Git worktree first. If Git
fails and the folder remains missing, the error includes both the path and
Git's reason. This covers `076a4493da` and keeps the worktree setup retry.

Clients use `threadWorkspaceRecovery` to detect support. They call
`orchestration.getWorkspaceStatus` only after a matching session error.
The authenticated request takes a thread ID. The server resolves its current
path. A stale response, timeout or permission error cannot block the composer.

Web, desktop and mobile keep drafts available. They block delivery until the
folder returns or the user chooses another workspace. Users can still edit
or cancel waiting messages.

### Recovery on disconnected drives

Both launch and session recovery pass the requested path and branch to Git.
Recovery leaves unrelated worktree registrations in place when a drive
is disconnected. It checks the folder again after it locks an empty
registration. A retry recognizes the lock it created. A user lock or a
folder that contains files stops cleanup. These checks cover `45ec281e72`.

### No project

The server advertises `scratchProjects` and provides `projects.ensureScratch`.
It keeps one managed project in the server data folder. The server checks
the real path of a symbolic link before it claims a folder (`50952beccc`).
It rejects Git checkouts and roots that belong to another project.

The engine checks command receipts and move restrictions before it creates a
thread folder. The stored thread and the provider use the same directory.
Existing folders stay separate, including folders from deleted threads.

The move dialog supports No project on web, desktop and mobile. Review new
project creation in the dialog, navigation and translations from `cb1ea9a213`.
Scheduled runs (`1db05fa8d4`) and conversion to a project (`58e60bf5e8`)
still need review.

## Conversation forks

The `threadFork` capability enables `thread.fork`. Clients specify the
source thread, source provider turn and new thread ID. Both sidebar menus
can fork at the latest finished turn. Web and mobile can fork at a selected
reply. Clients wait for navigation data before opening a web fork.

The V2 command queue checks the selected turn against the current projection.
The event transaction saves the source reference, bounded text and a pending
handoff in migration 057. The history stays out of the shell and event stream.
The first eligible message uses the existing provider handoff logic. A nested
fork adds its own exchanges within the same limit. Deleting a fork clears its
snapshot. Deleting its source leaves the fork usable.

The fork starts without source pinning, settlement, title jobs or move state.
A project checkout stays shared. No project allocates another folder. A
linked pull request keeps its reference. This covers the applicable changes
in `8670378049`, `7f005d4d8d`, `25caf625e5` and `d4004c5e8d`.

The portable path does not copy a provider session, credentials, tool output
or attachments. Other native providers, token usage, side chats,
relationship groups and merging a fork back still need integration.

### Native Claude forks

Migration 058 stores the parent assistant UUID for a completed Claude turn.
The V2 transaction checks the native session against the run attempt.
It records the provider identity from the original send. A later turn
or a subagent reply cannot replace the selected point. The fork keeps its
own copy of that point and the text snapshot after source deletion.

The first send checks the original handoff, provider identity, model,
runtime mode and workspace. The server runs the Claude SDK in a worker
with the selected provider home (`04013723ef`). It supplies the exact
message UUID even if the source is busy (`2904c397ad`). It only omits
the text snapshot when the new session ID matches the SDK result.

A missing transcript, unknown UUID or changed identity uses the portable
path. Test project root changes (`543ee27fa8`) and inherited history after
undo (`3f48896580`) separately. Existing turns without a recorded UUID
retain the portable path.

### Native Codex and Pi forks

Migration 059 keeps pending Claude copies and completed UUIDs. V2 checks the
provider session ID against the original run before it records a fork point.
The adapter must confirm a different child session. Only the first eligible
send can replace the text snapshot with that session.

Codex 0.156 and later receive the selected turn as `lastTurnId` even if a
newer turn is running (`23c339e8be`). Use `excludeTurns` to keep the
response small (`b125e89768`). Resume and fork requests carry the selected
reasoning effort (`33369749ea`). If Codex rejects an archived source,
keep its archive state and use text (`9c8942480e`).

Pi reads persisted entries as a stream (`7e85ea2ad6`). It receives a temporary
copy up to the selected entry. Check the child session and request entries
after that point. Allow only model and thinking level changes there.
The temporary file is removed after startup. Use the source link in Not Codex
for navigation because Pi records the temporary path as its parent.
A restored session requests entries after the last saved ID. Later turns
use the previous leaf. A missing cursor can use the full listing.

## Worktree startup and desktop previews

The first provider turn can run while the branch name generator waits
for a provider update. The test for `6c5a94b4ee` also checks that the
rename starts only after the prepared run claims its original branch.
The Claude SDK owns its child process. The local adapter adds no exit
listeners (`35a2c9f09d`).

The desktop app releases a destroyed guest without closing the tab.
It keeps the current address and zoom. A replacement gets a new guest ID.
Events from an old guest cannot detach its replacement. This covers
`7ef0558f75` and `0ab4c232bb` in the scoped Not Codex tab model.
The picker preload ignores scripted close requests in the preview.
Separate sign-in windows keep their own close behavior.

Keyboard navigation follows the visible browser slot (`6cfeaf5d83`).
Test Tab from the toolbar into a page and Shift+Tab back to the toolbar.
Then destroy the guest and crash its replacement. Check that the same
tab reopens the address after each failure.

## Stop during provider setup

Adapt `476d0baaf6` to the V2 outbox. A pending start can still be cancelled
while the adapter prepares files, permissions and model settings.
The provider calls `onPromptOffer` before its first write to the conversation.
For Codex this can be `thread/inject_items`. The transaction checks the
workspace, records the attempt and consumes the handoff together.
A missing acknowledgement after that point still requires reconciliation.

When Stop arrives before the provider assigns a turn ID, match the first
released start on the starting session. Check the committed cancellation
against the original event sequence before interrupting preparation.
Keep waiting messages and the provider session intact. The web composer
exposes Stop while the session starts.

Test two consecutive stops on a completed conversation. Check that the
next prompt uses the same native session without replaying text. Then stop
the first send in a fork while permission setup waits. Confirm that the
attempt count stays at zero and the next message receives the saved context.

## Side chats

The server advertises `sideChats` and accepts `thread.side-chat.create`.
The command queue selects the parent turn before starting the child.
A retry with the same command and target returns the saved receipt.
The child keeps a bounded text snapshot and an optional native fork point.
The existing fork table stores both kinds of source.
Old fork records still decode without a migration.

A side chat shares the folder but cannot capture or restore workspace checkpoints.
Parent deletion includes all live side chats. Archive skips active work.
Restore follows the archive timestamp. A fork of a side chat is independent.

The web and desktop clients open a side chat in a right panel tab.
The parent keeps its own composer and workspace shortcuts.
`/side` and `/btw` send the question in the child.
The shared client can retry side chat creation on two replacement connections.
It preserves the IDs and timestamp so the server can return the original receipt.

Web and mobile mark the first send before dispatch. A connection loss can
interrupt an RPC or produce a socket error. Both paths wait for a new connection
and read the first page of V2 runs. A matching thread and user message confirm
the original question. A retry after a reload uses the same read-only check.
The client never resends a question to test acceptance. Another client may
have changed the permission mode. A missing match leaves the draft intact.
The user can discard the pending record before making a new send.
**Ask in side chat** and **Add to chat** insert quotes without sending them.

Mobile opens the full thread view. The composer routes `/side` and `/btw`
before choosing a parent queue, restart or steering action. It stores a random
child ID and the send stage in SQLite under a digest of the parent, question
and draft attachment IDs. Confirmation after a restart skips file uploads
and permission changes. An accepted question clears only its original draft.

Side chats remain in the thread list so their actions stay available.
Both web sidebars and the command palette open a side chat beside its parent
by default. The main view is available through the `sideThreadOpenTarget`
setting and alternate clicks. Message search keeps the full route and anchor.
Keyboard navigation follows the visible child row when its tab is active.

An explicit tab close checks for draft content and sends in progress.
A server with `discardUnusedSideChats` accepts `thread.side-chat.discard-unused`.
A separate command prevents older servers from ignoring a guard on `thread.delete`.
The server checks the parent and archive state before it checks for runs and
messages in the write transaction. It records a receipt even when it keeps
the conversation. The client removes stale tabs only after a live snapshot.
Hiding the panel does not discard a chat.

Keep `50c1c5dc53` open for linked references through `@`. Track subagents,
linked environments and mobile navigation under `7c6e889ddb`.

## Provider recovery after thread deletion

The server adapts `411777be82` to the Not Codex session and turn tables.
Deletion cancels pending and claimed effects before removing the V2 run.
It stops the saved session and interrupts running turns at the deletion time.
The existing deletion worker still stops the live provider.

Startup repeats this check after all projections finish replaying events.
It uses the final thread record so an earlier deletion cannot cancel work
for a new thread with the same ID. Migration 060 indexes open sessions and turns.
The repair keeps completed turns, provider resume data and other threads intact.

## Return context from a fork

The `thread.merge_back` command targets the parent with `threadId`.
Not Codex identifies the selected reply by `sourceThreadId` and `sourceTurnId`.
The public command uses a source point and a target thread ID.
The existing Not Codex wire protocol carries the selection in an activity event.
Older servers omit the `threadMergeBack` capability.

Migration 061 stores one pending selection per parent. The receipt transaction
checks the original fork relationship, creation order, visible reply and queue.
A new selection from the same fork replaces the previous selection. Another
fork must wait. Deleting or rewinding either thread removes the pending selection.

The provider receives bounded, quoted conversation text from completed fork turns.
The selection excludes inherited history, tool payloads, attachments and later turns.
The server consumes the selection when it claims the parent send. Provider setup
can fail before that point. The transfer remains available for a later attempt.

This adapts the ownership and queue checks in `349a289d78`, `ad621cc20e`
and `0804c60a9c`.
The upstream tool summaries and full context transfer event stream also remain open.

## Start a fresh session in the same thread

Adapt `99e361e415` to the Not Codex web, desktop and mobile composers.
Servers advertise `freshContext`. Mobile saves the flag with offline messages.
Fresh messages wait for active work and cannot become steering requests.
A pending merge-back must reach the parent before it can start a fresh session.

Migration 062 records the preceding turn when the server claims delivery.
The server drops old resume cursors and inherited context at this point.
The first provider turn resets the context meter. The timeline stays visible.
An explicit fork at an older reply uses the context available at that reply.
Rewinding past the fresh send stops the provider and restores earlier context.
A browser test with a simulated Claude process verified that restarting the
server resumes the new session and keeps earlier messages visible.

This covers interactive history transfer in `854f02bc2d`. The upstream MCP
app context path remains open. Review background tasks and scheduled
runs separately from interactive sends.

## Claude task lists

Adapt `a8bdfdb541`, `29aec6b887`, `bda042aada`, `f276ed3af3` and
`1ba3c781d0` to the existing provider adapter and activity stream.
The Claude process uses the thread ID unless the instance sets
`CLAUDE_CODE_TASK_LIST_ID`. Each instance keeps its own configuration directory.
When a thread has only a session directory, copy its numbered task files and
high watermark before launching Claude. Leave the original directory intact.

The first task result loads the saved list unless it supplies a full snapshot.
Subagent calls can send text instead of structured results. Match those results
by tool ID and ignore unsuccessful or cancelled changes.

Migration 063 indexes the last plan per thread. A paged thread read includes
an unfinished Claude plan even when its turn falls outside the activity window.
The composer checks the owning instance before showing tasks between turns.
A new session can see saved tasks without receiving the earlier chat transcript.

## Claude background commands

Adapt `d4b77d2448`, `cb129ba2cc` and `3605d52842` to the existing task events.
Track shell commands and MCP tasks in the Claude process that owns them.
A failed turn can leave that process running. A replacement session ID
changes the resume cursor but keeps the task list for that process.

An incomplete list cannot remove work. An empty list releases unmarked
work while the adapter waits for final results. Ignore duplicate notifications
and stale lists for finished commands. A resumed agent can finish again.

Sidebar updates carry task IDs, types, start times and activity IDs.
The open thread loads each active task's activity even after the activity
leaves the latest page. Command text stays out of sidebar updates.

Continue reviewing `16a6c1c41f`, `447c0129cc` and `53d5d58190`.
The details view still needs live output and links to child work.
Automatic wake turns require additional engine work.

## Claude background waits

Adapt `b9381c257d`, `613d1ac4f9` and `0633beaea7` to the existing Not Codex
MCP server. Claude receives `mcp__notcodex__background_wait` when the server
issues a credential. Check the environment, thread, provider instance and
session before routing the call. A new process gets a new binding.

Accept one to twenty task IDs. Match only live top-level jobs owned by the
caller. A wait with no matches fails. An explicit release can succeed after
the task ends. Serialize requests with native task events. Keep the original
activity and start time when only the wait changes.

An awaited command keeps the thread working between turns. A request for
user action takes priority over other waits. An empty task list clears the
input prompt while the thread waits for the final result. Completion, Stop
or session exit clears the wait. Mobile and web use the same rules for
input, snooze and settlement.

Continue reviewing `91ea0e18eb`, `a3ec5c2e55`, `29426f3f6a`, `c4419dadd9`
and `53d5d58190`. Restart notes, OpenCode waits and relay reporting remain open.

## Claude background replies

Claude can send a reply without a new user prompt when a background task
finishes. After a task notification, start a run when the main Claude session
sends `init`. Keep the thread working until the result arrives. A subagent
cannot start the parent run. If Claude omits `init`, use its first root
assistant message. See `5bf19d12b0`.

Attach the completed task IDs, native session ID and live model when available.
Record the provider turn as delivered. Do not send another prompt.

Check ownership in the same transaction that records the session change.
Ignore late output when a user turn wins the race. Stop targets the active
provider turn. Keep held messages in the queue when another reply arrives.
If the process disappears, mark the lost attempt as interrupted on restart.

In an isolated Chromium test, a simulated Claude process completed two tasks
and sent one reply. The database contained one user prompt and two completed
runs. The reply appeared once after reload.

Continue reviewing `531cee6f16`, `692dd9ce6f` and `4b1426f5ec`.
Test buffered output during a turn and process exit before the first reply.

## Model changes before automatic replies

Port `37a319e8af` to the Not Codex session and command paths. The web,
desktop and mobile pickers send an explicit choice to the server when
the active Claude instance matches. Draft threads, stopped sessions and
provider changes keep their existing behavior.

Keep the current model until the reply finishes. Serialize the next
selection with prompts and steering. A queued message retains the model
it had when it entered the queue. If the CLI rejects an update or takes
more than ten seconds, keep the automatic reply. Retry the settings on
the next explicit send.

An isolated Chromium test used a simulated Claude process. One prompt
produced three replies. The first used Sonnet, the next used Opus and
the last used Sonnet. Each change reached the process once. Reloading
showed each reply once.

## Missing Claude conversations

Port `629d5083b7` to the Not Codex adapter and V2 session events.
Check the exact session ID before Claude replies. Accept a matching
result error or a matching diagnostic when the stream fails.
Retire the saved session only if the same provider instance still owns it.
Use the existing history transfer on the next user message.

An isolated Chromium test used a simulated Claude process. The first
restart triggered a missing conversation error. The second restart kept
the pending history transfer. The next prompt included the completed
exchange once and excluded the failed request. All messages stayed visible.

For `ddc4f57602`, check the Claude query again after preparing the
prompt. If the query exits before delivery, keep the saved session and the
pending transfer. The provider switch test returns to Claude after a restart.
It transfers the missing reply once and excludes the refused prompt.

## Resume after workspace repair

Port `91aefe9295` to the Not Codex V2 run and outbox tables. Use the
workspace check before a provider receives the request. Mark the failed
start and hold waiting messages in the same transaction. Keep the marker
through a folder repair, a move or a restart.

The clients send `run.resume` with the saved run ID. The server checks
that delivery never started and that the request still belongs to this
thread. A new run links to the failed run through `manualContinuationOfRunId`.
It uses the original user message and stored attachments. Keep the current
draft separate. A later send or a provider switch invalidates the marker.

## Resume an interrupted Codex run

For `9e19b7f7e1`, Codex CLI 0.179.0 accepted `turn/start` with an empty
input array after `turn/interrupt`. The local test endpoint saw the original
prompt once in the second request. The second turn had a new ID and completed.

Offer **Resume Codex** only after the provider confirms the interruption.
Keep the interruption when a later workspace checkpoint succeeds.
The server checks the original message, provider instance, workspace and
native thread. It links the new run to the interrupted run. It sends no
text or attachments. A second click cannot start the same continuation twice.

The browser tests used a local model endpoint with the real Codex CLI.
Both the live session and a server restart kept one user message and the
same native thread.

## Resume an interrupted Claude run

Adapt `9e19b7f7e1`, `78d74598d4` and `7b47a2173d` to the Not Codex
Claude adapter. Stop closes the Claude process. Resume checks the saved
conversation in the selected provider home before it opens a new process.
The SDK can resume at the message before trailing user cancellation records.
The original transcript stays intact.

With Claude Code 2.1.353, setting `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`
and sending a continuation prompt started two turns for one click.
Remove inherited resume flags and send one explicit continuation prompt
after the server claims delivery. Keep this prompt out of the user timeline.

An isolated browser used the installed CLI with a local model endpoint.
The immediate and restart cases each made one continuation request and
kept the same session ID. A missing transcript produced a visible error
and no request. The draft survived in all three cases.

## Resume an interrupted OpenCode run

Continue `9e19b7f7e1` on the OpenCode 1.x adapter. OpenCode can report a
submission error and a confirmed stop through the same abort event. Mark
the confirmed interruption explicitly and check the active turn ID.
Keep the original user message and hold the queue until the user acts.

Send an empty parts array to the same idle session. Check the session ID
and working directory before changing permissions. A missing session or
a different directory stops the operation before it can create a session
or fork the old one. Regular sends keep their existing recovery behavior.

The browser tests used OpenCode 1.15.13 with a local model endpoint.
Immediate resume and resume after a restart each kept the original session,
one user message and the draft. Removing the isolated OpenCode profile
before restart produced an error without another model request.

OpenCode 2.x still uses a separate protocol. Cursor uses ACP here.
Upstream `0b308312d5` relies on the Cursor SDK and native checkpoints.
Reopening an ACP session alone cannot prove that Cursor continued the turn.

### Stop nested OpenCode sessions

Upstream `62d39bf00d` stops child sessions when the user interrupts a turn.
Not Codex follows the reported parent relationships and skips duplicate sessions.
It limits concurrent requests to eight and continues past missing children.
A parent error stays visible while child requests finish.
A failed child stop permits another attempt.
Shutdown also attempts cleanup with a shorter timeout.

### Worktree handoffs from an active agent

The Not Codex MCP tools operate on the calling thread only.
The server checks the provider credential, project root, run and turn again after Git finishes.
It commits session retirement, the folder change, and any continuation together.
The follow-up receives bounded text history through the calling turn.
No other interrupted prompt enters its history.

- `b7c5f86c07` continues an active caller without requiring a second prompt.
- `98572a51e2` prevents a continuation when Stop reaches the caller.
- `2ca367bff8` removes agent prompts from worktree moves.
  A running caller completes in the original folder. The new session keeps its model.
  The server sends a fixed instruction. Web and mobile show a system notice.
  Normal completion and Stop both prevent a new turn.
  A native Stop acknowledgement during Git no longer invalidates the move.
  Not Codex retains a separate native session in the new checkout and transfers bounded conversation history.
- `b2b382bec7` limits repository hooks during supervised moves.
  Not Codex also skips filters, setup and submodules for these moves.
- `6f05e8a8f3` falls back to project refs after checkout removal.

The first implementation covers one Git repository.
It keeps the existing manual move restrictions and project repair path.
Multi-repository task folders and general terminal permission checks remain open.

### Shared worktree branches

- `02cb2fc465` updates threads when Git reports a new branch.
  The server checks the branch again before dispatch.
  It rejects updates for an old path or branch.
  A checkout clears the previous branch's cached remote status.
  A slow status read cannot restore an older checkout.
- `eec74f6354` reads the thread IDs, paths and branches directly from SQLite.
  The server resolves each distinct path once per observation.
  It includes archived threads and excludes deleted threads.
- `236eb22d08` refreshes local status when an agent asks about its worktree.
  Other threads that share the checkout receive the same update.

Not Codex keeps explicit pull request links.
It ignores detached HEAD, temporary branch names and missing checkouts.
It preserves the original branch during pending worktree setup and while a failed setup can retry.

### Claude exits during a background reply or a user request

For `9f08738fcb`, Not Codex processes the Claude stream in order.
It records the background result before handling the exit.
Tests cover both ways Claude starts a background reply.
Each case keeps one completed task and one completed reply.

The adapter checks the session again after the database claim.
A closed query cannot accept a new prompt.
If Claude rejects a saved conversation during startup, the thread and activity keep the same error.
Only the current request can use that error.
The next user send starts a fresh session with completed history.

### Pull request ownership on a shared branch

The V2 engine records the link time on the server.
It checks the agent credential, active attempt, project and Stop state before it changes a link.
A repeated link keeps its original time.
A manual link stays under user control.

- `149520fe1a` checks the host, repository and PR number before sharing a branch result.
  A matching merge supplies a missing time and takes precedence over a stale close.
  The server includes archived links in its ownership lookup.
- `ca2afd8aea` keeps a late link from settling the thread.
  A new user message also prevents an older merge from settling the thread.
- `afb84898be` remains open for automatic discovery.

Web and desktop still use the local idle and inactivity settings.
Server scheduling, settlement scripts and mobile list parity remain open.
An isolated browser test used four threads on one checkout and a simulated GitHub CLI.
The two owners settled. The late link and the unlinked thread stayed active.

### Git maintenance after a commit or push

For `ca6bfa9b2c`, Not Codex creates a private directory for the Git hook trace.
A detached Git process can write to the directory after the command exits.
The server retries cleanup once. A second cleanup failure can leave a temporary trace.
The caller still receives the actual command result.

### iOS composer predictions

For `c32c30dfd5`, the Not Codex Expo editor excludes pending inline predictions from outgoing text and selection offsets.
Normal keyboard composition stays in the draft. Accepting the suggestion includes it in the next change.
The macOS job runs the editor under Catalyst with a test Expo bridge.
The separate Nitro editor is outside the Not Codex app.

### Multiple pull requests per thread

For `01bd0a2702` and part of `afb84898be`, agents can link or remove several URLs in one command.
Not Codex limits the command to the active turn and its repository.
A failed permission check cancels the entire change.
The 25-link limit bounds the number of status requests for each visible thread.

Migration 65 preserves the primary link for older clients.
It adds an index for extra links, including those on archived threads.
Both web sidebar layouts support individual removal.
An unfinished link blocks settlement from a PR.
A finished agent link needs branch or stack evidence before it can settle the thread.
The branch discovery update below adds automatic links for the project repository.

### PR stacks and V2 ownership

- `1ea4d11ca0` excludes a child that finished before the parent link existed.
- `869357d157` uses the only open PR when a branch has multiple candidates.
- `58579bf2bd` limits settlement to stacks containing a manual link or the matching branch PR.
  Not Codex still applies idle time and user preferences on the client.
- `78aa0d5ca5` adds removal by state. It skips user links and unknown results.
  The existing URL form remains available.

The web sidebar and current-session MCP tool use the same order.
GitHub.com can supply native positions with the existing detail lookup.
If GitHub rejects the extended query, the service retries the original permission read.
Branch matching stays within a host and repository. Conflicting positions and cycles stay separate.
The agent can list the active thread's PRs in its own project.
The 25-link limit fits one page. Arbitrary thread queries and repository discovery remain separate work.

### Free-text questions and live tool icons

For `4e0c6b6833` and `dbfbe3993f`, web and mobile preserve questions with no choices.
The Codex adapter accepts missing, null and empty option lists for ordinary text questions.
Cursor and xAI keep empty lists. The clients share one parser and a prompt for typed answers.
A malformed list of choices does not become a free-text prompt.

For `d71bac49c8`, Not Codex already resolves the live icon from the active entry.
A render test covers a command after a completed MCP call.

The published-theme change in `95079654a3` depends on the environment theme service in `c1c2d5401d`.
It does not change local theme files. Not Codex keeps its existing defaults for those files.

### Branch pull requests in the V2 engine

For `6a555d1133`, the server checks the branch again when the provider finishes a turn.
A cached empty result cannot hide a PR that the agent just opened.
The server confirms the repository and the PR before saving the result.
The engine rejects a delayed update if the checkout, project, branch or previous result changed.

- `6061e69512` reads Git refs without calculating working tree changes.
- `074a0d35be` groups threads by project, checkout and branch for startup checks.
- `ad21b76b17` limits startup checks to 64 recent settled threads and skips settled threads on periodic checks.
- `f9d13c1887` reads only branch metadata from SQLite.
- `2a468acfed` limits each periodic scan to four idle branches without a PR.

Migration 66 stores the discovered PR and the links that the user removed.
For `dad1199131`, removal also hides the same PR in live branch status.
A later explicit link restores it. An automatic match does not claim ownership for settlement.
For `b720a66cc7`, discovery preserves removals across refreshes.
Discovery in additional tracked repositories remains open. The snapshot update below covers PR status.

### Claude side chats after background notifications

For `03fcd6265a`, a notification can finish without a reply when the user restarts a prompt.
Claude can reuse the previous assistant message ID only for an empty notification.
The engine verifies the previous run, provider, session and message ID.
A saved assistant reply prevents that fallback even if it arrived after the completion event.
A provider change or missing evidence keeps the existing history transfer.

The checkout exclusions in `771ae9498d` would remove files that the Not Codex server tests import.
Keep the web source and desktop runtime in the server CI job.

### PR status recovery and inactivity

The V2 reactor stores a status summary inside the existing link records.
The server checks the project and PR identity before it accepts a host URL.
The update compares the previous link and sync times to prevent a delayed response from replacing a new link.
It does not move the thread in the activity list.

- `382bf4d906` isolates credentials by project. `dff224df1d` saves the host URL.
- `8dec2ffef9` slows quiet reads. `a10f9e41d3` delays retries after failures.
- `453e596da7` and `28df6c2120` stop checks for explicitly settled threads and their inherited side chat links.
- `3e35e7e17c` leaves capacity for interactive requests.
- `bf8ffe81a6` and `921b8da361` keep inactivity and PR settlement separate.

The clients can restore stack order and status without a live provider response.
A saved branch match can prove ownership for a linked agent PR.
A thread without an explicit link still needs live ownership information before a branch PR can settle it.
The desktop and web clients retain the existing three-day inactivity default.
Server-wide automatic settlement, review watches and automatic stack expansion remain open.

### Release notes before restart

For `1ec560eed9`, both Not Codex sidebars and Settings show release notes before a restart.
The renderer keeps the notes with their confirmation until the dialog closes.
The app displays the existing warning if the release has no notes.
The existing nightly tooltip uses the same list. The desktop bridge still receives plain data.

### Provider controls and task completion

For `05541bb566`, the provider now reads the current thread shell when it handles
Stop, approval and user input. It checks the target run and session again before an interrupt.
The same read covers session setup and runtime mode changes. Commands that need message text
or the pending provider switch still read the details.

For `f4d17ea750`, snooze already uses projected request counts and run existence checks.
Migration 67 indexes task launches and progress by thread and task.
A completion after a restart can find the latest usable title outside the recent activity window.
The lookup skips malformed records. The live cache keeps thread and task identifiers separate.

### Stop a Claude task

For `8c777fbfad` and `265fb7000f`, Claude advertises Stop on native agent and workflow launches
when the live SDK supports it. The desktop and web Agents panel and the mobile composer
send the thread, task and launch IDs. The server requires permission to operate the environment.
It routes the request to the current process without reading the conversation or starting a session.
A replacement process or a resumed launch cannot receive the previous launch's Stop.

The SDK can acknowledge delivery before the task ends. Wait up to two seconds for a terminal update.
The provider event determines the result. A timeout leaves the task visible and permits a retry.
A completion notification can wake the parent after its reply. The wake has a separate run.
Reloading the client does not repeat the request.

The native path in `e9a4ca6e82` uses the live task map. The app-owned delegated task path remains open.
An orphaned follow-up and a child that can still deliver its result need different handling.

### Android composer

The Android thread composer supports hardware keyboards from `c73b38b379`.
The device stores the Enter setting. The alternate shortcut uses the existing queue action.
The editor keeps image paste, inline tokens and the Not Codex module name.

For `13226b1c21` and `9be1d2dcd2`, keep focus and keyboard visibility with the active editor.
For `9c5b6f3d77` and `45f65827df`, preserve the cursor during scrolling and prevent accidental word selection.
Review `8430537c8e` with the provider and scheduled task forms.

### Server settlement for V2

The server now evaluates inactivity and PR status for all connected clients.
The primary web or desktop client initializes the server policy once from the current sidebar settings.
An older server or an environment without a policy retains local decisions.
The three-day default and the one-hour wait remain in effect. Users can disable the wait.

- `f32f9a2f41` moves decisions to the server. A scan reads candidate IDs in pages of 64.
  The worker checks the latest shell, run state, ownership and preferences before storing a decision.
  It requests an idle session stop only while the thread remains settled.
- `d5fdfdcf05` counts from creation for an empty thread. A timer wake restarts the inactivity period.
- `3eb836664e` separates inactivity from the PR rule. Linked owners reserve a shared branch result.
- `d535be8762` compares a completed PR with the snooze time when the user reopened the thread.
- `30f7600ec8` already follows from the user event on pin. The database test verifies both timestamps.
- `2c3d3b4501` protects queued starts. Not Codex also preserves held messages after a provider error.

Project settlement scripts and PR review watches remain open.

### Draft thread subscriptions

For `e77f42c111`, the web and desktop clients wait for a draft to enter the server thread list.
The chat, terminal and Git controls use the same rule. Direct links to saved threads continue to work
while the list loads. The first send keeps the existing Not Codex draft ID and provider selection.

### Mobile thread lists

Home and the navigation sidebar share settlement, snooze and pin order.
Both keep the Not Codex project grouping options and pending tasks.
The server advertises each supported command. The client checks again before dispatch.

- `916cff733c` and `33a8b07dd3` add collapsible groups with direction indicators.
- `a56ecdafa7` and `37474b44a7` refresh shared snooze choices as local time changes.
- `3e76d0a36f` announces a single remaining thread correctly.
- `03be432a5d` supplies the timing behavior. The upstream arrangement sheet remains separate.
- `bce7294f7b` still requires review of additional groups and row layout settings.

### Provider sessions between turns

- `10c1fd1689` keeps a viewed Claude process alive through short pauses.
  The Not Codex adapter already keeps the SDK query open. A test advances the clock
  seven minutes between two turns and checks the query identity.
- `9f25a242a2` separates OpenCode parent failure from background work.
  The local adapter test answers a child approval and a nested question across a failed turn.
  Explicit Stop still cancels descendants. The upstream OpenCode 2 call model remains open.

### External Codex updates

For `1fcf4c3115`, identify the running program at startup without blocking the first message.
Check the file after a turn and before reuse. Linux uses the executable link for the process
or a launcher child. macOS uses the process IDs and executable paths from the local system.
A missing initial path or an inconclusive check leaves the session alone.

The next ordinary send can restart an idle process. Confirm the original native conversation,
the last session update and the absence of pending approvals, user input or live child turns.
Recheck before disconnecting the process or replacing its MCP credential.
A failed refresh cannot silently start a fresh conversation.

### Delegated tasks in the local project

The MCP server exposes `delegate_task`, `task_status` and `task_cancel` to a current
provider session. A child starts with one instruction. It can use the parent checkout
or a separate worktree from the committed revision. It cannot grant itself more access.
The engine checks the parent run and session again before accepting a launch or cancellation.

Migration 68 indexes delegation metadata on accepted requests. Receipts and run attempts
keep retries, status and cancellation tied to the first run across restarts. A later user
message in the same thread belongs to a separate run. A parent with an active task cannot
move, settle or archive. Tests cover competing retries, approval waits, restart and a later send.

Continue with remote targets and per-project provider settings.
Keep the continuous audit checkpoint unchanged.

### Stop delegated work

Use committed Stop events to cancel only earlier tasks from the same parent thread.
A queued message removal leaves active work alone. Match the original delegated run
before sending an interrupt. Never follow a later user message in the child.

Check again when the provider session and turn ID become available in either order.
Reconcile saved stops before replaying pending launches after restart. Tests use a
blocked adapter and a file-backed database. Remote tasks and pull request watches
still require separate integration.

### Deliver local task results

Migration 69 records a pending notification when V2 accepts a new delegation.
Do not wake old conversations on upgrade. A successful wait or an explicit result
read consumes the notification. An interrupted wait releases it. A deadline covers
a process exit before that cleanup runs.

Group unread results by parent run. Preserve the parent session, pending user
work and open approvals. Deliver the update to an active Codex or Claude turn
when possible. A ready parent gets a separate turn. Claim the results inside
the message transaction. Stop, rollback and competing reads can cancel the
claim. Tests cover restart before delivery, competing workers, timeouts and
an unread update that the engine must queue.

See [delegation across linked servers](#delegation-across-linked-servers) for remote results.
A provider failure with uncertain delivery needs separate recovery to avoid duplicate sends.

### Route questions from local tasks

Migration 70 links each open question to the original task and its active provider turn.
Use the event ID to identify a request even when the provider reuses a request ID.
Each answer must match the current parent session and child task.
The engine reserves the request before it forwards an answer.
An ordinary provider failure releases the reservation for another attempt.

A wait returns open question IDs. A separate notification contains only the task,
thread and request IDs with instructions to read the question.
The parent uses `notcodex_pending_request` to read or answer it.
A question leaves the final result notification intact.
Tests cover simultaneous answers, Stop, closed requests, restart and permission checks.

Open records survive a database restart. See [Saved questions after a restart](#saved-questions-after-a-restart).
Check for open requests before an idle or active provider accepts delivery.

### Discover local delegation targets

The scoped `orchestrator_capabilities` tool reports local instances, available models,
options and the maximum runtime mode for a child. It checks the live adapter and
returns short eligibility messages. Keep authentication details and raw probe output
out of model context. Load desktop preferences through the same decoder as the app.
Browser profiles remain local.

The launcher validates instance and driver together. It refreshes a stale model
list before rejecting a name. A provider without a catalog can still accept an
explicit ID. Reuse options on the same model. Apply explicit changes by option ID.
Empty options clear inherited choices. A retry uses the stored task even if the
provider disappeared. Preserve the original fingerprint for old requests.

Project-specific provider enablement and minimum CLI version
diagnostics still need work. Batch and scheduling flags remain off.

### Show local tasks in the Agents panel

The server looks up launches with `idx_delegated_tasks_parent`.
Match each launch to its original run and final attempt. A later user message
in the child must never replace a report or receive a stale Stop.
Check the parent, task and launch before dispatch. The engine checks the run again.

Subscribe before the first read. Combine bursts of events and skip token updates.
Retain active tasks, pending notices and the latest 40 finished runs.
Limit report previews to 512 characters. Read access does not grant Stop access.

The web panel and mobile controls keep native agent actions separate.
Only subscribe when the server advertises `delegatedTasks`.
Check inspector navigation, remote tasks and follow-up grouping separately.

### Continue work in a local delegated thread

Use `notcodex_thread_send` to send new instructions after a child finishes.
Find the newest run by child ID and ordinal before checking its origin.
The command worker checks that run again after it checks the current parent.
Reject changes to ownership, provider instance or project. Respect the runtime
limits of the parent session and thread. Check pending questions, background
waits and queued turns before starting work.

Each follow-up uses the existing checkout and thread with a separate launch,
receipt and result. Deliver or read the previous result before starting another idle request. The newest launch
represents the child in both clients. Older task IDs still return their reports.

The tests cover duplicate and competing requests, later user messages,
permission changes, parent Stop, pending background work and restart.
See [linked follow-ups](#linked-follow-ups) for remote delivery.
Keep human follow-ups independent of agent notifications.

### Queue follow-ups in a busy local child

Migration 71 keeps one pending notice per run. It preserves the questions,
answer reservations and deadlines from migration 70. The active run owns
requests for input. A waiting send does not inherit those requests.

Use the existing V2 queue for explicit `mode: "queue"` sends.
The task list shows the active run first. A paused queue needs user input.
Cancelling a waiting run leaves the active turn alone. Cancelling the active
task from the parent removes its waiting sends in the same transaction.
Keep the interrupt last so a retry can verify the original command.

A user edit transfers the run to the user. Remove its notice and exclude it
from lookup, cancellation and recovery by the parent. The release transaction
checks committed parent stops before sending. Tests cover a restart after
Stop, a late cancellation after an edit and a held queue.

### Send live instructions to a delegated child

Change `3d77c2a00a` lets `steer` start a turn in an idle child.
Local and linked sends queue during provider startup. Commands that require a separate turn also wait.
If the original turn ends before dispatch, verify that the same attempt completed normally.
Check ownership and unread results before starting a new turn.
A retry must match the original caller and message, even if the delivery method changed.

An automatic send can steer the running child past an explicit queue.
Check the latest run for ownership first. Check the running attempt again
inside the command queue. A parent cannot retarget a user turn, bypass a
pending question or resume a stopped attempt. A fresh context requires
a separate turn. A restart waits for the old attempt to finish.

A live instruction keeps the active task ID. Replaying its request ID
returns the same message and task after completion. Codex confirms a
read with a matching root user message. Claude confirms it with a command
start or a matching prompt echo. Record these confirmations at turn end.
An acknowledgement of the RPC alone does not prove a read.

When a provider reports an instruction unread, move its receipt to the
recovered queued task. Preserve the parent and notification. A committed
parent Stop prevents recovery from starting another turn.

## Linked environments and provider discovery

The Not Codex CLI and Connections use the same saved links.
A one-time code approves a separate client on the other server.
Check the environment ID before sending the credential.
Store the outgoing credential in the server secret store.
Keep only its digest on the receiving server.

Only administrators can change links. Agents with delegation access
can list links and inspect project names and provider choices.
Check the client grant on each request, including requests in an
existing MCP session. Do not accept the credential as a browser login.

### Delegation across linked servers

The receiving administrator must grant a project and maximum runtime mode.
Keep old links limited to discovery until the administrator approves them.
Recheck the client, project identity, folder and mode inside the event transaction.
Record the client and the original run in that same transaction.

The sending server saves the request before contacting the other server.
If the reply is lost, retry with the same task ID and link credential.
A replacement link cannot take over the old task.
Poll only open tasks. A result read and a parent notification compete for
the same delivery record. Stop suppresses further notices and requests
cancellation. The receiving worker also checks for expired and revoked clients.

The remote task starts with the task text and no parent history.
Review approvals on the receiving server. See [linked questions](#linked-questions) for task questions.
The Agents panel can open the child on connected devices. Mobile link management remains open.
Keep the audit baseline unchanged.

### Linked follow-ups

Migration 074 preserves existing task IDs and adds one receipt per send.
Check the parent, original link, project, permissions and latest child run.
A new user turn prevents the link from resuming the conversation.
A manual change to an active instruction keeps the answer on the receiving server.

A queued instruction has its own run. Cancel only that run.
A live instruction shares the active answer and notification.
If the provider returns the instruction unread, transfer its receipt to the new run.
Check the grant again before recovery. Keep a revoked instruction out of the queue.

The receiver reports the answer from the selected provider turn.
The relay checks each background job against its original provider turn.

### Linked questions

Migration 075 records new questions against the original incoming run.
On the parent server, give each question a local ID. Keep the remote ID out of prompts.
Join each question to its task, parent thread, provider and original link.
Recheck the active receiver session and provider turn before sending the answer.
A local answer on the receiving server and an answer from the parent compete for the same request.

Store the remote status and its open question IDs together.
An explicit read consumes the question notice. The task can still send its final result.
A blocking wait holds a question until the parent finishes its turn.
Recheck the pending question before the provider starts or accepts a live instruction.
A completed or cancelled task clears its question notices.
The next successful poll reconciles open requests after a disconnection.

A file-backed test checks restart after notification.
The two-server test uses isolated databases, a Codex client and a simulated model.
Keep approval decisions and questions that predate migration 075 on the receiving server.

### Linked tasks in Agents

Migration 076 adds display fields to outgoing tasks. Older tasks keep their existing IDs.
The parent records when it first sees a running or completed task.
The displayed model comes from the selected run. The provider can use a different model.

Use one row per receiving environment and child thread.
Show an active run first, then the oldest queued run, then the latest result.
A live instruction shares the active row. A stale stop request for that instruction cannot interrupt the active run.
Keep task status available on the parent while the receiving server reconnects.

Open the child with the device's own connection to the receiving server.
Send stop requests through the original parent and link.
Review sidebar grouping and timeline tooltips separately.

### Linked task replies

Open the full thread when the device has a direct connection to the receiving server.
Otherwise, use `linkedTaskOutput` on the parent server to preview the reply in Agents.
The web and mobile clients use `orchestration.subscribeLinkedTaskOutput`.
Older parent servers still require a direct connection.

Check the parent receipt and link before opening the stream.
The receiver checks the original task, client, project grant and workspace for each update.
Repeat these checks every five seconds during idle periods.
Limit the preview to the first 16,000 characters of the latest assistant reply from the current run attempt.
This preview excludes user messages, tools, attachments and other turns.

Send new text and status changes. Replace the reply when the previous text changes.
Clear the preview when the link fails or access ends.
Retry transport failures up to three times. Check access again before restoring the reply.

### Linked thread history

Migration 087 keeps history sharing off for all current and new task grants.
On the receiving server, select `Share history` in Linked environments and confirm the action.
The CLI command is `notcodex environment history <client-id> <project-id> --sharing on`.
Use `Hide history` or `--sharing off` to end history access and keep task access.

This permission covers threads the client started in the granted project.
It includes past and future messages, attachment names, plans and activity summaries.
This includes conversations a user starts later in the same thread.
Keep attachment contents, tool payloads, system messages and provider state on the receiver.

Open `Thread history` from the task preview on web or mobile.
Each page covers up to five user turns, 128 items and 65,536 UTF-16 code units.
Use `Older` and `Newer` for earlier turns and long messages.
Only the current page stays in memory. The navigation list contains cursors.
The owner sends text changes and replaces the page after edits.
During a reconnect, hide the page until access and the page hash match.
Discard the page when access ends. Use `Task reply` to return to the original run.

### Parent and child navigation

Both web sidebar layouts and the mobile thread list use one relationship stream per connected parent server.
The server advertises `taskRelationships` to compatible clients.
Match the parent and child by environment and thread. A receipt never grants access to a thread.
Local runs must still belong to the original project. Linked receipts must match the original server link.
Migration 077 excludes messages that joined a running turn from the navigation index.

A parent can show a task in progress when the device has no connection to the child server.
The parent keeps its own approval, input and error state.
A connected device can also see activity after someone reopens a completed child.
Keep the new turn separate from the old result and its stop controls.

Show a parent link only when the device can resolve one unambiguous parent.
Recheck the parent title when it changes. Avoid refreshing the child on unrelated parent edits.
Review automatic settlement before grouping children under parents by default.

## Relay notifications for delegated runs

The opt-in relay reads the thread and current V2 run in one transaction.
Migration 078 indexes run selection, stop events and provider turns.
A child can request approval or input. Its parent reports the final result.
Detached work and independent turns on the same thread can report their own results.
The relay sends no task or peer identifiers in the notification.

For background updates, match each job to its original provider and thread.
Suppress the final alert only when every job belongs to a delegated run.
The lookup from `0f261d266b` uses the current run index and the task ID index
from migration 067. Only a launch at or before the wake can own the work.
A later use of the same ID cannot change the result. The upstream rules for
creating and joining follow-up tasks still need review.
Keep an active monitor visible while it produces more output.
Stop and settlement clear finished work. A queued cancellation leaves the active run alone.

The transport test uses an isolated relay client and a test clock.
Review pull request watches and browser notifications separately.

## V2 activity delivery and recovery

The Not Codex server serializes updates per environment.
It reads the latest projection before each attempt.
A five-second hold lets a continuation replace a completion.
The server keeps pending thread IDs in the secret store until the relay confirms delivery.
A restart rechecks those threads, including deleted threads.
An unlink clears recovery records and the link identifier.
A credential refresh keeps the same identifier.

The recovery query uses the current link start time.
It reads thread IDs for outstanding requests, live work and recent results.
This includes completed side chats without a checkpoint.
Read the latest state of each candidate before sending anything.
Process waiting children before their parents to route the alert once.
A link change resets the time boundary. A refresh keeps the existing heartbeat deadline.
These changes cover `044775d697`, `b3011e9508` and `8f79a6df4e`.

A stalled request times out after ten seconds.
Network retries wait one, two, four, eight and sixteen seconds, then one minute.
An authorization rejection stops delivery for that credential.
The relay limits each authenticated environment to 120 updates per minute.
A 429 response pauses all threads in that environment for the specified interval.

The server refreshes working rows every four minutes.
A project rename preserves the time of a waiting request.
A replacement question has its own activity ID.
The iPhone card uses the row expiry time when no agent is working.
A snoozed result stays silent if it finished during the snooze interval.

Tests use local HTTP requests, simulated time and isolated server storage.
Verify delivery to a physical device separately after deployment.

## Child requests on the parent card

Show the parent's own requests first.
Then show the newest request from a local child.
Keep the parent title and open the requesting thread when the user selects the request.
The link uses the existing access checks.
Keep questions that the parent already manages on the parent.

Verify the project and active assignment at each step.
Stop at a missing, archived or ambiguous parent.
Never follow a link to another server for this decision.
Restore the original request time when a sibling finishes.
Avoid a second alert for an old parent result.

A side chat can publish its own result.
Clear that result when work resumes.
Only a new publish can announce a result that the relay has not seen before.
Match the server, thread, phase and timestamp before sending the alert.
Refresh the card when the visible threads or their phases change.

## Stop on long threads

Migration 079 indexes preparing, queued and running V2 runs.
Use this index first for a parent stop, a provider turn attachment or restart recovery.
Then check the launch event, parent, detachment and any earlier stop.
A running task still needs an active provider turn.
A starting attempt becomes eligible when the provider attaches its turn.
A completed task never needs a stop.
The query plan test checks all three entry points.

## Event history after a backup restore

Migration 080 records the last event sequence before the engine accepts commands.
Keep the most recent 1,000 log IDs.
Each previous ID covers sequences through the start of the next server run.
A backup can lose both an ID and events that followed a retained ID.
A larger sequence in the restored database does not establish that its history matches the cache.

HTTP and socket snapshots carry the current `eventLogId`.
The shared web and mobile runtime keeps that ID with the snapshot and its sequence.
Clients can request a `synchronized` marker after a snapshot or replay.
The marker confirms the cursor even when no events changed.
Retry if a requested marker has not arrived after 30 seconds without replay progress.
Retry if the subscription ends before synchronization.
A quiet live subscription has no replay deadline.
A stale cursor requires a new snapshot. Discard older pages from a different log.
Remove a cached thread if the restored database no longer contains it.

Servers advertise `eventLogCursors` to clients that can validate a cached thread.
Refresh older, untagged thread caches once.
Keep sequence-only clients on their existing protocol without extra stream items.
Upgrade those clients to get protection against reused sequence numbers.

### Restore check

Use an isolated server and a temporary browser profile.
Save a database backup after the first message.
Restart the server and add a second message.
Leave the conversation open while restoring the backup on the stopped server.
Add two different messages to the restored history and restart the server.
Check that the first message and both replacements appear without reloading the page.
Check that the discarded message disappears.
Restart normally and verify that the same three messages remain.

## Compact live text updates

The server advertises `threadTextDeltas`.
The shared web and mobile runtime opts in with `acceptTextDeltas`.
Older clients receive the original events.
The server keeps the original event log and checks the replay budget before compression.

Keep one encoder per subscription across replay and live events.
On resume, supply the ID, turn and UTF-16 length of each streaming assistant message.
Limit this list to 32 messages. Use full events above the limit.
A socket snapshot replaces these positions. A rollback clears the positions.
The first event for a new message carries the complete row.
Subsequent events can omit repeated fields and send only a chunk.
An empty completion preserves the accumulated text.
A changed attachment or a replacement body needs the full event.

Send a plan or task progress suffix only for an exact prefix with unchanged metadata.
Keep timestamps and activity order.
If the client lacks a row or its length differs, stop applying events.
Request a fresh snapshot without the cursor or text compression.
Never save a cursor past a chunk that failed validation.

Not Codex keeps its existing token streaming setting.
This transport change does not expose private provider data or change when a provider publishes a plan.

### Streaming check

Use a local test provider and enable token streaming in an isolated profile.
Pause a reply after a Unicode character and reload the page.
Check that the client resumes with the existing message length.
Complete the reply and compare the displayed text to the stored message.
Check that only one message exists and that it has stopped streaming.

### Provider plan drafts and public summaries

The Not Codex provider worker groups public summary parts by thread, turn and item.
It orders the parts by index. It reads only the public summary fields.
The timer sends a request to the same worker that handles completion and session exit.
A late timer cannot overwrite a completed item.

Batch summaries for 50 ms and drafts for 400 ms.
Limit each preview to 32,768 UTF-16 code units across at most 64 parts.
Keep at most 512 active previews. The full plan buffer remains independent.
The assistant reply still follows the user's token streaming preference.

A draft appears in the work log. It has no implementation action.
Use the provider's final proposal when available. Only a successful turn can promote buffered text on its own.
Replace a published draft with a hidden marker so the plan card appears once.
Keep interrupted text as a draft. A reconnect can recover the last saved preview.

Use `acceptProviderProgressDeltas` with `acceptTextDeltas` to receive suffixes.
Send full activity updates to earlier clients and when the provider corrects text.

### Saved questions after a restart

Migration 081 keeps pending questions on a running V2 task when the provider callback disappears.
Match the saved turn, provider instance, request and activity. Require an acknowledged send.
Skip unresolved approvals, incomplete question data and requests that already received a response.
A provider session that still owns its turn keeps the live callback.

Mark the lost attempt interrupted. Retain the run ID, parent receipt and pending result.
A direct answer, parent answer or linked answer must pass the existing ownership checks.
Only the new provider attempt can settle the task. A repeated command uses the original receipt.
The parent receives the final result from the new turn.

Keep partial answers until all requests have answers. Write the final message, release the run and
rotate the provider outbox in the answer transaction. Use `provider_recovery` for the new attempt.
Do not replay the answer through the old callback. Stop closes pending questions and leaves
unrelated queued messages in place.

### Claude background approvals

A live Claude agent can ask for permission after its parent replies.
Keep the agent name and command together on the web and mobile approval cards.
Use the session policy. A nested or background agent does not own the current turn.
A foreground agent keeps its launch turn.

If the agent stops or withdraws the request, cancel that request.
After a restart, cancel only pending background approvals that lost their session.
Keep ordinary approvals and saved questions separate. Never convert an approval into a message.

### Claude task runs and reply speed

Use Claude run IDs to reject late frames from an earlier launch of the same task.
Keep task IDs and Not Codex stop handles separate. A remote launch completes the tool call.
Its task stays open until Claude reports the outcome.

Check Fast mode only for a completed parent request that kept the setting enabled.
Use the final reply speed, the result and any rejection notice from the CLI.
Missing speed alone does not prove a fallback. Use the existing work log on web and mobile.

### Partial replies during a retry

Codex can retry a response without a warning. Keep each item separate.
At the end of the turn, keep the last nonempty attempt and any items that Codex reports.
Preserve completed items, asynchronous replies and segments shown before an approval or question.
An empty retry cannot replace a visible draft.

Claude can stop streaming without sending a snapshot. Wait for text from another message
before withdrawing the abandoned blocks. Keep confirmed blocks and text interrupted by steering.

Send a full withdrawal event to clients. Match the thread, turn and assistant message.
Clear buffered chunks and remove the projected draft. Replay uses the same event.
The original events stay in the log.

### Codex installation updates

A Codex update can affect multiple configured instances.
Check for a shared package manager lock or a matching executable path.
Include manual instances when they use the same executable.
Refresh the affected instances after installation.

Wait up to five seconds for startup, prompts, rollback and text generation.
Allow active sessions to receive answers and interrupts.
Keep sessions with pending approvals, unanswered questions or active child turns.
Close only idle sessions with a saved native thread.
Require the same native thread when the next send resumes that session.

Check the Linux executable link again after reading its file information.
This detects a replacement between those two reads.
Limit the file descriptor count for the macOS executable check.

### Provider updates across local servers

Servers with the same user and temporary directory share update locks.
Serialize updates that use the same package manager.
Publish a separate lock for the executable while an installer replaces it.
Resolve aliases and account for version changes in the executable path.
Keep independent npm prefixes separate. Wait for any update of the driver
if the executable is temporarily missing.

Apply the session checks to all drivers. Keep Claude sessions open.
Wait for Claude background work and approvals before updating.
After a crash, ignore locks that have gone 60 seconds without renewal.
If the lock directory is unavailable, fail the update and leave launches available.

### Provider work and automatic updates

Publish a renewable work lease per active provider instance.
Keep it while the native turn or a background agent is active.
Wait for existing work on other servers before replacing the same executable.
Allow an installer to finish before new prompts start.
Background shell port detection still needs review.

Each environment can opt into automatic updates. Keep the default off.
Check the active V2 runs and shared work leases.
Use migration 82 to save the latest version, waiting period and retry count.
Wait one day after a version change. Allow one retry after another day.
Verify the current version and the registry release again under the installer lock.
Pin the version in the package manager command.

Keep native and Homebrew installers without an exact version argument manual.
Keep OpenCode below 2.0 until interactive sessions support the new protocol.
See [automatic CLI updates](../architecture/providers.md#automatic-cli-updates).

## Provider events and Git lookups

Change `0bfb6df34b` limits the raw ACP stream to the last 32 notifications.
Each callback still receives every notification. Enable `Debug` or `Trace`
for detailed ACP protocol diagnostics. Request diagnostics remain available by default.
Native and canonical logs skip transient events. The orchestration log keeps its events.

Only lifecycle events query the pending turn start. Skip unused output before
loading a thread. Keep assistant text, public reasoning summaries and withdrawals
of abandoned replies. OpenCode still accepts corrections to earlier text.

Cache successful Git root lookups. Retry a failed lookup on the next request.
An explicit refresh checks both the root and the remote again.

## Idle provider connections

Read saved session details for the threads that adapters still report.
Use a single query for all providers. Keep stopped bindings available for resume.
The idle sweep skips stopped rows before decoding session data.
Measure inactivity from the later of the binding update and the latest session update.
A long turn gets a full idle period after it finishes.

The relay checks for a credential first. Without a link it doubles the delay
from five seconds to one minute. Linking requests an immediate update.
Linked servers check every five seconds so the CLI can enable publishing.

Port `28f2c2db5c` to the per-thread Codex and Claude adapters.
Use the existing idle restart checks and preserve the native conversation.
Check for listening descendants after a route change.
Keep the process if a scan fails or the session owns pending work.
See [network recovery](../architecture/providers.md#provider-recovery-after-network-changes).

## Provider MCP configuration

Add [device MCP settings](../user/tools.md) and keep the built-in tools.
Read the Codex workspace configuration before starting, resuming or forking a thread.
Keep the native entry when merging a URL and a command would break startup.
Choose a free name for the built-in server when needed.

The device settings cover part of `5f6bbfe579`, `87e1ca752b` and `be12c40832`.
Project settings can replace a device server or change its switch.
Thread events contain only switches. Apply each change to the latest thread state.
Compare the resolved servers before the next idle Codex or Claude turn.
Resume the same provider conversation if its servers changed.

## Skill controls

Apply each skill switch by name. A thread takes priority over its project and device.
Filter web and mobile suggestions while keeping historical messages intact.
Use session settings for Codex and Claude. Append skill exclusions to OpenCode permissions.
Keep skill exclusions when an MCP credential fails to load.

Keep the entries open for agent editing and imports.
Review command relay and live changes for other providers separately.

## Import MCP servers from agents

[Tools](../user/tools.md) now reads native agent files on request.
The server requires permission to operate the selected device.
It reads enabled Claude and Codex instances and checks the standard Cursor, Kiro, Antigravity and fx files.
It omits missing, unreadable and oversized files. It accepts files up to 16 MiB.
The import keeps references and empty values. It clears other environment values and headers.
The review screen identifies missing values and unsupported settings.

A device or project can save a reviewed configuration through the existing settings service.
A thread can only change switches. The V2 provider path uses the same settings for manual and imported servers.
The theme editor now loads when a session opens to keep startup within the existing size limit.

The gateway, sign-in and mobile icon changes from `be12c40832` remain open.
The continuous review checkpoint stays unchanged.

## On-demand MCP commands

Port the command relay, protocol handling and catalog from `0c320fcdc6` and `b379b69443`.
Keep existing commands on their previous startup path. Enable on-demand startup for new commands in Tools.
The device or project transport stores this choice. Threads retain their existing switches.

Use the current V2 provider credential for each local gateway route.
Check the effective settings after reading the request body.
End a route on credential replacement, settings changes that remove its access or a workspace move.
Keep the Not Codex tool endpoint and peer authentication separate.
Scope each saved catalog to the project, working directory, instance, environment and command.
Keep each client's process and session ID separate.

The local integration covers Codex, Claude, Cursor, Grok and local OpenCode.
Mobile startup controls, other upstream adapters and Claude-specific native command discovery remain open.
The command relay does not handle OAuth for HTTP servers.
Keep the review checkpoint unchanged.

## Scheduled task models

The automation editor uses the selected device’s live providers and the client’s model preferences.
New tasks prefer the project model, then the device model, then a visible model.
The picker and the default selection use the same list.
Editing a saved task preserves the exact provider instance, model and options.
The V2 executor uses the saved task snapshot for initial and follow-up turns.

The device setting applies to automations only.
Interactive drafts and Git text generation retain their current preferences.
The mobile task editor and provider-specific aliases remain open.

## Stopping delegated tasks

The task panel now checks the selected child’s open runs when you stop a local task.
It verifies the original launch, parent, project and thread lifetime.
Queued follow-ups have their own run IDs.
Live instructions share a target run and do not create a separate task.
Results still use the existing run completion process.

A linked stop checks the original connection and selected receipt in one database write.
Only the active task or the first eligible queued task can receive the stop.
The server keeps completed results, background work and other queued tasks intact.
Migration 85 indexes open linked tasks and thread creation and deletion events.

## Thread message search

Migration 86 indexes finished conversation messages.
It uses stable integer keys for SQLite full-text search.
The server also supports a limited scan on SQLite builds without the required index features.
The same matcher handles both paths.
The index keeps adjacent Chinese, Japanese and Korean character pairs for two-character searches.
The web command palette and mobile lists use scoped thread identifiers for connected devices.

The local projection keeps message text in columns.
It does not use upstream’s JSON message payload or its separate reader worker.
The first version retains local title ordering and does not reproduce upstream’s usage history ranking.
Review the separate reader, large history limits, assistant quote links and older settled pages separately.

## Settings search and workspace folders

Reviewed through `85b656ff30`. The search catalog includes Not Codex tools, automation models,
Loopy, Open Kritt, LoopAny and beta controls. The Windows backend result follows the availability
of the picker and recovery rows. The Keybindings page keeps its own Find shortcut.
The settings detail, keyboard and folder persistence changes are recorded ahead of this window.

The Files panel operates on the current workspace listing. It keeps the full open folder selection
during refresh and saves a bounded selection locally. Review lazy directory listing separately.
Keep the repository review settings unchanged, consistent with the decision for `4e8e64fc06`.

## Mobile attachment uploads

Reviewed through `9bc7a56848`. Mobile uploads run while a draft is open and continue
when the outbox takes ownership. Each device can receive three uploads at a time.
The existing web queue uses the same limit. Not Codex keeps its Expo client and
checks local file ownership before reading a saved file.

A send can reuse a completed upload after the server confirms its reference.
The draft and outbox retain their local copies for retries. Account changes archive
relay drafts and queued messages before the app removes the connections.
The audit also records the fixes for thread identifiers, queueing and failed draft writes.

## Live activity and V2 ownership

Reviewed through `9ecfc07a8b`. The timeline keeps the response timer separate from
the latest activity. A provider restart can continue the same response. The active
provider turn owns the live tools. The delegated task feed includes the parent run
and turn when both match the current session and active attempt. Older servers can
omit this field. The client also reads native task launches before filtering them.

The follow-up changes preserve history during streaming. A text update can reuse
ordered messages, plans, tool rows, attachment previews and checkpoint results.
The first visible token removes the thinking row. New checkpoint data or a change
to rollback availability requires a fresh calculation. Side chats keep rollback disabled.

## Environment identity and browser sessions

Reviewed through `42a8fd5103`. Each remote server uses its saved environment
ID for browser sessions. Local and development servers use their state directory
and port. Desktop keeps its port-based cookie. The server and CLI use the
same ID during concurrent startup. See the [session migration details](../cloud/environment-auth.md#browser-session).

The pull request Markdown renderer already uses the later reference parser
from `fb04ce514a`. It preserves explicit links and code samples.

## Long conversations and command output

Reviewed through `b17cc3d1bf`. The server now selects the activity types it
needs for each operation. For client history, it loads recent and pinned IDs
before it reads payloads in batches of 25. Keep pending approvals, user input,
background tasks and the active Claude plan across batch boundaries.

The related streaming changes preserve replay order and the V2 queue limits.
A tool update can replace an earlier pending update for the same tool call.
Messages and turn boundaries flush pending updates. SQLite appends text during
streaming and refreshes the search index when a reply ends.

The follow-up to `143f713c79` and `ce91284f83` restores compact command
previews for Codex, ACP and Claude. Preserve failure details and task identity.
Test with large outputs in a copy of the database. Check that clients receive
short previews and the database retains the original outputs.

## Resuming the project and thread list

The changes from `9557ab46c5` and part of `2482b03a01` let web and mobile
reuse saved lists. Check the environment ID, server version and database
migration. Require a full snapshot less than 12 hours old. A replay does
not extend that limit. Older entries remain available offline.

The server checks the event log and repository identities before replay.
If it refuses the saved list, the client requests one HTTP snapshot.
If HTTP fails, the socket sends a complete list. Keep the list in the
synchronizing state until the server confirms the replay.

## Loading lists and threads during connection setup

The changes from `2482b03a01` and `e0864cf1d1` start read requests during
connection setup. Direct connections can request a project and thread list
while downloading settings. Relay connections can check a saved cursor over
HTTP. The socket checks it again before replay. Older servers keep the
previous startup order.

A missing thread can request its first page while the socket opens. Keep the
result private until the session confirms the environment ID, server version
and database migration. Cancel work for a replaced connection. A ready socket
can take over after 30 milliseconds. Wait for replay to finish before saving
the thread. Keep commands on the authenticated session.

Multi-route descriptor reuse and mobile cache decoding still need review.

## Threads that finish while another thread is open

The changes from `df6bd40c36`, `0ced31f58b` and `31c4531333` compare the
previous list with live rows after replay. The first list for a new event log
establishes the baseline. A new turn can start and finish between updates.
A paused turn can finish with the same ID.

Group changes for 150 milliseconds. Read up to eight recent completions, one
at a time per environment. Skip archived, explicitly settled, snoozed and
open threads. Ask for ten turns over HTTP only if the server supports pages.
A background read never creates a thread subscription.

The cache follows `96b8ff602d`. A foreground reader can replace a pending
save. Removing a thread or clearing its environment invalidates the pending
write. Compare the event log and sequence inside the IndexedDB transaction.
On mobile, update SQLite only if the saved record still matches the original
read. Retain the existing Not Codex cache format and storage names.

## Server settings and provider updates

The changes from `b883fc066e` and `7aca1b83ef` share one settings subscription
between connection setup and live updates. Check the environment ID before
using saved data. The server compares the digest with the configuration it
can send to that client. A matching digest lets the client reuse its settings
with current provider check times.

Part of `4fcbd5596a` reduces provider updates. A client that requests smaller
updates can reuse unchanged models, skills and slash commands by provider
instance ID. An empty list clears previous entries. Older clients still receive
full lists. A client that cannot rebuild a list retries once with full updates.

Local Not Codex themes remain in client storage. Remote theme distribution
and usage source updates still need integration.

## Agent requests to organize the current thread

`notcodex_thread_organize` requires the current provider session and a running turn outside Plan mode.
Settlement (`37eaf5d293`) and archive (`9e8ab04514`) wait for the attempt to finish.
Migration 088 stores one request per thread (`d1780257c8`). The latest action wins.
The command worker checks the attempt and event sequence again before it changes the thread.
Returning the thread to the active list (`ba657bf140`) or sending another message (`2cc8e73014`) cancels the request.

Archive cleanup reads the archived session by thread ID.
The provider checks the archive time before it stops the session.
Web and desktop leave an archived conversation when the live list confirms its removal.
Regular thread lookups still exclude archived conversations.

After **Steer** sends a queued message, the original attempt still owns that turn (`74178f4712`).
A successful delivery must match the thread, target run, provider turn and cancelled queue entry.
A rejected delivery or remaining queue entry blocks the request.
A later message or an unread retry keeps the thread open.
Delegation, worktree moves and pull request updates retain their original ownership checks.

Review delegated notifications and pull request watches separately.
Keep peer access and user read state separate from the current session tool.

## Model settings for delegated tasks

For `09a843f172`, use the existing Not Codex project default and server default as the two sources of saved options.
Not Codex has no separate fallback model setting.
Match the provider instance and model before applying saved effort, speed or context settings.
A matching local parent takes priority, including a parent with no options.
Send the options with the provider turn. Codex can reset effort when it applies the interaction mode.
Explicit overrides take priority over saved values. An empty options map clears them.
Skip obsolete values, instructions inserted into prompts and saved agent modes.
A linked server reads its own settings after checking the project grant.
A retry keeps the original selection even if the saved options change.

## Provider handoff history

For `26efd6577c`, record each attempt’s model before a restart can change the run.
Use the exchange positions from the bounded history that the provider receives.
Keep each model and instance pair once, in order of last use.
Migration 089 indexes lookups by thread and provider turn.
When a fork has no source attempt, keep the count and destination without guessing the source.
For `b7a9cb0125`, skip empty transfers after a rewind.

Adapt `c616e16c8f` and `6c84239d6d` to confirmed switches on web and mobile.
A draft selection alone does not authorize a transfer.
For `8d75232489` and `2e1e30f692`, center the web divider and wrap long names.
Keep the entry separate from tool groups. The entry contains no message text.
Publish it once when the provider reports the receiving turn, even if completion arrives before the start acknowledgement.

## Review file types and time settings

Use the shared file classification rules through `02a5c35af3` in the PR Code tab.
Retain the dependency order within each page, compound test suffixes, and the final pass for build output and snapshots.
Count loaded hunks only. Flag incomplete counts when another page exists or some changes are unavailable.
The totals use local data. Opening the breakdown does not request a second diff.
This covers the classification changes. Other clients, host totals and test visibility filters still need separate review.
For `650d3a8ba2`, include all three clock choices in the existing settings search.

## Pull request list filters

Adapt `d35c71d1b9` and `cd42e1a497` to the Not Codex project selector and review panel.
Read the extra page for author and label options only when the filter menu opens.
Keep the current environment, project, host and involvement scope.
Deduplicate rows across reads. Count merges across loaded states.
Keep the default priority groups. For other sort orders, place unknown dates or sizes last.
A measured zero counts as a known size.

## Parent Stop and background turns

Adapt `c97991e978` to the open run index from `a9b0202307`.
A provider can start a new turn for a background job after the task returns a result.
Resolve each job from the thread, provider instance and original turn at notification time.
Store the latest local launch only if all jobs belong to the same parent.
Later job ID reuse cannot change this link.
Stop checks the launch for detachment and interrupts the new run once.
Completed tasks keep their original results. Linked tasks keep their separate receipts.
Older notifications without a saved launch remain outside automatic cancellation.
This change does not create a new follow-up task after completion.

## Run selection and task delivery

Adapt `5196d6d63f` and `dfdd898df9` to the local V2 projections.
Handoffs select the latest run by ordinal. Thread organization can use the running turn
after a queued message reaches that turn. Both check only stop events.
Start linked delivery with due results and live questions. Match each parent by run ID.
Keep the local checks for attempts, replies, queued work and archived threads.

The thread shell receives the restored pending start in the cancellation event.
Select from open statuses before sorting by ordinal.
Check the SQLite plans, a thread with 4,096 runs and 4,096 previously delivered results.

## Claude context meter

Adapt `15c927899d`, `159a914d6b`, `82839de094`, `5f95653f25` and `d01bf6e2ae`
to the existing thread usage snapshot. Check the effective Claude window for each
new turn. Keep the environment for each instance separate.
The adapter reads local settings from the main checkout when a linked worktree points back to it.
An explicit provider setting overrides the environment window. Disable flags still take priority.
The threshold only controls the display. Idle compaction scheduling remains separate.

Adapt `e632155b3a` to select the last main model pass.
Keep the aggregate usage for total processed tokens and preserve older SDK reports.

## Claude stream usage and cache timing

Adapt `66cae3d756` and `66ca7cdbb1` to the Claude SDK stream.
Track each request in the active turn. Ignore child usage and output-only placeholders.
Merge cumulative counters. Preserve the highest output count when a snapshot supplies missing input.
Retire the measurement at compaction. A later assistant replay cannot restore that measurement.
A provider result can supply the final model limit and the total across all calls.

Apply `c727d1219f` to the existing web and desktop suggestion. Read the cache lifetime
from the same report as the token count. Hide the previous meter during a provider change.
Record an absolute expiry only when a message start supplied the request time.
Automatic idle compaction in `5d3875d703` remains open.
Use the shared clock from `03df289735` and the deadline subscription from `ed405b837c`.
The separate usage recovery and diff comment changes still need review.

## Mobile compaction before sending

Adapt `754e1d1534` and `462eeac63b` to the Not Codex mobile outbox.
Share the context meter and the cache deadline with the web client.
Offer **Compact and send** as a separate action. **Send** keeps the full history.

Record the last completed turn in the mobile outbox. Check that turn and the Claude selection again on the server.
Commit both requests with one receipt. Keep the prompt in the queue if the provider reports a compaction error.
Preserve the existing checks for pending work, attachments, workspace recovery and fresh sessions.
These changes do not enable automatic background compaction.

## Additional file types in reviews

Apply `9812f59d3c` and `3f1b552408` to the shared file classifier.
Recognize Gherkin and Robot Framework tests and additional generated Go and FlatBuffers files.
Keep the local test naming rules. Count each file in only one category.

The browser mini player in `780205d0c7` and usage pace marker in `e37e111bf5` remain open.
The current browser tab and historical usage charts serve different purposes.

## Worktree handoff base

Apply the branch lookup from `cad5430283`. A local status snapshot can still name the branch that was active before a checkout.
Detect the Git repository through the existing driver registry.
Read the current branch directly only when the caller omits the base.
Require an explicit base if the checkout has a detached HEAD.
Keep the caller checks, hook restrictions and Stop behavior.
The separate checkout cache and preparation changes still need review.

## Continuing the review

Resume the [bounded audit](./t3code-sync.md#local-audit) at `ce71c04f0a`. The
orchestration replacement in `de34391427` touches 1,907 files and changes provider
ownership. Test migration and reconnects using isolated copies of older databases.
Review hosted services, analytics and product identity separately.
