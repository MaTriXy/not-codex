# Outside agents

To let another app control Not Codex, run **Use Not Codex in another app (MCP)** from the command palette. For the reverse direction see [MCP servers and skills](./tools.md).

**Access covers the environment.** A project ID selects a target without restricting access to it. Don't authorize a client that should only see one project.

Enable [Not Codex Connect](./remote-access.md) for cloud assistants. Copy **MCP URL** in **Settings → Sharing & access** or run `notcodex mcp url` on the host. OAuth needs HTTPS or localhost.

## CLI clients and ChatGPT

- **Claude Code**:
  ```sh
  claude mcp add --transport http notcodex https://<environment-address>/mcp
  claude mcp login notcodex   # add --no-browser on headless hosts
  ```
- **Codex**:
  ```sh
  codex mcp add notcodex --url https://<environment-address>/mcp
  codex mcp login notcodex    # add --no-browser on headless hosts
  ```
- **ChatGPT / other OAuth MCP clients**: Add a custom remote MCP server pointing to `https://<environment-address>/mcp` with **OAuth** authentication (no client ID or secret needed).

## Approve access and permissions

The first time an outside agent connects, approve its sign-in page (via your Not Codex Connect account, an already-authorized browser, or a one-time pairing code from **Settings → Sharing & access** / `notcodex auth pairing create`).

- **Read only**: Inspect projects, threads, providers, and models.
- **Supervised → Full access**: Also launch, message, and stop threads up to the granted permission mode. Managing [workflow runs](./workflows.md) or using approval-skipping agent modes requires **Full access** (or your policy's maximum mode).
- Sign-ins last **30 days**; revoke anytime in **Settings → Sharing & access**.

Call `notcodex_thread_launch` with a `title`, a `message` and either `projectId` or `scratch: true`. Include a unique `clientRequestId` for recovery. Follow up with `notcodex_thread_wait` or `notcodex_thread_read`. Outside agents can't be woken automatically.

If a launch reply is lost, call `notcodex_thread_list` in the same session and environment before retrying. Pass the original `clientRequestId` and `projectId`. For Scratch, replace `projectId` with `allProjects: true`.

## Host scripts (`notcodex thread`)

On the server machine itself, drive threads directly without OAuth:

```sh
id=$(notcodex thread start . "Find why the tests are slow")
notcodex thread send "$id" "Now fix it" --wait
notcodex thread send "$id" "Start over: review the diff" --fresh
notcodex thread show "$id"
notcodex thread configure "$id" --provider codex --model gpt-5.5
notcodex thread settle "$id"
notcodex thread list
```

- Pass `--worktree <base-branch>`, `--title` / `--generate-title`, `--provider <id> --model <slug>`, `--option id=value` (e.g. `reasoningEffort=high` for Codex, `effort=high` for Claude), or `-` to read the prompt from stdin.
- Without `--worktree`, a thread starts where the project's new threads do by default. Pass `--local` to start it in the project folder even when that default is a new worktree.
- `--wait` prints the reply and exits `1` on failure/stop or `2` when waiting for user input. Add `--json` for structured output including the thread ID.
- `configure` changes the next turn's model. Wait for idle before switching providers.
- `send` answers a pending question. Use `--fresh` for a new session after answering. Literal `/clear` here sends text.
- Use `notcodex thread unsettle` or send a message to reopen.
