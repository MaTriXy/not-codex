# Running Not Codex in the background

## Manage the service

Install the `notcodex` CLI first ([Command line](./install.md#command-line)), then run these commands on the host machine:

| Task                                    | Command                                                               |
| --------------------------------------- | --------------------------------------------------------------------- |
| Set up access from other devices        | `notcodex up`                                                         |
| Check how other devices reach it        | `notcodex status`                                                     |
| Install and start (or repair)           | `notcodex service install`                                            |
| Check status and log path               | `notcodex service status`                                             |
| Update to a newer release               | `notcodex update`                                                     |
| Restart                                 | `notcodex service restart`                                            |
| Stop and remove from startup            | `notcodex service uninstall`                                          |
| Remove service, launcher, and downloads | `notcodex uninstall` (keeps `~/.notcodex/userdata` and `service.env`) |

- Pairing codes are never written to logs; run `notcodex pair` or `notcodex up` on the host to connect a device.
- `notcodex update` asks before restarting (pass `--yes` in scripts). Pin a version with `notcodex update 0.0.42`, switch tracks with `--channel nightly`, or downgrade with `--allow-downgrade`.

## Use the desktop app on the same computer

Only one server can use a Not Codex home at a time. If the service is already running when you open the desktop app, choose **Turn off and open**. This turns off **Settings → Environments → Local environment** and leaves the service running.

If your projects don't appear, sign in to Not Codex Connect, or run `notcodex pair` and add the link in **Settings → Environments**. To go back to the app's own server, run `notcodex service uninstall`, then turn **Local environment** back on.

## Local network access

See [remote pairing](./remote-access.md#pair-over-a-lan-or-private-network). Linux VMs automatically expose only Tailscale for direct access. Use `notcodex up --lan` to enable LAN or `notcodex up --no-lan` to stop. On untrusted networks set `NOT_CODEX_HOST=127.0.0.1` in `service.env` to keep traffic inside Connect. It overrides `NOT_CODEX_LAN`.

## Configure the service environment

Add `KEY=VALUE` entries to `service.env` in your Not Codex home directory (`~/.notcodex/service.env` by default). Values are literal (quote spaces or `#`; no shell expansion) and survive installs and updates.

```dotenv
NOT_CODEX_PORT=3773
NOT_CODEX_HOST=127.0.0.1
```

- `PATH`, `NOT_CODEX_HOME`, `NOT_CODEX_CORE_BOOT_SERVICE_UNIT`, and `NOT_CODEX_CORE_SERVICE_LAUNCHER_CONTEXT` cannot be overridden here.
- Run `notcodex service restart` after editing (and `chmod 600 ~/.notcodex/service.env` if it holds secrets).

If an agent is missing, set **Settings → Providers → Command** to its absolute path on the host. After restarting, check `notcodex service status` and refresh the provider.

## Keep running after logout

- Linux needs systemd user services and lingering. For memory pressure run `notcodex service protect` as your user, review the changes before granting sudo, then restart the service. Reverse with `notcodex service protect --undo`.
- On macOS and Windows stay logged in and lock the screen. On macOS, if protected folders fail, grant Full Disk Access to the `notcodex` path in `~/Library/LaunchAgents/com.notcodex.notcodex.service.plist`.

## Troubleshooting

Run `notcodex service status` on the host to see the log path and health checks:

| Status                                 | Fix                                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `linger-disabled`                      | Run `sudo loginctl enable-linger "$(id -un)"` (or `ssh -t your-server '...'`), then retry setup as your normal user. Never run Not Codex as root. |
| `linger-unavailable`                   | Check `loginctl show-user "$(id -un)" --property=Linger` and verify `systemd-logind`.                                                             |
| `user-manager-unavailable`             | Run `systemctl --user status` in a login session to verify systemd user support.                                                                  |
| `service-disabled` / `service-stopped` | Check the log and `systemctl --user status notcodex.service`, then run `notcodex service install`.                                                |
| `restart-pending`                      | Run `notcodex service restart` to switch to the newly installed version.                                                                          |

For Not Codex Connect issues, see [Not Codex Connect troubleshooting](./notcodex-connect-troubleshooting.md).

## Reclaim database space

**Settings → Labs → Delete old tool calls** permanently removes older tool details and reasoning above 1 GiB, including inactive subagent output after two days and ordinary thread output after 30. Compaction can shorten older calls after two days. Messages remain. Turn this off on each host to stop deletion. Lost details stay lost and long outputs can still be truncated.

Space returns gradually. **Settings → Maintenance → Reclaim** forces compaction and **stops running agents**. Older databases need this once before they shrink automatically.

For manually started servers (or CLI use), stop any hand-started server or desktop app and run:

```sh
notcodex doctor          # Interactive repair (auto-stops/restarts a background service)
notcodex doctor --dry-run
notcodex doctor --fix    # Non-interactive recommended repairs
```

- Needs free disk space of ~2× active data size (in `TMPDIR`/`/var/tmp` and beside the database). Large databases can take over an hour.
- `notcodex doctor` optionally offers to remove the legacy pre-0.1.0 `state.sqlite` backup only when all active projects and threads exist in the current database (`--fix` never deletes it automatically).
