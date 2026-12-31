<p align="center">
  <img src="./apps/marketing/public/icon.png" alt="Not Codex logo" width="168" />
</p>

<h1 align="center">Not Codex</h1>

<p align="center">
  A local-first control plane for coding agents.<br />
  One workspace for Codex, Claude Code, Grok Build, OpenCode, Pi, and other agents.
</p>

<p align="center">
  <a href="./docs/user/install.md">Quick start</a> ·
  <a href="https://notcodex.bpro.dev">Website</a> ·
  <a href="./docs/internals/01_architecture.md">Architecture</a> ·
  <a href="./ROADMAP.md">Roadmap</a> ·
  <a href="./CONTRIBUTING.md">Contributing</a> ·
  <a href="./SECURITY.md">Security</a> ·
  <a href="./SUPPORT.md">Support</a>
</p>

Not Codex is an independent project. It is [not affiliated](#origin-license-and-brand) with the makers of
the agents or tools that it works with.

> [!IMPORTANT]
> Not Codex is an early work in progress. Expect sharp edges, changing APIs, and incomplete releases.
> Use it on repositories you can recover and review agent actions before granting broad access.

## Why Not Codex?

Coding agents are powerful, but their native interfaces, session models, and operational behavior are
different. Not Codex gives them one predictable product surface without hiding what they do:

- **Provider-neutral sessions**: choose a configured provider instance and model per thread.
- **Real repository workflows**: branches, isolated worktrees, checkpoints, diffs, stacked changes,
  pull-request preparation, and source-control status live beside the conversation.
- **Inspectable execution**: streaming events, tool activity, approvals, user-input requests, and
  failures are represented in one durable orchestration model.
- **Scheduled tasks**: run a prompt once, on a schedule or from a webhook, and read the result as a normal
  thread.
- **Loops with limits**: describe a loop of agent steps in YAML, check it, then run it with
  [Monkey D. Loopy](./docs/user/integrations.md#monkey-d-loopy). Each step is a normal thread.
- **[Workflows](./docs/user/workflows.md) (Labs)**: steps in TypeScript that continue after a restart.
- **Security scans**: connect an [Open Kritt](./docs/user/integrations.md#open-kritt) server that you run,
  read its findings and start a fix in a new worktree.
- **Desktop, web, and mobile surfaces**: work locally, connect remotely, and follow active work from
  another device.
- **Built for failure**: ordered transports, reconnect recovery, persisted projections, and explicit
  runtime receipts favor correctness over optimistic UI state.

## Product Tour

<table align="center">
  <tr>
    <td>
      <img src="./apps/marketing/public/product/workspace.webp" alt="Not Codex workspace: a finished thread about offline maps, and a sidebar with threads that need an approval, are done, or still work" width="900" />
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./apps/marketing/public/product/repository-workflow.webp" alt="A thread with its diff beside it, with 77 new lines in six files" />
      <br /><strong>Review beside the thread</strong>: read the changes of a branch next to the answer that explains them.
    </td>
    <td width="50%" valign="top">
      <img src="./apps/marketing/public/product/child-threads.webp" alt="A thread that gave three questions to three other agents, which show as child threads" />
      <br /><strong>Child threads</strong>: let one agent give work to others, and follow each of them under its parent.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./apps/marketing/public/product/scheduled-tasks.webp" alt="The scheduled tasks page with five example tasks" />
      <br /><strong>Scheduled tasks</strong>: run a prompt at fixed times, at an interval, or when a webhook arrives.
    </td>
    <td width="50%" valign="top">
      <img src="./apps/marketing/public/product/security-scan.webp" alt="The security page with a second scan that did not find the first problem again" />
      <br /><strong>Security scans</strong>: read the findings of an Open Kritt server that you run, and check a fix.
    </td>
  </tr>
</table>

<table align="center">
  <tr>
    <td align="center" width="320">
      <img src="./apps/marketing/public/product/mobile-run.webp" alt="Not Codex at phone width with a command that waits for approval" width="280" />
      <br /><strong>On a phone</strong>: follow the work and answer an approval away from the desk.
    </td>
  </tr>
</table>

The pictures show the real app with a demo project and demo agents. To take them again, start
`scripts/product-pictures/demo-server.ts` and then run `scripts/product-pictures/take-pictures.ts`.

## Supported Providers

Install and authenticate at least one provider before starting Not Codex.

Built in: Codex, Claude Code, Grok Build, Antigravity, OpenCode, Kiro, Pi, Muse Code, fx and GitHub
Copilot. Other agents can be added from the ACP Registry. The
[provider table](./docs/user/install.md#providers) shows how to install each one and sign in.

Provider support is implemented through adapters. Generic contracts route through configured provider
instances and do not depend on provider-native thread or event shapes.

## Quick Start: Build from Source

Not Codex does not currently publish an npm package, signed desktop download, or public hosted app.
Review and build the source to try this early work in progress.

Requirements:

- Node.js 26.15.1, the exact version in `package.json` (Vite+ installs it for you)
- [Vite+](https://viteplus.dev/guide/)
- at least one authenticated provider CLI

Install Vite+ on macOS or Linux:

```bash
curl -fsSL https://vite.plus | bash
```

On Windows PowerShell:

```powershell
irm https://vite.plus/ps1 | iex
```

Then install dependencies and start the development environment:

```bash
git clone https://github.com/MaTriXy/not-codex.git
cd not-codex
vp install
vp run dev
```

Useful commands:

| Command              | Purpose                                 |
| -------------------- | --------------------------------------- |
| `vp run dev`         | Start the local development environment |
| `vp run dev:desktop` | Start the desktop app workflow          |
| `vp run check`       | Run formatting, lint and type checks    |
| `vp run test`        | Run package test scripts                |
| `vp run build`       | Build apps and packages                 |

## Architecture at a Glance

```text
Web / Desktop / Mobile clients
             │ typed RPC + ordered subscriptions
             ▼
      Not Codex environment server
  orchestration · persistence · VCS · previews
             │ provider-neutral adapter boundary
             ▼
 Codex · Claude Code · Grok Build · Antigravity · OpenCode · Pi · …
```

The environment server is the local execution authority. It owns provider processes, repository access,
durable thread state, checkpoints, and source-control workflows. Not Codex Connect can make an environment
reachable and deliver status, but provider execution does not move into the cloud.

Read the [architecture overview](./docs/internals/01_architecture.md),
[provider architecture](./docs/internals/03_providers.md), and
[remote-access architecture](./docs/internals/05_remote.md) for the full trust boundary.

## Repository Map

| Path                      | Responsibility                                                                 |
| ------------------------- | ------------------------------------------------------------------------------ |
| `apps/server`             | Node.js environment server, orchestration, provider sessions, persistence, VCS |
| `apps/web`                | React/Vite application and responsive product UI                               |
| `apps/desktop`            | Electron desktop host and packaging                                            |
| `apps/mobile`             | Expo/React Native companion app                                                |
| `apps/mobile-nitro`       | Native Nitro variant of the companion app                                      |
| `apps/marketing`          | The website notcodex.bpro.dev                                                  |
| `native`                  | Native helpers, such as the resource monitor                                   |
| `packages/contracts`      | Shared Effect Schema contracts; no runtime logic                               |
| `packages/client-runtime` | Shared client connection, RPC, and state runtime                               |
| `packages/shared`         | Cross-runtime utilities through explicit subpath exports                       |
| `packages/provider-*`     | Most provider adapters. Codex, Claude and Antigravity are in `apps/server`     |
| `scripts/upstream`        | Import of T3 Code snapshots and its checks                                     |
| `scripts/linux-packages`  | Build of the Linux packages in a container                                     |
| `infra/relay`             | Optional Not Codex Connect relay infrastructure                                |
| `evals`                   | Tests that run a real model and rate the result                                |
| `skills`                  | Skills that the app offers to agents                                           |
| `assets`                  | Logos and app icons                                                            |
| `docs`                    | Architecture, operations, provider, user, and reference documentation          |

## Project Status and Roadmap

Not Codex moved to a new base in December 2026: a pinned snapshot of T3 Code with our identity on top.
[Scheduled tasks](./docs/user/project-settings.md#scheduled-tasks-and-webhooks) replace the earlier
Automations. [Two integrations](./docs/user/integrations.md) of the earlier app are part of the new one:
Loopy and Open Kritt. The new version does not import the threads or settings of the earlier app, see
[Data of the earlier app](./docs/user/updating.md#data-of-the-earlier-not-codex-app). See the
[roadmap](./ROADMAP.md).

## Contributing

Focused fixes, tests, documentation, reliability improvements, and performance work are welcome. Discuss
non-trivial features in an issue before investing in a large change. Every pull request must pass:

```bash
vp run check
vp run upstream:check
vp run test
```

Read [CONTRIBUTING.md](./CONTRIBUTING.md) and the [Code of Conduct](./CODE_OF_CONDUCT.md) before contributing.
Report vulnerabilities privately according to [SECURITY.md](./SECURITY.md).

## Origin, License, and Brand

Not Codex is an independent derivative project based on
[T3 Code](https://github.com/pingdotgg/t3code), used under the MIT License. It follows T3 Code in
[pinned snapshots](./docs/upstream/README.md). The name began as a playful build
challenge for SOL: create the best independent Not Codex experience possible.

Source code is available under the terms in [LICENSE](./LICENSE). Attribution and third-party notices are in
[NOTICE.md](./NOTICE.md). The Not Codex name, logo, app icons, and visual identity are covered separately by
[TRADEMARKS.md](./TRADEMARKS.md); the MIT source license does not grant rights to those brand assets.

Not Codex is independent and is not affiliated with, sponsored by, or endorsed by OpenAI, Anthropic,
Cursor, OpenCode, xAI, T3 Tools, or T3 Code. Codex and OpenAI are OpenAI marks; Claude and Claude Code
are Anthropic marks; Grok is an xAI mark; Cursor, OpenCode, T3 Tools, and T3 Code are marks of their
respective owners. All other names are marks of their owners.
