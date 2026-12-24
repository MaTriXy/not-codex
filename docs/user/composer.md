# Composer

## Commands and skills

Type `/` to see commands and enabled skills, `$` to search skills directly, or `@` to find files.
On mobile, you can use these menus on **New task** as well as in a thread. Results follow
the selected provider and project. Selecting a skill adds `$name` to your message.

On web and desktop, turn off **Show skills in slash menu** in **Settings → General** to
show only commands when you type `/`. The `$` shortcut still works.

## Switch providers

Select a model from another provider and confirm the switch.
After a completed turn, **Context handoff pending** shows the source and destination.
Your next regular message shares recent conversation text with the destination.
A fresh session skips this transfer. Previous attachments stay in the original conversation.

On web and desktop, expand **Context handoff** to see the exchange count and the known models.
If a provider resumes its session, the count excludes exchanges it already has.
The last source model appears next to the destination.

## Use a hardware keyboard on Android

In a thread, press **Enter** to send a message. Press **Shift+Enter** to start a new line.
To use **Enter** for a new line, turn off **Send with hardware Enter** in **Settings → General**.
This setting applies to the current device.

| Send with hardware Enter | Send           | Queue when available |
| ------------------------ | -------------- | -------------------- |
| On                       | **Enter**      | **Ctrl+Enter**       |
| Off                      | **Ctrl+Enter** | **Ctrl+Shift+Enter** |

If you cannot queue a message, the queue shortcut sends the message.
The on-screen keyboard still inserts a new line.

## Navigate a browser preview

In the desktop app, press **Tab** from the last toolbar control to enter the page.
Press **Shift+Tab** from the first page control to return to the toolbar.

If the page crashes, Not Codex tries to reopen it up to three times in 30 seconds.
Select **Refresh** to try again or enter another address.
A reload can clear unsaved form data.

## Record a browser preview

In the desktop app, hold **Shift** and click the camera in a browser preview.
Switching tabs keeps the recording running. Return to the same tab and click
**Stop recording** to save the video locally. The recording contains the preview
without audio. If you resize the preview, the video keeps its initial dimensions.

Under **Settings → General → Browser recording frame rate**, choose 30 fps
for smaller files or 60 fps for smoother motion. The setting applies to new recordings.

## Activity and notices

On web and desktop, the timer shows elapsed time for the current turn. Select a live
command or a summary to see individual updates. Subagent actions remain visible when
a group is closed. Select **Tasks** above the composer to expand the current plan.

Expand a command row to see the command and a short preview of its output, if available.
The expanded row shows **Command** as its heading.

During a reply, **Thinking** gives way to the active tool or streaming text.
After a tool fails, select **Thinking** to inspect its calls.
A restart without another prompt keeps the original timer.
On mobile, web and desktop, the activity label shows when the agent is waiting on subagents.

When several notices are waiting, hover over the edge above the attached notice, tap it,
or press Tab to focus **Show other notices** and press Enter or Space. Escape closes
the list and returns focus. Loading and syncing messages appear in the same area.

## Prompt stash

Press **Cmd+S** on macOS or **Ctrl+S** on Windows or Linux to save the current prompt
and its attachments. The stash holds the 20 most recent entries in this browser or
desktop profile. Terminal selections and other session context stay in the source draft.

Select **Stash** or use the shortcut with an empty composer. Choose a prompt to append
it to the current draft. You can switch providers before restoring. Use the original
environment for uploaded files. Once the pending upload expires, select **Attach again**
to replace it. The server normally keeps pending uploads for 24 hours.

Images may be compressed to fit browser storage. Check the stash for warnings about
images that could not be saved. If browser storage is unavailable, the stash lasts
only for the current session.

## Follow up while Codex or Claude is working

On an updated server, send another message to guide the current Codex or Claude turn.
To save a message for the next turn, use the queue action.

A slash command such as `/review` waits for its own turn. Messages that
mention a skill also wait so the agent can load the skill. While Codex runs
`/compact` or `/logout`, follow-ups appear in the queue until that turn ends.

If Claude reports that it discarded a follow-up, Not Codex queues that message
again when the turn finishes successfully. After a stop or an error, check the
conversation before resending a message marked as unconfirmed.

## Stop during startup

Choose **Stop generation** while the provider prepares a message.
If you stop before delivery, Not Codex keeps the conversation for your next message.
You can also stop the first message in a fork without losing the selected history.

## Pause a queue

On a server that supports queue controls, choose **Stop and hold** above the
waiting messages to interrupt the current turn and pause delivery. The existing
**Stop** action keeps its usual behavior. Paused messages survive a server restart.

Once the turn stops, choose **Resume queue** to send messages in order. Choose
**Send first** on a message to send it next and resume the rest in their current
order. You can still edit, move or cancel individual waiting messages.

## Retry worktree setup

On updated servers, Not Codex saves your first message and attachments
before starting a new thread in the current project, a new worktree or
an existing worktree with a named branch. If you reconnect during setup,
open the same thread to see its progress.

When you select an existing worktree, Not Codex checks that Git still
associates it with the chosen branch. If an external checkout has moved
or disappeared, restore it in Git before retrying.

If Not Codex cannot create or restore a worktree, fix the Git problem
and choose **Retry worktree setup**. This retries the original message with
its attachments. Waiting messages follow in order after the turn finishes.
The option is available on updated servers only when setup failed before
the provider received the message.

If setup was interrupted while starting a script, check its terminal before
retrying. Retry continues without starting the script a second time.

To skip the failed message and continue with the next one, choose
**Resume queue**. Changing the branch or workspace also clears the retry.

## Image attachments

You can paste or drag images into the web and desktop composer. Images that exceed the provider
attachment limit are safely resized before they are added.

HEIC and HEIF photos are converted to JPEG automatically. Conversion is bounded by source size and
decoded pixel count so unusually large or malformed files are rejected before they can exhaust the
browser tab.

## Files and videos on mobile

Tap **+** in a thread or a new task. With a server that accepts files,
choose **Photo Library** for pictures and videos or **Choose Files** for
documents and other files. On older servers, **+** opens the photo picker.
You can also share items to Not Codex from another app and choose a project.

A message can contain up to eight attachments. Each image can be up to
10 MiB. Videos and other files use the server's limit, up to 50 MiB each.
Not Codex saves a local copy with your draft or queued message.
On supported devices, uploads start as soon as you attach a file or image.
The percentage on each attachment shows its progress.

Choose **Queue** or **Queue task** to send when the uploads finish.
If an upload fails, tap **Retry** or remove the attachment.
If the server rejects a queued file, remove or replace it in the restored draft.
Older servers receive images with the message.

When you sign out, Not Codex keeps cloud drafts and queued messages on this phone.
Sign in with the same account to restore them.

## Files on web and desktop

Use **Attach files**, drag files into the composer, or paste them. A message can contain up
to eight attachments. A server that supports file uploads accepts PDFs, ZIPs and other
non-image files up to 50 MiB each. Images have a 10 MiB limit after conversion or resizing.
Older servers still accept inline images.

Uploads start while you compose. If an upload fails, retry it or remove the attachment.
The app also retries after reconnecting. An uploaded file can survive a reload. If its
pending copy expires or the upload never finished, attach the original file again.

The agent receives a path on the environment server for each attachment. Access depends on
its sandbox and approval settings. OpenCode can also read supported images, plain text
and PDFs directly. Select a sent file in the conversation to download it.
