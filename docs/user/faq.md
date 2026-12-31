# FAQ

## What do I pay for?

Not Codex is free. Use your existing Claude Code subscription or another [provider account](./install.md#providers). There is no paid plan and no hosted service.

## Can I add a bunch of accounts for one provider?

Not Codex does not switch between accounts to get around a limit. That can break the terms of your provider and cost you the account.

A separate work account is fine. Setup for two: [Codex](./providers-codex.md#use-multiple-accounts) · [Claude](./providers-claude.md#multiple-accounts-and-presets). If you run a proxy such as [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), Not Codex can show its limits under Usage. [Connect a hub](./usage.md#connect-a-cliproxyapi-hub)

## Can I use local models or an API key?

See [Claude routers](./providers-claude.md#openrouter-and-local-routers) and [text generation](./text-generation.md) for titles and summaries. Chat requires a configured agent.

## Where does my code go?

Your host runs the agent, which sends context to its provider. If you set up your own [Not Codex Connect](./remote-access.md#not-codex-connect), remote sessions can go through a Cloudflare tunnel. Check [telemetry and mobile diagnostics](./telemetry.md) separately.

## Why is my provider missing?

Check the CLI and sign-in on the host. Set its [Command](./install.md#providers) if the server uses a different `PATH`. For connection failures check [environment diagnostics](./notcodex-connect-troubleshooting.md).

## Open source licenses

Open **Settings → About → Legal → Open source licenses → View licenses** or **Settings → About Not Codex → Open source licenses** on mobile. The [MIT license](https://github.com/matrixy/not-codex/blob/main/LICENSE) covers source code. Public forks need [their own branding](https://github.com/matrixy/not-codex/blob/main/TRADEMARKS.md).
