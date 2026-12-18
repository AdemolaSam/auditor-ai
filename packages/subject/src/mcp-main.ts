/**
 * stdio entry point: `pnpm mcp:subject`. Inspect with
 *   npx @modelcontextprotocol/inspector pnpm mcp:subject
 * Never write to stdout here: stdout carries the MCP protocol.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createLlmFromConfig, loadConfig } from "@ta/core";
import { defaultDataset } from "./dataset.ts";
import { createSubjectMcpServer } from "./mcp-server.ts";
import { createSubjectRegistry } from "./tools.ts";

const config = loadConfig();
const registry = await createSubjectRegistry(defaultDataset(), {
  llm: createLlmFromConfig(config, "subject"),
  embeddingCachePath: "data/dataset/embeddings.json",
});
await createSubjectMcpServer(registry).connect(new StdioServerTransport());
console.error(`subject MCP server ready with ${registry.names().length} tools`);
