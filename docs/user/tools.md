# MCP servers

Use **Settings → Tools** to connect an agent to a Model Context Protocol (MCP) server.
Choose the device that runs the agent. You need permission to operate that device.

## Add a server

1. Select **Add server**.
2. Enter a unique name. Start with a lowercase letter. Use up to 48 lowercase letters, numbers, hyphens or underscores.
3. Select **Command** or **HTTP**.
4. For a command, enter the executable and put each argument on a separate line. Use only trusted commands.
5. For HTTP, enter the server URL. Use a header for credentials.
6. Add required variables or headers. Keep **Secret** selected for credentials.
7. Select **Save server**. Start a new agent session on the device.

Not Codex stores marked values separately from `settings.json`.
Keep credentials out of the command, arguments and URL. These fields remain visible.
A blank field labeled **Saved secret** keeps the stored value.
Enter credentials again when you change the destination or command arguments.

## Use device variables

Enter `${NAME}` or `${env:NAME}` to read a variable from the server process.
Use `${NAME:-default}` to supply a default when the variable is missing or empty.
A missing variable without a default prevents that server from starting.
Command servers also receive `NOT_CODEX_THREAD_ID` and `NOT_CODEX_MCP_SERVER=1`.

## Manage sessions

Use the switch to disable a server without deleting its settings.
Use **Edit** to change it or **Remove** to delete it.
These changes apply to new sessions. Existing sessions can retain their tools.

Codex, Claude, Cursor, Grok and locally managed OpenCode sessions support these settings.
External OpenCode servers and Pi keep their own configuration.
Not Codex leaves provider configuration files unchanged.

If Codex already uses the same name for a different transport, the native server keeps that name.
Choose another name for the new server to use both.
