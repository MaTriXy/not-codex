# Roadmap

Not Codex is an early public work in progress. The roadmap favors reliability and a coherent
provider-neutral product over a large feature count.

## Current foundation

- A pinned snapshot of T3 Code, imported by script, with our identity and defaults on top. See
  [docs/upstream](./docs/upstream/README.md).
- Provider-neutral threads, durable orchestration, approvals, terminals and previews.
- Scheduled tasks, also started by webhooks. They replace the earlier Automations.
- Loops with Monkey D. Loopy, and security scans with an Open Kritt server that you run. See
  [Integrations](./docs/user/integrations.md).
- Git branches, worktrees, checkpoints, diffs, review flows and source-control publication.
- Desktop, web and mobile source clients, including optional self-operated remote-connectivity code.
- No telemetry unless you switch it on and name a receiver.

## Next

- Reproducible release, update, signing and Connect setup for independent deployments.
- Signed packages, only after signing, update metadata and cross-platform smoke tests work.

Not planned: an import of the threads and settings of the earlier Not Codex app, cloud-hosted agent
execution, silent approval bypasses, automatic pull-request merging, or a separate hidden
conversation model for background work.

The public launch currently covers the source repository and `notcodex.bpro.dev`. The reserved
`app.notcodex.bpro.dev` and Connect hostnames are not live product promises.

Open an issue before investing in a large roadmap item. See [CONTRIBUTING.md](./CONTRIBUTING.md).
