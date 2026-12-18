import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Registry } from "@ta/core";

/**
 * Serve every tool in `registry` over MCP. Validation and errors go through the
 * same registry.dispatch the agent uses, so behaviour matches direct tool calling.
 */
export function createSubjectMcpServer(registry: Registry, version = "0.1.0"): McpServer {
  const server = new McpServer({ name: "trace-auditor-subject", version });
  for (const tool of registry.list()) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.args },
      async (args: unknown) => {
        const out = await registry.dispatch(tool.name, args);
        return out.ok
          ? { content: [{ type: "text" as const, text: out.text }] }
          : { content: [{ type: "text" as const, text: out.error }], isError: true };
      },
    );
  }
  return server;
}
