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
7. Select **Save server**.

Not Codex stores marked values separately from `settings.json`.
Keep credentials out of the command, arguments and URL. These fields remain visible.
A blank field labeled **Saved secret** keeps the stored value.
Enter credentials again when you change the destination or command arguments.

## Choose when a command starts

New commands use **Start on demand**. Existing commands keep their previous startup behavior.
Use **Edit** to change this option. Use **Customize** to set it for one project.

With **Start on demand**, Not Codex runs the command once to discover its tools.
Later sessions can reuse that list in the same project and working directory.
The first tool call starts a separate process for that client.
A change to the command, provider instance or environment can require a new list.
Not Codex also checks for updated lists after 15 minutes of cache age.
It stops using a saved list after four hours.

Turn off **Start on demand** if the command must run at the start of each session.
This choice applies to commands that Not Codex supplies to Codex, Claude, Cursor, Grok and local OpenCode.
An agent can still start commands from its own files.

If a command stops during a call, check the result before trying again.
Not Codex can start the command again on the next call.
It does not automatically repeat an interrupted call.

## Import from an agent

1. Choose **Device defaults** or select a project. Leave **Thread** at **Project defaults**.
2. Select **Import from agents**. The selected device reads the agent files.
3. Check the source file and project. Select **Review** for the server you want.
4. Check the command, arguments or URL. Review the settings that Not Codex will omit.
5. Enter the missing credentials. Leave **Secret** on for each credential.
6. Select **Save server**.

Not Codex reads Codex, Claude, Cursor, Kiro, Antigravity and fx settings.
It keeps supported variable references and empty values.
It leaves other environment values and headers blank.
Commands, arguments and URLs can appear on the screen. Keep credentials out of them.
Use **Add server** for entries marked **Add manually**.

The import leaves agent files unchanged. It suggests a free name when a name already exists.
A server stays off if all sources have it off. Use the switch to turn it on.
The selected project controls where you save the server, even if the source lists a different project.

## Use device variables

Enter `${NAME}` or `${env:NAME}` to read a variable from the server process.
Use `${NAME:-default}` to supply a default when the variable is missing or empty.
A missing variable without a default prevents that server from starting.
Command servers also receive `NOT_CODEX_THREAD_ID` and `NOT_CODEX_MCP_SERVER=1`.

## Choose where a server applies

- Leave **Project** at **Device defaults** to configure all projects on the device.
- Select a project to add a server or change a switch for that project.
- Select **Customize** to use a different command or URL in that project. Enter the project credentials separately.
- Select a thread to change its switches. The thread uses the project commands, URLs and credentials.
- Select **Reset** to use the parent settings again. Confirm the reset to remove a custom project configuration.

## Manage sessions

Use the switch to disable a server without deleting its settings.
Use **Edit** to change it or **Remove** to delete it.
Codex and Claude apply changes when you send a new message after the session becomes idle.
Wait for active tasks and approval requests to finish.
Start a new session for other agents.

Codex, Claude, Cursor, Grok and locally managed OpenCode sessions support these settings.
External OpenCode servers and Pi keep their own configuration.
Not Codex leaves provider configuration files unchanged.

If Codex already uses the same name for a different transport, the native server keeps that name.
Choose another name for the new server to use both.

## Manage skills

1. Open **Settings → Tools** on the web or desktop app.
2. Select the device, project or thread.
3. Find the skill under **Skills**. Use its exact name if the list does not include it.
4. Turn off the switch or select **Disable by name**.
5. Select **Reset** beside a project or thread switch to use the parent setting.

The same switch applies to all copies of a skill with that name.
Not Codex ignores letter case when it compares names.
Switches affect suggestions on web and mobile. Old messages keep their original skill references.

Codex and Claude apply changes at the next idle message.
Start a new OpenCode session to apply permission changes.
Other providers can still use skills through their own tools.
A switch cannot install a skill or override a provider restriction.
