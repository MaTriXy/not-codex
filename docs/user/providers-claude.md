# Claude

Not Codex supports the Claude Code provider, including multiple configured Claude instances.

## Task lists

The web and desktop apps show unfinished Claude tasks above the composer.
Select **Tasks** to see the full list. The list stays with the thread after
a restart or `/clear`. New forks and side chats get their own lists.

If you set `CLAUDE_CODE_TASK_LIST_ID`, Claude uses that list instead.
Threads with the same list ID and Claude configuration directory share tasks.

## Background work

Claude can keep a shell command or an MCP task running after a reply.
In the web or desktop app, select **Details** in the background work banner.
The list shows elapsed time and the command when Claude provides it.

Claude can mark a command that must finish before it can continue.
The thread shows **Working** between replies. If you must act, such as
signing in, the sidebar shows **Input** or **Awaiting Input**.
Select **Details** to identify the command that needs attention.

You can snooze a waiting thread unless it needs your input.
You can settle the thread after Claude releases the wait or the task ends.

An agent can request approval after the parent replies.
Check the agent name and the command before you approve.
If Claude resumes an agent, an earlier run cannot use the approval for the new run.

Select **Stop** to end the session and stop all its background work.
Reloading the page keeps the list while the same Claude process runs.

Claude can reply when a background command finishes. Not Codex records
that reply as a separate run. The sidebar shows **Working** when Claude
starts the reply. You do not need to send the prompt again.
Messages that you put on hold stay in the queue.

## Changing the model during a reply

If you choose another model in the same Claude session, the current reply
keeps its model. Claude can use the new model for the next automatic reply.
You do not need to send another prompt.

Messages already in the queue keep their saved model. If Plan mode
prevents a live change, automatic replies keep the current model.

## Fast mode

If you select Fast mode, Claude can still answer at standard speed.
Check the work log for the reason when Claude reports a fallback.
Not Codex shows the warning once per conversation until Fast mode resumes or you send a request with Fast mode off.

## Missing Claude conversations

If Claude cannot find a saved conversation, Not Codex keeps the thread
and shows an error. It does not send the failed message again.

Send a message to start a new Claude session. Not Codex includes recent
completed exchanges from the thread. If you used `/clear`, it includes
only exchanges after that command. Send the failed message again if
you still want Claude to act on it.

## Reduce Context Usage

In Settings, open a Claude provider and set **Auto-compact after** to a token count between
`100000` and `1000000`. Leave the field empty to use Claude Code settings.
Claude reserves 33,000 tokens for compaction. For example, a `300000` setting on a model
with a larger context window shows a threshold of 267,000 tokens.
The meter hides this threshold if automatic compaction is off or the setting reaches the model limit.
Changing this setting does not change the model limit.

For calls that use an advisor, the meter shows the most recent main model usage.
Total processed tokens can include multiple passes.

On web and desktop, Not Codex offers **Resume with less context** for idle Claude threads with at least 100,000 tokens.
The wait starts at the latest usage report. It lasts five minutes or one hour, depending on the cache lifetime Claude reports.
If Claude omits the lifetime, Not Codex waits 70 minutes.
Select **Compact** to accept the suggestion or **Keep full history** to dismiss it.

On mobile, type your next message in the same idle Claude session.
After the same wait, select **Compact and send** to summarize the context first.
Use **Send** to keep the full history.
The server queues your message until compaction finishes.
If compaction fails, check the waiting message before you resume the queue.
This action requires a connected server that supports compaction before sending.

You can also select **Compact context** from the context meter,
or enter `/compact` in the message composer. Claude can additionally show its native compaction
prompt when you resume an old session.

Choosing **Don't ask again** on Claude's native prompt also dismisses the Not Codex reminder for
that Claude provider on the current environment.
