# Leyyo for Claude Code

A plugin of [Claude Code](https://code.claude.com) for projects written with
[Leyyo](https://leyyo.dev).

```bash
claude plugin marketplace add leyyo-dev/cli-mono
```

```bash
claude plugin install leyyo@leyyo --scope project
```

| Part                  | What it does                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server `leyyo`        | `leyyo mcp` of the project's own `@leyyo/cli-runner`: the docs of the installed versions, what the project defines, `leyyo doctor`, `explain`, the generators |
| Skill `leyyo`         | How to write Leyyo code: ask the project first, what is not NestJS, the checks before the work is done                                                        |
| Skill `nest-to-leyyo` | Converts a NestJS project with `leyyo convert nest` and closes the places it leaves open                                                                      |

The plugin downloads nothing: in a project without `@leyyo/cli-runner` the server does not start and
says what to install. It has no version of its own, so every commit is an update.

Other agents need no plugin: an application made by `leyyo new` has an `AGENTS.md` (read by Codex,
GitHub Copilot and others) and a Cursor rule, and each agent that speaks MCP can start the same
server with `npx --no-install leyyo mcp` in the project.
