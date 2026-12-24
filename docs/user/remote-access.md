# Remote Access

Use this when you want to connect to a Not Codex server from another device such as a phone, tablet, or separate desktop app.

## Recommended Setup

Use a trusted private network that meshes your devices together, such as a tailnet.

That gives you:

- a stable address to connect to
- transport security at the network layer
- less exposure than opening the server to the public internet

## Enabling Network Access

There are two ways to expose your server for remote connections: from the desktop app or from the CLI.

### Option 1: Desktop App

If you are already running the desktop app and want to make it reachable from other devices:

1. Open **Settings** → **Connections**.
2. Under **Manage Local Backend**, toggle **Network access** on. This will restart the app and run the backend on all network interfaces.
3. The settings panel will show the default reachable endpoint, with a `+N` control when more endpoints are available. Expand it to inspect alternatives such as loopback, LAN, private-network, or HTTPS endpoints.
4. Use **Create Link** to generate a pairing link you can share with another device.

The default endpoint controls the QR code and primary copy action for pairing links. You can change it from the expanded endpoint list. The preference is stored by endpoint type, so choosing the local LAN endpoint survives normal IP address changes when you move between networks.

When no user default is saved, the app uses the built-in LAN endpoint for pairing links when
available. You can set another endpoint as the default from the expanded endpoint list.

- HTTPS/WSS-compatible endpoints can work from a separately deployed hosted app, but are not made the default
  automatically.
- Non-loopback HTTP endpoints are useful for direct LAN pairing.
- Loopback-only endpoints are not useful for another device unless that device is the same machine.

If the copied link points directly at `http://192.168.x.y:3773`, open it from a client that can reach that LAN address. A hosted pairing link is generated only when the deployment explicitly configures `VITE_HOSTED_APP_URL`; the reserved public hostname is not live yet.

### Tailscale Endpoints

When the desktop app can detect Tailscale, it adds Tailnet endpoints to the reachable endpoint list.

Depending on your Tailscale setup, this may include:

- the machine's `100.x.y.z` Tailnet IP
- a MagicDNS name
- an HTTPS MagicDNS endpoint when Tailscale Serve is configured for this backend

The Tailscale HTTPS endpoint uses the clean MagicDNS URL, such as
`https://machine.tailnet.ts.net/`, and is disabled until the app verifies that the URL reaches this
backend. Use **Setup** on the Tailscale HTTPS row to opt in. The desktop app restarts the backend
with the same server-side behavior as `notcodex serve --tailscale-serve`, then the server asks Tailscale
Serve to proxy HTTPS traffic to the local backend.

The Tailscale support is an endpoint provider add-on. The core remote model still works without Tailscale: LAN HTTP endpoints, custom HTTPS endpoints, future tunnels, and SSH-launched environments all use the same saved environment and pairing flow.

For a hosted HTTPS app, prefer an HTTPS Tailnet or other HTTPS endpoint. A plain `http://100.x.y.z:3773` endpoint can still work from a desktop client or another browser page served over HTTP, but it will not work from a hosted HTTPS app because of browser mixed-content rules.

### Option 2: Headless Server (CLI)

Use this when you want to run the server without a GUI, for example on a remote machine over SSH.

Build the source, then run the server with `vp run start -- serve`.

```bash
vp run start -- serve --host "$(tailscale ip -4)"
```

The `serve` command starts the server without opening a browser and prints:

- a connection string
- a pairing token
- a pairing URL
- a QR code for the pairing URL

From there, connect from another device in either of these ways:

- scan the QR code on your phone
- in the desktop app, enter the full pairing URL
- in the desktop app, enter the host and token separately
- in the hosted web app, open a hosted pairing URL when the backend is reachable over HTTPS

Use `vp run start -- serve --help` for the full flag reference. It supports the same general startup options as the normal server command, including an optional `cwd` argument.

For hosted web pairing over Tailscale HTTPS, opt in to Tailscale Serve:

```bash
vp run start -- serve --tailscale-serve
```

By default this configures Tailscale Serve on HTTPS port 443 and advertises
`https://machine.tailnet.ts.net/`. Advanced users can choose a different HTTPS port:

```bash
vp run start -- serve --tailscale-serve --tailscale-serve-port 8443
```

#### Background Service

Install the packaged CLI as a per-user background service when this machine should remain
available without a terminal session:

```bash
notcodex service install
notcodex service status
```

On Linux, Not Codex installs a systemd user service and enables linger so it can keep running after
logout. On macOS, it installs a LaunchAgent that runs while that user is logged in. Both service
types use an exact, durable `notcodex@<version>` runtime rather than an ephemeral package-manager
cache.

Update, repair, or remove the service explicitly:

```bash
npx notcodex@latest service update
notcodex service uninstall
```

The status command prints the service definition and log paths. A non-default `--base-dir` is
scoped to that profile; Not Codex will not overwrite a service owned by another data directory.

> Note
> The GUIs do not currently support adding projects on remote environments.
> For now, use `notcodex project ...` on the server machine instead.
> Full GUI support for remote project management is coming soon.

### Option 3: Desktop-Managed SSH Launch

Use this when you want the desktop app to start or reuse Not Codex on another machine over SSH.

1. Open **Settings** → **Connections**.
2. Under **Remote Environments**, choose **Add environment**.
3. Select the SSH launch flow.
4. Enter the SSH target, such as `user@example.com`.
5. Confirm the launch. The desktop app probes the host, starts or reuses a remote Not Codex server, opens a local port forward, and saves the environment.

After setup, the renderer connects to a local forwarded HTTP/WebSocket endpoint. The remote host still owns the actual Not Codex server, projects, files, git state, terminals, and provider sessions.

SSH launch is a desktop feature because it needs local process and SSH access. Once the environment is paired and saved, it uses the same environment list and connection model as direct LAN, Tailscale, HTTPS, or future tunnel-backed environments.

#### SSH Launch Troubleshooting

The desktop SSH launcher connects with a non-interactive `sh` session, writes a small launcher script under `~/.notcodex/ssh-launch/<host-key>/`, starts or reuses a remote Not Codex server, and forwards the remote loopback port back to your desktop.

The remote host must have a compatible Node.js runtime. Not Codex uses the server package's `engines.node` requirement:

```text
^22.16 || ^23.11 || >=24.10
```

During SSH launch, Not Codex first checks whether `node` is already available on `PATH`. If it is missing, the launcher tries common non-interactive shell locations and version-manager shims/activation hooks:

- `~/.local/bin`, `~/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`, `/bin`
- Volta via `~/.volta/bin`
- asdf via `~/.asdf/shims`, `~/.asdf/bin`, or `~/.asdf/asdf.sh`
- mise via `~/.local/share/mise/shims`, `~/.mise/shims`, or `mise activate sh`
- fnm via `fnm env --use-on-cd --shell sh` or `fnm env --shell sh`
- nodenv via `~/.nodenv/bin`, `~/.nodenv/shims`, or `nodenv init -`
- nvm via `$NVM_DIR/nvm.sh`, then `nvm use default`, `nvm use node`, or `nvm use --lts`
- installed nvm versions under `$NVM_DIR/versions/node/*/bin`

If launch fails with `node: command not found`, a port-scan failure, or a message that the remote Node version does not satisfy the required range, SSH into the host and check the same non-interactive shell path Not Codex uses:

```bash
ssh user@example.com 'sh -lc "command -v node && node --version"'
```

If that does not print a compatible Node version, configure your version manager for non-interactive shells or install a compatible Node binary in one of the searched locations. For example, with nvm you may need a default alias:

```bash
nvm alias default 24
```

With mise/asdf/fnm/nodenv, make sure the tool's shim directory is installed and points at a Node version satisfying the range above.

If reconnecting after an app update fails, retry the SSH launch once. The launcher now compares its generated runner script, stops stale launcher-managed remote servers, clears the SSH launch PID/port state, and starts a fresh remote server. You should not normally need to delete `~/.notcodex/ssh-launch` or kill `notcodex` processes manually.

## How Pairing Works

The remote device does not need a long-lived secret up front.

Instead:

1. `notcodex serve` issues a one-time owner pairing token.
2. The remote device exchanges that token with the server.
3. The server creates an authenticated session for that device.

After pairing, future access is session-based. You do not need to keep reusing the original token unless you are pairing a new device.

## Hosted Web App Pairing

When an operator explicitly deploys and configures a hosted web app, it can save a remote backend in browser storage from a URL like:

```text
https://your-hosted-app.example/pair?host=https://backend.example.com:3773#token=PAIRCODE
```

Use hosted pairing when the backend is reachable from the browser over HTTPS/WSS. This includes a backend behind a trusted HTTPS tunnel or another HTTPS endpoint you operate.

Do not use hosted pairing for plain HTTP LAN URLs such as `http://192.168.x.y:3773`. Browsers block an HTTPS page from connecting to an insecure HTTP or WS backend. For those endpoints, use the direct pairing URL shown by the desktop app or CLI from a client that can open that HTTP URL directly.

Hosted pairing does not proxy traffic through Not Codex. The browser still connects directly to the backend URL in the pairing link.

## Troubleshooting connection errors

If Not Codex Connect reports a time issue, check that both devices set the date and
time automatically, then reconnect. If the error persists, copy the trace ID to
help identify the failed request. Keep pairing links and tokens private.

## Link two Not Codex servers

A link lets agents on one server see the projects and providers on another server.
By default, agents can only inspect the catalog. A link cannot sign in to the web app.

1. Run `notcodex auth pairing create` on the server that will share its catalog.
2. On the other server, open **Settings** → **Connections** as an administrator.
3. Select **Link environment**.
4. Verify the server address before you enter the one-time code.
5. Enter the base URL and the code.
6. Keep **Requested access** at **read-only** for discovery. For remote tasks, select **approval-required**.
7. Select **Link server**.

Use HTTPS between machines. The server also accepts HTTP for loopback, Tailscale DNS names and Tailscale IPv6 addresses.
Linking the same server again replaces its previous link. Grant task access again after replacement.

For the CLI, run `notcodex environment link https://server.example --pairing-code - --access read-only`.
Enter the code on standard input. End input with Ctrl+D on Linux or macOS.
Use `--environment-id` to specify the expected server ID.
Use `--url` for each additional address.

Run `notcodex environment list` to check the links.
Run `notcodex environment inspect <environment-id>` to see the catalog.
Agents can use `notcodex_environment_links` and pass an `environmentId` to `orchestrator_capabilities`.

Select **Refresh links** to see changes from the CLI.
Select **Unlink** to remove a link. If the other server is offline, revoke the incoming client there when it returns.
Use **Revoke** in Connections or run `notcodex environment clients` and then `notcodex environment revoke <client-id>`.
The server expires the link after 30 days.

### Allow remote tasks

Request a task access level when you link the servers.
For the CLI, use `--access approval-required` with `notcodex environment link`.
The receiving server must approve the request before an agent can start work.

1. On the sending server, run `notcodex environment inspect <environment-id>`.
2. On the receiving server, open **Settings** → **Connections**.
3. Compare the incoming client ID with the ID from the first step.
4. Select **Allow tasks** for the matching client.
5. Select a project and the maximum access level.
6. Select **Grant task access**.

Alternatively, run `notcodex environment allow <client-id> <project-id> --access approval-required` on the receiving server.
The parent and both servers limit the task permissions.
The project sets the starting directory. It does not restrict file access.
Full access can run commands without approval.

Use `orchestrator_capabilities` to check `remoteDelegation` and `taskProjectId`.
Pass `target.environmentId` and `target.projectId` to `delegate_task`.
Use a unique `clientRequestId`. Reuse it only when retrying the same request.
Shared tasks use the project root. Worktree tasks start at the receiving project's committed HEAD.
The agent gets the task text without the parent conversation.
The receiving server checks its own project and server defaults for matching model options.
A supervised caller cannot supply option values.
The receiving server ignores saved agent modes and keeps the access level of the task.

Use `task_status` to check progress or `task_cancel` to request cancellation.
Review permission requests on the receiving server.
The parent gets a completion notice unless it already read the result or stopped.
An offline server can delay cancellation. Revoke the incoming client on the receiving server to stop its active tasks.

### Track a remote task

Open **Agents** in the parent thread to see the server name and task status.
On mobile, use the task controls above the message box.
Select the title to open the task after the receiving server creates its thread.
Your device needs its own connection to that server to open the thread.
A link between servers does not give your device access.

The parent thread shows **Working** or **Awaiting Input** while its tasks run.
If you can open both threads, select **Delegated by** in the child to return to the parent.
A new turn in a completed child can show **Active on linked server**.
Open that thread to manage the new turn.

Select **Stop** to cancel the displayed task from the parent thread.
The parent keeps running. If the receiving server is offline, the parent retries the request.

### Answer a saved question after a restart

If the receiving server restarts, open the thread and look for a saved question.
Answer each question once. Not Codex sends the questions and answers together in a new turn.
The task keeps its original ID. The parent can still receive the final result.
Select **Stop** to cancel the task and close its questions.

Not Codex does not convert approval requests into messages.
If the server cannot verify the interrupted turn, check the receiving thread before you continue.

### Answer a remote task question

Update both servers to handle questions from the parent thread.
When a linked agent asks a question, the parent receives a request ID.
Use `task_status` to check `pendingQuestionRequestIds`.
If the task needs input without a question ID, check the receiving server.

Use `notcodex_pending_request` from the parent thread.
Include `environmentId` and pass `childThreadId` as `threadId`.

1. Use `action: "list"` to find open request IDs.
2. Use `action: "read"` with a `requestId` to get the questions.
3. Check the task and the user's instructions. Ask the user if the answer is unclear.
4. Use `action: "respond"` with the same `requestId`. Include one entry in `answers` for each question ID.

Never send secrets. This tool cannot approve permissions.
If someone already answered on the receiving server, check the task status again.
Handle questions that were open before the upgrade on the receiving server.

### Continue a remote task

Use `notcodex_thread_send` from the parent thread.
Pass the original `environmentId` and use `childThreadId` as `threadId`.
Supply the new `message` and a new `clientRequestId`.
Read a completed result with `task_status` before sending the next message.

- Use `auto` to instruct an active agent or start a new turn in an idle thread.
- Use `queue` for a separate turn. Save its `taskId` to check or cancel that turn.
- Use `steer` to guide a running turn or start a new turn in an idle thread.
  During startup, `auto` and `steer` queue the message. Check `read` for confirmation of a live instruction.
- Use `restart` to replace the active attempt.
- Set `freshContext` to start a separate session without the previous conversation.

Retry the same message with the same request ID to check delivery.
A live instruction shares the active task ID.
If the provider returns it unread, retry to get the new queued task ID.
After a user takes over the thread, start a new task.

## Managing Access Later

Use `notcodex auth` to manage access after the initial pairing flow.

To create a fresh QR code for a server that is already running, without restarting it, run:

```bash
notcodex pair
```

The command discovers and verifies the live server before issuing a credential. Add `--tailscale`
to publish it through Tailscale Serve HTTPS, or pass `--base-dir` when targeting a non-default
Not Codex data directory.

Typical uses:

- issue additional pairing credentials
- inspect active sessions
- revoke old pairing links or sessions

Use `notcodex auth --help` and the nested subcommand help pages for the full reference.

### Deregister a Not Codex Connect Environment

Open your account menu and choose **Not Codex Connect** to see every environment registered to your
account. On mobile, open **Settings** → **Not Codex Connect**. Choose **Deregister** to revoke an
environment's Not Codex Connect access, remove any managed tunnel, and free its host space.

Deregistration is an account action and does not need a connection to the environment, so it also
works for a server that was wiped or is no longer reachable. Device-local connect and disconnect
controls remain in **Settings** → **Connections** on web and desktop or **Settings** →
**Environments** on mobile.

## Security Notes

- Treat pairing URLs and pairing tokens like passwords.
- Prefer binding `--host` to a trusted private address, such as a Tailnet IP, instead of exposing the server broadly.
- Anyone with a valid pairing credential can create a session until that credential expires or is revoked.
- Hosted pairing links keep the credential in the URL hash so it is not sent to the hosted app server, but it can still be exposed through browser history, screenshots, logs, or copy/paste.
- Use `notcodex auth` to revoke credentials or sessions you no longer trust.
