# CLI reference (`notcodex`)

The `notcodex` command runs and manages Not Codex servers, background services, remote access, threads, workflows, and diagnostics. Run `notcodex --help` or `notcodex <command> --help` for full flags.

See [Install Not Codex](./install.md#command-line) for installation (`curl -fsSL https://notcodex.bpro.dev/install.sh | sh`, `irm https://notcodex.bpro.dev/install.ps1 | iex`, or `npx notcodex@latest`).

## Running and connecting

| Command                              | Description                                                                                                                             |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `notcodex [path]` / `notcodex start` | Start a foreground server and open the web app (optionally in a project directory).                                                     |
| `notcodex serve`                     | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                            |
| `notcodex app [path]`                | Open a directory as a project/thread in the running desktop app.                                                                        |
| `notcodex up`                        | Interactive setup for remote access (Not Codex Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `notcodex connect`                   | Manage Not Codex Connect (`notcodex connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).               |
| `notcodex status`                    | Show how other devices can reach this host (`--json`).                                                                                  |
| `notcodex pair`                      | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                           |

## Background service and updates

| Command                     | Description                                                                                                                                         |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notcodex service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `notcodex update [version]` | Update `notcodex` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                              |
| `notcodex install`          | Install this version as the `notcodex` command. To install the background service, run `notcodex service install`.                                  |
| `notcodex uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.notcodex/userdata` and `service.env`).                                  |

## Threads, projects, and workflows

| Command             | Description                                                                                                                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notcodex thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `settle`, `unsettle`, `list`; supports `--wait`, `--json`, `--worktree`, `--local`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-notcodex-thread). |
| `notcodex project`  | Manage projects on the host (e.g. `notcodex project add <path> --track <folder>`).                                                                                                                                                                                |
| `notcodex workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                                            |

## Environments, auth, themes, and policy

| Command                | Description                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notcodex environment` | Name this environment on every device (`notcodex environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `notcodex auth`        | Manage pairing codes, sessions, and Not Codex Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                               |
| `notcodex theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                         |
| `notcodex policy`      | Validate, inspect, sign, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`, `sign`).                                     |

## Diagnostics and maintenance

| Command                  | Description                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `notcodex doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `notcodex browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `notcodex browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `notcodex trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `notcodex triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the Not Codex triage playbook.             |
| `notcodex feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
