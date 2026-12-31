# Integrations

Integrations let other tools start work in Not Codex. Every agent step is an ordinary thread, so you can open it, read it and answer it. Find them in **Settings → Integrations** on web and desktop.

## Monkey D. Loopy

[Monkey D. Loopy](https://github.com/MaTriXy/Monkey.D.Loopy) runs a loop of agent steps that you describe in YAML, with clear limits. The engine is part of Not Codex. You install nothing.

### Run a loop

1. Open **Settings → Integrations** and edit the loop. To begin from something else, choose **Start from a recipe** or **Draft from a script**.
2. Select **Check loop**. The check uses pretend steps: it starts no agent and no command.
3. Choose the project, the model, the [permissions](./permission-modes.md) and the longest time for one step.
4. Select **Run loop**.

Each step uses your provider, also the steps of a repeated loop. Set `caps` in the loop to limit rounds and tokens.

A loop can run when each agent step has `harness: not-codex` and no step runs a shell command or calls a web address. Some recipes have such steps. Change them to agent steps first: the check names each one.

Do not write passwords or tokens in a loop. Its text goes to the model.

### Follow a run

Open **Integration runs** from the command palette or from **Settings → Integrations**. A run shows its state, its threads, its history and its result.

| State                   | What you can do                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------- |
| **Running**             | Select **Stop run**. The active step stops too. If the agent asks something, open its thread to answer. |
| **Waiting for you**     | The loop has a `breakpoint`. Read the question and select **Approve and continue**.                     |
| **Interrupted**         | The server stopped. Select **Continue**. Finished steps are not done again.                             |
| **Failed**, **Stopped** | Read why it stopped. Select **Run again** to start a new run from the beginning.                        |

You can continue a run only with the engine version that started it. Runs that ended stay for 90 days.

### Ask an agent to write a loop

Agents in Not Codex can read the loop guide, begin from a recipe, draft a loop from a script and check it. They cannot start a loop. Paste the text in **Settings → Integrations** to run it.

## Open Kritt

[Open Kritt](https://github.com/Kritt-ai/open-kritt) scans code for security problems. It is a separate program with its own license (AGPL-3.0). You install and run it. Not Codex only connects to it, and has no connection with its makers.

Not Codex works with Open Kritt 1.2.0 only.

> **Before you connect:** Open Kritt starts scan jobs with wide rights on its computer, and it sends your code to a model provider. Run it on its own computer or virtual machine, and do not put it on the internet without a sign-in.

### Connect your server

1. Open **Settings → Integrations → Open Kritt** and turn on **Use Open Kritt**.
2. Enter the address. Plain `http` works only for this computer. All other servers need `https`, and you must confirm that you trust them with your code.
3. If a proxy in front of Open Kritt asks for a token, choose **Access token** and enter it. Not Codex keeps it on its server and never shows it again. It forgets the token when you change the address.
4. If the server has a private address, add it to **Private addresses to allow**, such as `192.168.1.20`.
5. Select **Save**, then **Test connection**.

### Scan a project

Open **Security scans** from the command palette, or select **Open Security** in the settings. Choose the project and select **New scan**. The form begins with the settings of your last scan.

| Code to scan                            | When to use it                                                                                                              |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **Commit**                              | The commit is on GitHub. Open Kritt gets the code from there. It does not see changes that you did not commit.              |
| **A copy of the files as they are now** | The code is not on GitHub. Set **Folder for snapshots** first, and let Open Kritt read its local projects from that folder. |

For a copy, select **Look at the files** first. Git data, folders such as `node_modules`, and files that look private, such as `.env`, are left out. Files that git ignores are copied if they do not look private. Read the list: it cannot find each secret. Not Codex deletes the copy a few minutes after the scan ends. Copies do not work when the Not Codex server runs on Windows.

If another scan is active, you choose: wait for it, or run both. If the answer of Open Kritt gets lost, the scan shows **Not confirmed**. Not Codex looks for the scan and never starts it a second time, because a scan can cost money.

You can pause, continue and stop a scan. **Scan again** starts a new one.

### Read and fix findings

Select a finding to see the explanation, the place in the code and an example of a bad input. A model wrote this text, so check it first. A scan that finds nothing does not prove that the code is safe.

**Start fix** opens a thread in a new worktree at the scanned commit. The agent gets the finding as text that it must not trust, and it does not commit or push. This needs a scan of a commit.

After you commit and push the fix, open the scan and select **Check a fix with a new scan**. When it ends, you see which problems are still there and which were not found again.
