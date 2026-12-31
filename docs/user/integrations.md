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
