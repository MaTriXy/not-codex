# MCP names

Agents and people see our names. Names inside files that users already have stay as they are.

| Name                                   | T3 Code              | Here                         | Why                                                               |
| -------------------------------------- | -------------------- | ---------------------------- | ----------------------------------------------------------------- |
| MCP server in the agent                | `t3-code`            | `not-codex`                  | People see it in tool calls. The old Not Codex used `notcodex`    |
| Tools                                  | `t3_thread_read`, …  | `notcodex_thread_read`, …    | Same prefix as the old Not Codex                                  |
| Tool name as Claude and Codex write it | `mcp__t3-code__t3_…` | `mcp__not-codex__notcodex_…` | Follows from the two names above                                  |
| Request headers                        | `x-t3-*`             | `x-notcodex-*`               | Only our own server and clients use them                          |
| Thread links                           | `t3-thread://`       | `notcodex-thread://`         | Saved only in our own database                                    |
| Environment variables                  | `T3CODE_*`           | `NOT_CODEX_*`                | Same prefix as the old Not Codex                                  |
| Project file                           | `t3.json`            | `t3.json`                    | Users keep it in their repositories                               |
| Workflow global                        | `T3.agent()`, …      | `T3.agent()`, …              | Workflow files call it. A new name breaks files that people share |
| Hidden workflow globals                | `__t3*`              | `__t3*`                      | The runner and saved runs share them                              |
| Manifest field                         | `t3CodeRange`        | `t3CodeRange`                | Its values are T3 Code versions                                   |

**Server and tool prefix differ on purpose** (`not-codex` and `notcodex_`). The server recognizes its own tools in provider events by both names, and equal prefixes make a server name look like a tool name.

**Effect on saved data.** Instructions, permission rules or allow lists that name `mcp__notcodex__…` from the old Not Codex, or `mcp__t3-code__…` from T3 Code, do not match any more. We import no old data, so people must change such rules by hand. Old transcripts still show the old names.
