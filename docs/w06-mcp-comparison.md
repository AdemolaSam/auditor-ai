# Week 6: direct tool calling against the same tools over MCP

| | Direct (registry) | MCP server |
| --- | --- | --- |
| Glue code | `registry.toOpenAiTools()` plus `registry.dispatch()` in the agent loop, about 10 lines | `mcp-server.ts` (about 25 lines) plus `mcp-main.ts` (about 20 lines) |
| Schema source | Zod args, turned into JSON Schema by `z.toJSONSchema` | the same Zod object, passed as `inputSchema` |
| Validation and errors | `dispatch` returns typed errors | the server calls the same `dispatch`, and errors become `isError: true` |
| Transport | in-process function call | stdio JSON-RPC (in-memory in tests) |
| Who can use the tools | only this agent | any MCP client (Inspector, Claude, other agents) |

Takeaways:
- Because tools carry no transport details, adding MCP needed no handler changes. This is the design the week-17 auditor MCP server relies on.
- MCP adds a process boundary and a protocol, which buys reuse by other clients. Inside one agent, direct dispatch is simpler and faster.
- Tested in `packages/subject/src/subject.test.ts`: an MCP client lists the tools and gets 42 back from `calculator` for 6*7.
