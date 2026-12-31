# Install Not Codex

Not Codex has no published packages yet: no npm package, no installer and no store listing. Build it from
source on the computer with your code. For local use, choose **Skip for now** at Not Codex Connect
sign-in. On the Welcome page choose **Set up** for one [provider](#providers), install it if needed and
sign in. Choose **Start**, open a folder and select [New thread](./thread-sidebar.md#start-a-thread).

> [!WARNING]
> Until a release says otherwise, do not run `npx notcodex` or install a package named `notcodex` or
> `not-codex` from npm, Homebrew, winget, Scoop, the AUR or nixpkgs. Those names are not ours yet.

## Command line

[Set up Node and Vite+](../operations/00_development.md#first-checkout), then run:

```sh
git clone https://github.com/matrixy/not-codex
cd not-codex && vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

This opens the web app. Other pages call the command `notcodex`. In a source build, write
`node apps/server/dist/bin.mjs` instead, for example `node apps/server/dist/bin.mjs serve` for a headless
server. If a server already owns this data directory, use `pair` to connect. See the
[CLI reference](./cli.md).

## Desktop app

```sh
vp run start:desktop          # run the build from above
vp run dist:desktop:dmg       # or make a package: also dist:desktop:win
```

On Linux, make the AppImage and the `.deb` with `scripts/linux-packages/build.sh`. It needs Docker or Podman. On a
system with a glibc newer than 2.39, a direct build with `vp run dist:desktop:linux` stops, see the
[release runbook](../operations/03_release.md#linux-packages).

A package that you build yourself has no update feed. Pull the source and build again to update.

### The `notcodex` command

The packaged desktop app bundles `notcodex` and sets it up on first launch (manage anytime under **Settings → About → notcodex command**). Use **Add to PATH** if needed, then open a new terminal.

- **Open a folder in the running desktop app**: Run `notcodex app` (or `notcodex app ../my-project`) from a terminal, or drag folders from your file manager onto the desktop sidebar.

### Windows Subsystem for Linux

Select a WSL distro in **Settings → Sharing & access** to run agents and projects inside WSL (install provider CLIs inside that distro). Not Codex manages its own server runtime inside WSL automatically. With **WSL only** on, the `notcodex` command installs inside that distro, where it uses the same server and data as the app.

## Mobile app

The mobile app has no store listing. [Build it from source](../../apps/mobile/README.md), or open the web app in the phone browser. Both connect to a server on another machine via [remote access](./remote-access.md).

- If the mobile app crashes on launch, open **Settings → Diagnostics** on the next launch to copy recent startup crash reports.

## Providers

In **Settings → Providers**, select the machine running your agents. Choose **Add provider** for another account. If the service can't find a working CLI, set **Command** to its absolute path on that machine.

| Provider           | Install and authenticate                                                                                                                | Guide                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**          | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)             |
| **Claude**         | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)           |
| **Grok Build**     | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                                     | [Grok Build](./providers-grok.md)         |
| **Antigravity**    | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md) |
| **OpenCode**       | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)       |
| **Kiro**           | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)               |
| **Pi**             | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                   |
| **Muse Code**      | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)          |
| **fx**             | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                   |
| **GitHub Copilot** | Install the [Copilot CLI](./providers-copilot.md) (`npm install -g @github/copilot`), then sign in from the Welcome page or Settings.   | [GitHub Copilot](./providers-copilot.md)  |
| **ACP Registry**   | Add other agents in **Settings → Providers → Add provider → More agents**.                                                              | [ACP](./providers-acp.md)                 |

### Provider check timeouts

If a working CLI times out, set `NOT_CODEX_CODEX_PROBE_TIMEOUT_MS=60000` on the server or in [`service.env`](./background-service.md#configure-the-service-environment) and restart. Replace `CODEX` with `CLAUDE`, `CURSOR` (Grok Build), `ANTIGRAVITY`, `KIRO`, `FX`, `PI`, `MUSE`, `OPENCODE`, `COPILOT` or `ACP_REGISTRY`.

## Import projects and conversations

Open **Settings → Projects → Import projects and their threads** on the right environment, or **Settings → About → Welcome page → Open**. Choose **Review all** for Claude Code, Codex and Pi sessions active in the last 30 days. Enable Pi under **Add more agents** first. For your home, Downloads or temp directory, add the folder as a project first.

Repeat for more than 100 conversations or 4 GiB per project. Import skips duplicates and inactive sessions older than 30 days. It also skips sessions over 4 GiB, 100,000 records or 32 MiB of retained history. Imported threads keep the first prompt and recent messages (200 total), omitting attachments and tool activity. Threads of the earlier Not Codex app are not imported, see [data of the earlier app](./updating.md#data-of-the-earlier-not-codex-app).
