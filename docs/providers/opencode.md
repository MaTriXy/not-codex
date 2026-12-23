# OpenCode

Enable OpenCode under **Settings → Providers** in the environment where you run
your project. A remote environment uses its own OpenCode installation, login and
configuration.

For chat and text generation, use OpenCode 1.x starting with 1.14.19. Not Codex
can discover models, commands and skills on OpenCode 2.x. The provider shows a
warning because that version uses a different session protocol.

## Connecting to OpenCode

Leave the server URL empty to start a local helper. The provider password takes
precedence over `OPENCODE_SERVER_PASSWORD`. If neither is set, Not Codex generates
a temporary password. For a configured server URL, only the password in provider
settings is sent to that server. Use HTTPS when connecting across a network.

## Refreshing models

After a login or configuration change, choose **Refresh provider status** under
**Settings → Providers**. On mobile, open the thread settings and choose
**Refresh models**. Reconnecting also refreshes the provider catalog.

The local helper can cache configuration files until it closes after 30 seconds
without catalog or text-generation work. For changes to those files, let the
helper close and refresh again. An external server may need its own restart.

When a refresh fails, the last known models, commands and skills remain visible.
A successful refresh replaces the list. If a saved model disappears, the web
picker marks it **Unavailable** and keeps the saved options. Choose another
model if OpenCode rejects the selection.

## Following up and stopping

A message sent to a running OpenCode turn can steer that turn. When you stop
the turn, Not Codex waits for OpenCode to confirm the stop before starting
another prompt. If the stop times out, check the thread and retry the stop
before sending more work.

**Stop** also stops child sessions that OpenCode started for that turn.
Not Codex waits for these requests before it offers **Resume OpenCode**.
If a child session fails to stop, retry **Stop**.

On a supported server, select **Resume OpenCode** to continue in the same
OpenCode 1.x session. Not Codex keeps your draft and does not resend the
original message or attachments. If the session is missing or its directory
has changed, resume stops and shows an error. Check the project folder and
the selected OpenCode profile before you send a new message.

After reconnecting, pending approval requests and questions from child sessions
can reappear in the parent thread. You can respond to them there.
