import { z } from "zod";
import type { ToolDefinition } from "../llm.ts";

/**
 * A tool is name + description + Zod args schema + handler. Transport-free: the
 * same object is exported as an OpenAI tool definition or served over MCP.
 */
export type Tool<A extends z.ZodObject = z.ZodObject> = {
  name: string;
  description: string;
  args: A;
  handler: (args: z.infer<A>) => unknown;
};

/** Keeps the args type when declaring a tool. */
export function defineTool<A extends z.ZodObject>(tool: Tool<A>): Tool<A> {
  return tool;
}

export type DispatchErrorCode = "UNKNOWN_TOOL" | "INVALID_JSON" | "INVALID_ARGS" | "HANDLER_ERROR";

export type DispatchResult =
  | { ok: true; args: Record<string, unknown>; output: unknown; text: string; truncated: boolean }
  | { ok: false; args: Record<string, unknown> | null; code: DispatchErrorCode; error: string };

export type DispatchOptions = {
  /** Cut the text form of the output to this many characters. */
  maxChars?: number;
};

export interface Registry {
  register(tool: Tool): void;
  get(name: string): Tool | undefined;
  list(): Tool[];
  names(): string[];
  /** Subset registry, e.g. the week-3 agent with one tool. */
  only(names: string[]): Registry;
  toOpenAiTools(): ToolDefinition[];
  /** Validate args (a JSON string from a model, or an object) and run the handler. Never throws. */
  dispatch(name: string, args: string | unknown, opts?: DispatchOptions): Promise<DispatchResult>;
}

export class DuplicateToolError extends Error {
  readonly code = "DUPLICATE_TOOL";
}

/** Cut `text` to `maxChars`, saying how much was dropped. */
export function truncateText(
  text: string,
  maxChars?: number,
): { text: string; truncated: boolean } {
  if (maxChars === undefined || text.length <= maxChars) return { text, truncated: false };
  return {
    text: `${text.slice(0, maxChars)}... [truncated ${text.length - maxChars} chars]`,
    truncated: true,
  };
}

/** JSON Schema for a tool's args, without the `$schema` key some providers reject. */
export function argsJsonSchema(tool: Tool): Record<string, unknown> {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(tool.args) as Record<string, unknown>;
  return schema;
}

function stringifyOutput(output: unknown): string {
  return typeof output === "string" ? output : (JSON.stringify(output) ?? "null");
}

export function createRegistry(tools: Tool[] = []): Registry {
  const byName = new Map<string, Tool>();

  const registry: Registry = {
    register(tool) {
      if (byName.has(tool.name))
        throw new DuplicateToolError(`tool already registered: ${tool.name}`);
      byName.set(tool.name, tool);
    },
    get: (name) => byName.get(name),
    list: () => [...byName.values()],
    names: () => [...byName.keys()],
    only(names) {
      return createRegistry(names.flatMap((n) => (byName.has(n) ? [byName.get(n) as Tool] : [])));
    },
    toOpenAiTools() {
      return registry.list().map((t) => ({
        type: "function" as const,
        function: { name: t.name, description: t.description, parameters: argsJsonSchema(t) },
      }));
    },
    async dispatch(name, rawArgs, opts = {}) {
      const tool = byName.get(name);
      if (!tool) {
        return {
          ok: false,
          args: null,
          code: "UNKNOWN_TOOL",
          error: `unknown tool "${name}". Available: ${registry.names().join(", ")}`,
        };
      }
      let candidate: unknown = rawArgs;
      if (typeof rawArgs === "string") {
        try {
          candidate = rawArgs.trim() === "" ? {} : JSON.parse(rawArgs);
        } catch (err) {
          return {
            ok: false,
            args: null,
            code: "INVALID_JSON",
            error: `arguments are not valid JSON: ${(err as Error).message}`,
          };
        }
      }
      if (candidate === null || candidate === undefined) candidate = {};
      const parsed = tool.args.safeParse(candidate);
      const argsRecord =
        typeof candidate === "object" && !Array.isArray(candidate)
          ? (candidate as Record<string, unknown>)
          : null;
      if (!parsed.success) {
        return {
          ok: false,
          args: argsRecord,
          code: "INVALID_ARGS",
          error: `invalid arguments for ${name}: ${z.prettifyError(parsed.error)}`,
        };
      }
      try {
        const output = await tool.handler(parsed.data);
        const cut = truncateText(stringifyOutput(output), opts.maxChars);
        return {
          ok: true,
          args: parsed.data as Record<string, unknown>,
          output,
          text: cut.text,
          truncated: cut.truncated,
        };
      } catch (err) {
        return {
          ok: false,
          args: parsed.data as Record<string, unknown>,
          code: "HANDLER_ERROR",
          error: `${name} failed: ${(err as Error).message}`,
        };
      }
    },
  };

  for (const t of tools) registry.register(t);
  return registry;
}
