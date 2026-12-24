# Organizing threads

## Search messages

Open the command palette with **Ctrl+K** on Windows and Linux or **Command+K** on macOS.
Enter a word with at least three characters.
Chinese, Japanese and Korean searches also accept two adjacent characters.
Use double quotes for an exact phrase.
Select a result under **Messages** to open the matching conversation.
On web and desktop, the conversation scrolls to the matching message.
The app loads up to five earlier pages automatically.
Use **Load earlier turns** for older messages.
Use **Search threads** on mobile to see matching threads and excerpts.

The search includes finished messages from connected devices that support message search.
It skips archived threads, deleted projects, side chats and delegated tasks.
Search results show one excerpt per matching thread.
The server limits large searches, so common words can omit older matches.

## Browse workspace files

Open the right panel and select **Files**.
Select **Expand all folders** or **Collapse all folders** to change the listed folders together.
Not Codex remembers open folders separately for each device and workspace in this browser.
It saves up to 100 folders per workspace for the 20 most recently changed workspaces.
Search does not replace your saved folder selection.

## Organize the sidebar

Pin a thread from its context menu to keep it in the pinned section above your active work.
On web and desktop, press `mod+shift+p` to pin or unpin the open thread.
Pinned threads are shown independently of their project, including when you connect to more than
one environment.

On web and desktop, enable **Settings → General → Unpin confirmation** to ask before
removing a pin from the sidebar, the thread menu or the keyboard shortcut. The setting
is off by default.

When you return a settled thread to the active list in the web or desktop sidebar, it appears at the top. Other threads keep their positions.

Ask a running agent to organize its own thread with `notcodex_thread_organize` outside Plan mode.
It can pin, unpin, snooze, unsnooze or return the thread to the active list.
A snooze without a wake time lasts until you wake the thread.

If you ask the agent to settle or archive its thread, Not Codex waits for a successful reply.
Only the latest request applies. A new message, a pin, **Stop** or a failed turn cancels the request.
Pending requests expire after 24 hours.

After **Steer** sends a queued message to the running agent, you can ask it to organize the thread.
If another message remains in the queue, the agent must wait.
If the provider returns a message as unread, the thread stays open.

Find archived conversations in **Settings → Archived threads**.

Not Codex checks the project branch for a pull request when an agent finishes a turn.
It also checks branches in the background. Your explicit links take priority.
On web and desktop, click an automatically detected PR number in the sidebar and select **Unlink** to hide it.
The PR stays hidden in that thread after you reload. Link it again to restore it.

On the **Pull requests** page, open **Filters** to select an author or up to ten labels.
The list shows pull requests that have all selected labels.
Author rankings use the merged pull requests that Not Codex loaded.
Use **Sort** to order the loaded results by date or change size.
The default order keeps your review requests and your own pull requests in their groups.

In the **Code** tab on web or desktop, select the line totals to see changes by file type.
The counts cover code, tests, mocks and fixtures, generated files, and documentation.
A note identifies partial counts while more changes load or when the host omits content.

Right-click a pull request link in a thread and choose **Link to thread** to show that pull request
in the sidebar. Right-click the same link and choose **Unlink from thread** to remove it.

An agent can use `notcodex_link_pull_request` with a pull request URL from the current project.
It can use `notcodex_unlink_pull_request` to remove that agent link.
Each thread can track up to 25 pull requests. An agent cannot replace or remove your links.
Use the number beside the first PR to see all links on web and desktop.
Select **Unlink** to remove one link. Mobile shows the first PR and the number of additional links.

Agents can pass a list of URLs to `notcodex_link_pull_requests` or `notcodex_unlink_pull_requests`.
If a URL is invalid or the agent lacks permission, the entire request fails.
All four tools require an active turn outside Plan mode. They leave remote pull requests unchanged.

The PR menu groups linked PRs into stacks. It shows the bottom PR first.
Not Codex uses GitHub stack positions when available.
Otherwise, it matches each base branch to a head branch in the same repository.
If more than one PR uses that head branch, only a single open PR can be the parent.

Agents can use `notcodex_list_thread_pull_requests` to inspect the current project's links and stack order.
The optional `states` filter accepts `open`, `merged` and `closed`. An unknown status appears with open PRs.
The result includes the full stack for each match.
To remove agent links by status, pass `states` instead of `urls` to `notcodex_unlink_pull_requests`.
This keeps user links and links with unknown status.

Not Codex saves the last known status for each linked PR.
If the provider is offline, the sidebar can show that saved status until the next successful check.
A status check does not change the thread’s activity time.

An open PR or a missing status blocks automatic settlement from a PR.
When all PRs have finished, the latest eligible result controls settlement.

An agent link can settle a thread when it matches the branch or shares a stack with a matching or manual link.
A link added after a merge or close does not settle the thread.
Sending another message after the merge or close keeps that result from settling the thread again.
Other threads on the branch do not inherit a linked pull request's settlement.

On web and desktop, **Settings → Beta → Auto-settle threads after merge** is on by default.
Turn it off to keep a merge from settling a thread. Closed pull requests still settle idle
threads. The separate inactivity setting defaults to three days. It also applies when you disable settlement after a merge.

When you use the new sidebar, the primary server saves your existing settings the first time you connect.
Those settings apply across devices. The server continues to check inactive threads when you close the app.
Older servers keep the settings on each device.

By default, the server waits one hour after the last activity before a completed PR settles a thread.
Turn off **Keep recent threads active for one hour** to skip this wait.
Pinned threads, queued messages, pending requests and active work still prevent automatic settlement.
A snooze postpones settlement for inactivity. A new merge or close can still settle a snoozed thread.

To exempt threads with a PR from inactivity, open **Settings → Beta**.
Enable **Auto-settle inactive threads** and **Keep threads with a PR**.
The second switch is off by default. Merge and close rules still apply.

On web and desktop, drag a pinned thread to change its position. On mobile, open the thread's menu
and choose **Move up** or **Move down**. The order is stored by the server and appears on your
other connected devices.

If reordering is unavailable for one environment, update the Not Codex server running in that
environment. Older servers can still pin and unpin threads, but do not understand synced ordering;
their pinned threads keep the default newest-first order below the ones you have arranged.

To generate a fresh title from the conversation on web or mobile, open a thread's context menu and
choose **Regenerate title**. While Not Codex is generating it, the action reads **Regenerating…** and
cannot be selected again. The option is hidden when the connected environment needs a server update.

## Settle or snooze a thread on mobile

Open the thread menu on Home or in the navigation sidebar.
The menu shows the actions that the connected server supports.

- Select **Settle** to move finished work to **Settled**. This also removes its pin or snooze.
- Select **Unsettle** to return the thread to its project.
- Select **Snooze** and choose a time. The agent can continue to work.
- Select **Wake now** to end a snooze early.

The **Snoozed** group shows the next thread to wake first.
An approval request or a request for input brings the thread back early.
A snoozed pin returns to its saved position when the thread wakes.

Tap a group heading to collapse or expand the group.
Search includes threads in collapsed groups.

## Move a thread to another project or folder

1. Finish active work and answer pending requests.
2. Wait for queued runs and checkpoints to finish.
3. Open the thread menu and select **Move thread…**.
4. Select a project in the same environment.
5. Leave **Working folder** empty to use the project root.
   To use another folder, enter its absolute path on the server.
6. Select **Move thread**.

The destination folder must exist. If the original folder is missing, you can still select a new folder.
Older servers hide the move option.

Not Codex keeps your messages and run history. It removes the previous branch and pull request link.
Files and open terminals stay in their original locations.
The next message starts a new provider session with recent conversation context.
You can undo changes from the new workspace only.

## Ask an agent to continue in a worktree

Ask the agent to move this thread to a new branch and continue there.
Use a Git project in its original checkout. Leave Plan mode first.
Finish pending approvals and queued or background work.

The agent can check the branch with `notcodex_worktree_status` and list branches with `notcodex_worktree_list`.
It calls `notcodex_worktree_handoff` as the last action of the turn.
The server creates a new checkout from the local branch by default.
Your uncommitted files and open terminals stay in the original checkout.

If the calling turn is still active, the server resumes the original task in a new provider session.
It keeps the selected model and sends recent conversation text.
The agent cannot replace your request during the move.
The timeline shows **Resumed thread in the new worktree.**
Select **Stop generation** during the move to prevent the next turn.
Check the branch before retrying. Git can finish creating it after you select Stop.

Supervised moves use local refs and skip repository hooks, filters, submodules and setup.
Full access allows an explicit fetch from origin and runs configured setup by default.
Set `runSetupScript` to `false` to skip setup.

## Repair a missing project folder

Use this option if you moved or renamed the project folder outside Not Codex.

1. Finish active and queued work in all threads that use the project folder.
2. Open the menu of a thread that uses the project folder.
3. Select **Move thread…** and keep the current project.
4. Select **Repair missing project folder**.
5. Enter the absolute path of the existing replacement folder.
6. Select **Repair project**.

The server checks that the old folder is missing.
The repair applies to all threads that use that folder, including archived threads.
They keep their messages and run history.
They lose the old branch and pull request links.
Their next messages start new provider sessions.
Separate worktrees, files and open terminals stay unchanged.

## Recover after a folder disappears

If Not Codex cannot find your working folder, it shows **Workspace folder missing**.
You can keep editing your draft.

- Restore the folder at the same path and select **Check again**.
- Select **Move thread…** to use another folder for this thread.
- Select **Repair project…** to change the missing project folder for all threads that use it.

Not Codex tries to restore a Git worktree from its branch first.
If Git fails, you can retry worktree setup.
A folder check never sends a message or resumes the queue.
Review your draft and waiting messages before you send them.

### Resume an unsent message

If the folder disappeared before the provider received your last message,
select **Resume unsent message** after you restore, move or repair the folder.
Not Codex sends the original message and its attachments to the provider.
It keeps your current draft. Held messages can follow the resumed request.

Sending a different message first removes the resume option.

### Resume an interrupted Codex run

After you select **Stop generation**, wait for Codex to confirm the stop.
Select **Resume Codex** to continue in the same Codex conversation.
On desktop and web, you can also press Enter in an empty message box.
Not Codex keeps your draft and does not resend your message or files.

The option requires a server that supports Codex resume.
Sending another message or changing the provider removes the option.

### Resume an interrupted Claude run

Select **Resume Claude** after Claude stops.
On desktop and web, you can also press Enter in an empty message box.
Not Codex reopens the saved Claude conversation and asks Claude to continue.
It keeps your draft and does not resend your original files.

If the saved conversation is unavailable, Not Codex shows an error.
Check the selected Claude profile and its saved conversations.

### Resume an interrupted OpenCode run

Select **Resume OpenCode** after OpenCode confirms the stop.
You can also press Enter in an empty message box on desktop and web.
Not Codex keeps your draft and continues the original conversation.
See [OpenCode](../providers/opencode.md) for supported versions and recovery.

## Start a thread without a project

Select **Add project** and then **No project** on a supported server.
Send the first message to create a separate working folder for the thread.
The server keeps the folder under `scratch` in its data folder.
The server data folder must be outside a Git repository.

To move an existing conversation, select **Move thread…** and then **No project**.
The next message opens a new session in an empty folder.
Your conversation stays in the thread.
Files and open terminals stay in the original folder.

## Continue after a Codex update

On Linux and macOS, Not Codex can detect when an external update replaces the running Codex executable.
If a tool failed during the update, send another message after the thread becomes idle.
Not Codex tries to reopen the same Codex conversation with the updated executable.
If Codex cannot resume that conversation, the send fails.

## Start a fresh session

Send `/clear` by itself in an existing conversation. Send the next message
to start a fresh provider session. You can cancel before you send that message.
The thread keeps its earlier messages and working folder.
The provider can still read files in that folder.
Claude also keeps its [task list](./providers-claude.md#task-lists).

If the agent is busy, the next message waits for the current turn.
Send any pending fork content to the parent before you use `/clear`.
New side chats use only the history from the fresh session.
You can still fork an earlier reply with its original context.

## Ask a question in a side chat

In an active parent thread, send `/side <question>` or `/btw <question>`.
This starts a separate conversation, even while the parent is busy.
On mobile, you can include attachments or tap **+ New side chat** to open an empty conversation.

On web or desktop, open the thread actions menu and select **New side chat**.
You can also select **Side chat** in the right panel or its **+** menu.

- Select part of a reply and click **Ask in side chat** to draft a question with that quote.
- Click **Add to chat** on a side chat reply to append a quote to the parent draft.
  Review the draft before you send it.

If the connection drops, Not Codex checks whether the side chat received the question.
If delivery remains uncertain, retry the same draft in the same tab or on the same mobile device.
Mobile keeps the pending record through an app restart.
This checks the original message without sending it again.
Select **Cancel** to keep the pending record.
Forget the record only after you check the side chat for a duplicate.

Select a side chat in the sidebar, command palette or parent thread to reopen it beside its parent.
In **Settings → General → Open side chats in**, select **Main view** to open it on its own.
Ctrl-click, Command-click or middle-click a side chat above the conversation to use the other view.
A link to a specific message still opens the full thread.

Close a side chat tab to remove an unused side chat on a server that supports cleanup.
Not Codex keeps the chat if it has a message, a run or an unsent draft on this device.
Hiding the panel keeps all its tabs.
In the full thread view, use **Context from** to return to the parent.

The side chat starts with the parent's model, permissions and working folder.
It uses the latest finished turn available when you open it.
During the first turn, the server can copy visible text.
Waiting messages stay with the parent.

The conversations have separate histories.
File changes affect both conversations, including threads under **No project**.
Fork a reply to make an independent thread before moving it to another workspace.

Archiving the parent also archives idle side chats.
A busy side chat can finish its work.
Deleting the parent deletes its side chats, including their conversation histories.
Ordinary forks remain available.

## Fork a conversation

Select **Fork thread from here** beside a finished reply.
On mobile, select **Fork**.
Use **Fork thread** in the web or desktop sidebar menu to start from the latest finished turn.

The new thread opens with a link to its source while the source is available.
Send a message to start a separate provider session.
For completed Claude, Codex and Pi replies, Not Codex can copy the provider conversation through the selected reply.
This copy can include tool results and attachments.
The provider configuration, model, runtime mode and workspace must still match.
You can select a finished reply while the provider works on a later message.

Not Codex uses recent conversation text when the provider cannot copy the selected history.
This includes older replies without a saved provider ID and Codex versions before 0.156.
This text excludes attachments and tool output.
Both methods exclude messages after the selected reply.

A project fork uses the same working folder.
Changes to files in this folder affect both threads.
Forking never restores earlier file versions.
A **No project** fork starts in a new folder.

## Return fork messages to the parent

1. Finish a reply in the fork.
2. Select **Merge back** under the parent link.
3. Check the notice in the parent thread.
4. Send a short message directly in the parent.

The provider receives recent fork messages through the completed reply.
The transfer excludes inherited messages, attachments and tool output.
It leaves files and Git branches unchanged.
Closing the app keeps the pending selection.

Finish active work and clear the parent queue before you select **Merge back**.
A new selection from the same fork replaces the pending selection.
Send the parent message before you select another fork.
Deleting or rewinding either thread removes the pending selection.

## Delegate a task in the current project

Ask the agent to delegate a specific task. Include the files and instructions the child needs.
The child gets only that task. It starts in a new thread under the same project.

- The default shares the current checkout, including local edits.
- Ask for a separate worktree to start from the last commit in the current checkout.
- Open the child thread to answer a question or approve an action.
- Ask the parent agent to check the task or cancel its original run.

Ask the agent to check `orchestrator_capabilities` for available providers and models.
Specify a provider instance if you have several accounts for one provider.
A local child using the same provider instance and model keeps the parent’s options.
For a different model, Not Codex first checks for matching options in the project default.
It then checks the server default. Saved options can include reasoning effort.
Use `target.options` to override individual values. Use an empty map to clear them.
The desktop app uses your favorites and model order when it selects a different provider’s default model.

Open **Agents** in the right panel to see the tasks and their status.
Select a task title to open the child thread. On mobile, tap the task name.
Use **Stop** next to a running task to stop it and remove its pending follow-ups from the parent.
The panel shows a short result. Open the child thread for the full report.
Archived tasks leave the list when they finish.

The child cannot have more access than the parent. A child cannot delegate another task.
Finish or cancel the task before you archive, settle or move the parent thread.

The agent can wait up to 45 seconds. A timeout leaves the child running.
Not Codex sends unread results to the parent thread when the child finishes.
An idle parent can start a new turn. Several results can arrive together.
A completed wait or a result read with `task_status` clears the pending notice.
Use the task ID to check a long report or a task that needs input.

Ask the parent to continue a finished task in the same child thread.
The parent uses `notcodex_thread_send` with the child thread ID and new instructions.
It must read the previous result first if the result has not arrived.
The child keeps the conversation and checkout. Each new turn gets a new task ID.
The Agents panel shows one entry for the child. Use the earlier task ID for the earlier report.

Ask the parent to update a running child. The default mode sends the instructions
to the active turn when the provider supports steering. The task ID stays the same.
Use `mode: "steer"` to guide the active turn or start a new turn when the child is idle.
Both modes queue instructions during startup. Commands that need a separate turn also go into the queue when the child is busy.
Use `mode: "restart"` to interrupt the current attempt and start a replacement.
Set `freshContext: true` to start a separate session without the earlier conversation.

The result includes the message ID and delivery method.
For a live instruction, `read: true` means the provider confirmed the message.
Repeat the same request with the same `clientRequestId` to check after the turn ends.
An unread instruction can move to a separate queued task.
The repeated request then returns that task ID.

Ask the parent to queue a follow-up while the child works.
The parent uses `mode: "queue"` to start a separate turn after the current work.
Use the queued task ID to cancel only that message.
If the panel shows **Queue paused**, open the child to resume the queue.

Editing a queued message makes it yours. The parent cannot cancel it or read its result.
If you sent your own message in that thread, continue there yourself.
The parent cannot take over your conversation.

A question ends the wait. The parent can read it with `notcodex_pending_request`.
The parent can answer from your instructions or ask you for more information.
You can also answer in the child thread. Only you can approve permission requests.

Cancellation leaves later user messages in the child thread alone.
Use **Stop** in the parent thread to stop its active delegated runs.
This includes a new background turn when all its jobs belong to that parent.
The original task keeps its result.
Removing a queued message does not stop a delegated run.
