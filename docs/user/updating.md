# Updating Not Codex

> [!NOTE]
> Not Codex has published no release yet. If you built it from source, stop it, run `git pull`, then `vp i && vp run build:desktop`, and start it again. The rest of this page is for published versions.

On web or desktop hover over **Update** in the sidebar to preview affected apps, servers and providers. Check active threads before confirming. Choose **Later** to postpone desktop restart.

The update dialog lists each provider with its current and new version. **Later** hides that update for one day. **Skip this version** hides it until a newer version comes out. **Undo** brings it back. You can still update a hidden provider in **Settings → Providers**. The choice applies to this browser or desktop app.

Use **Settings → Environments** for a single server or **Settings → Providers → Update** for one agent. Running chats keep their CLI until the session ends. On mobile use **Update all** in either section and the app store for the app itself.

## Switch between Stable and Nightly

We build only Stable. The Nightly track is in the app but has no builds.

In the desktop app, change **Settings → About → Update track** to switch connected machines together.

- Moving a background service to an older Stable release requires running `notcodex update --channel stable --allow-downgrade` on that host.
- A switch is blocked if the machine's database has schema changes the target track doesn't support yet. macOS desktop apps must switch on that Mac.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once Not Codex starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.

## Update a connected server manually

| Situation                           | Action                                                                                                            |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Click **Update server** in **Settings → Environments** (desktop hosts relaunch automatically).                    |
| Installed `notcodex` CLI            | Run `notcodex update <version>` on the host (then `notcodex service restart` if you declined the restart prompt). |
| `npx` server                        | Not available yet, because no package exists. See [Install](./install.md).                                        |

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Troubleshooting

For a version mismatch, update the side named in the notice. Reload the web app. Check that only one server owns the Not Codex home. If desktop reports incompatible migrations, use the last build that wrote the database or a compatible update.

### Update refused: old service launcher

If the error gives a `notcodex service restart` command, run it on the host including any `--base-dir`, wait for reconnect and retry the app update. Otherwise, for an unverified launcher or database timeout directing you to update manually, follow these steps.

**Manual updates make no automatic database backup.** Work from a terminal outside Not Codex. Stopping the service closes integrated terminals.

1. Identify the home with `notcodex service status`. Check `NOT_CODEX_HOME` in the systemd unit or macOS LaunchAgent, or `--base-dir` in Windows Task Scheduler. Substitute that path throughout.
2. Disconnect all desktop SSH environments for this home until recovery finishes. Stop the service without uninstalling it. Wait for both launcher and server to exit.
   - If you ran `__service-launcher` in the foreground, press `Ctrl-C` in its terminal.
   - Linux: `systemctl --user stop notcodex.service` then check `systemctl --user status notcodex.service` for inactive.
   - macOS: `launchctl bootout gui/$(id -u)/com.notcodex.notcodex.service` then wait until `launchctl print gui/$(id -u)/com.notcodex.notcodex.service` reports no service.
   - Windows: disable then end `notcodex-<domain>-<user>` in Task Scheduler. Verify no `notcodex.exe` for this home remains.
3. Copy the database and any `-wal` and `-shm` files to a **new directory**. Verify all copies before proceeding. For the default home on Linux or macOS:

   ```sh
   mkdir -m 700 ~/notcodex-backup && cp ~/.notcodex/userdata/statev2.sqlite* ~/notcodex-backup/
   ```

   On Windows use PowerShell:

   ```powershell
   New-Item -ItemType Directory "$HOME\notcodex-backup" -ErrorAction Stop | Out-Null
   Copy-Item "$HOME\.notcodex\userdata\statev2.sqlite*" "$HOME\notcodex-backup\" -ErrorAction Stop
   ```

4. Run the host's update command, typically `notcodex update --yes --base-dir ~/.notcodex`. Use `"$HOME\.notcodex"` in PowerShell. Keep the correct home and add `--channel nightly` for Nightly. Follow database progress in `userdata/logs/boot-service.log`.
5. Check `notcodex service status --base-dir <home>`. If stopped, disabled or missing, run `notcodex service install --base-dir <home>` with the updated CLI. Reconnect SSH once running.

## Data of the earlier Not Codex app

Versions before the new base kept their data in the same folder, `~/.notcodex/userdata`. This version cannot read it and imports nothing from it. If it finds that data, it stops with a message and changes nothing.

- **Start with an empty app**: Quit Not Codex and rename the folder, for example `mv ~/.notcodex/userdata ~/.notcodex/userdata-old`. Then start again.
- **Keep both apps**: Set `NOT_CODEX_HOME` to another folder for this version. An app icon does not read your shell files, so start the desktop app from a terminal where the variable is set.

Your repositories are not in that folder. To read an old transcript, open the renamed database read-only:

```sh
sqlite3 -readonly ~/.notcodex/userdata-old/state.sqlite
```

```sql
-- List the threads
SELECT thread_id, title, updated_at
FROM projection_threads
ORDER BY updated_at DESC;

-- Print one transcript
SELECT role, text, created_at
FROM projection_thread_messages
WHERE thread_id = '<thread-id>'
  AND role IN ('user', 'assistant')
ORDER BY created_at, message_id;
```

## Back up your data

Not Codex cannot export a whole thread. Before a large update, stop the server and copy your `userdata` folder (`~/.notcodex/userdata`, or `<base-dir>/userdata`).
