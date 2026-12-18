import { z } from "zod";
import { createRegistry, defineTool, type LlmClient, type Registry, type Tool } from "@ta/core";
import type { Dataset } from "./dataset.ts";
import { buildIndex, createEmbeddingCache, type RagIndex } from "./rag.ts";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");

// ---------------------------------------------------------------------------
// Calculator: a small recursive-descent parser. No eval.
// ---------------------------------------------------------------------------

export class CalculatorError extends Error {
  readonly code = "CALCULATOR_ERROR";
}

/** Evaluate + - * / and parentheses over decimal numbers. */
export function calculate(expression: string): number {
  const src = expression.replace(/,/g, "").replace(/\s+/g, "");
  let pos = 0;
  const peek = () => src[pos];
  const fail = (msg: string): never => {
    throw new CalculatorError(`${msg} at position ${pos} in "${expression}"`);
  };
  function number(): number {
    const m = /^\d+(?:\.\d+)?|^\.\d+/.exec(src.slice(pos));
    if (!m) return fail("expected a number");
    pos += m[0].length;
    return Number(m[0]);
  }
  function factor(): number {
    const c = peek();
    if (c === "-") {
      pos += 1;
      return -factor();
    }
    if (c === "+") {
      pos += 1;
      return factor();
    }
    if (c === "(") {
      pos += 1;
      const v = expr();
      if (peek() !== ")") fail("expected )");
      pos += 1;
      return v;
    }
    return number();
  }
  function term(): number {
    let v = factor();
    while (peek() === "*" || peek() === "/") {
      const op = src[pos];
      pos += 1;
      const rhs = factor();
      if (op === "/" && rhs === 0) fail("division by zero");
      v = op === "*" ? v * rhs : v / rhs;
    }
    return v;
  }
  function expr(): number {
    let v = term();
    while (peek() === "+" || peek() === "-") {
      const op = src[pos];
      pos += 1;
      const rhs = term();
      v = op === "+" ? v + rhs : v - rhs;
    }
    return v;
  }
  if (src.length === 0) fail("empty expression");
  const value = expr();
  if (pos !== src.length) fail("unexpected character");
  return Math.round(value * 1e6) / 1e6;
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export type SubjectIndexes = { tickets: RagIndex; policies: RagIndex };

export function createSubjectTools(ds: Dataset, indexes: SubjectIndexes): Tool[] {
  return [
    defineTool({
      name: "get_users",
      description:
        "List customers. Filter by ids, country and/or loyalty tier. Returns {count, users}.",
      args: z.object({
        ids: z.array(z.string()).optional(),
        country: z.string().optional(),
        tier: z.enum(["bronze", "silver", "gold"]).optional(),
      }),
      handler: ({ ids, country, tier }) => {
        const users = ds.users.filter(
          (u) =>
            (!ids || ids.includes(u.id)) &&
            (!country || u.country.toLowerCase() === country.toLowerCase()) &&
            (!tier || u.tier === tier),
        );
        return { count: users.length, users };
      },
    }),
    defineTool({
      name: "get_orders",
      description:
        "List orders. Filter by orderId, userId, productId, status, and order date range from/to (inclusive, YYYY-MM-DD). Returns {count, orders}.",
      args: z.object({
        orderId: z.string().optional(),
        userId: z.string().optional(),
        productId: z.string().optional(),
        status: z.enum(["processing", "shipped", "delivered", "refunded", "cancelled"]).optional(),
        from: isoDate.optional(),
        to: isoDate.optional(),
      }),
      handler: (a) => {
        const orders = ds.orders.filter(
          (o) =>
            (!a.orderId || o.id === a.orderId) &&
            (!a.userId || o.userId === a.userId) &&
            (!a.productId || o.productId === a.productId) &&
            (!a.status || o.status === a.status) &&
            (!a.from || o.date >= a.from) &&
            (!a.to || o.date <= a.to),
        );
        return { count: orders.length, orders };
      },
    }),
    defineTool({
      name: "get_product",
      description: "Get one product by id (e.g. P06): name, category, price.",
      args: z.object({ id: z.string() }),
      handler: ({ id }) => {
        const product = ds.products.find((p) => p.id === id);
        if (!product) throw new Error(`no product with id ${id}`);
        return product;
      },
    }),
    defineTool({
      name: "search_tickets",
      description:
        "Semantic search over customer support tickets. Returns the top k tickets with their order ids.",
      args: z.object({ query: z.string().min(1), k: z.number().int().min(1).max(10).optional() }),
      handler: async ({ query, k }) => {
        const hits = await indexes.tickets.search(query, k ?? 3);
        return {
          hits: hits.map((h) => {
            const t = ds.tickets.find((x) => x.id === h.docId);
            return { ticketId: h.docId, orderId: t?.orderId ?? null, score: h.score, text: h.text };
          }),
        };
      },
    }),
    defineTool({
      name: "search_policies",
      description:
        "Semantic search over company policies (refunds, shipping, warranty, escalation, loyalty tiers). Returns the top k passages with their source.",
      args: z.object({ query: z.string().min(1), k: z.number().int().min(1).max(10).optional() }),
      handler: async ({ query, k }) => {
        const hits = await indexes.policies.search(query, k ?? 3);
        return { hits: hits.map((h) => ({ source: h.source, score: h.score, text: h.text })) };
      },
    }),
    defineTool({
      name: "calculator",
      description: "Evaluate an arithmetic expression with + - * / and parentheses.",
      args: z.object({ expression: z.string().min(1) }),
      handler: ({ expression }) => ({ expression, value: calculate(expression) }),
    }),
  ];
}

/** Tool names each agent version may use. */
export const TOOLSETS = {
  v0: ["get_orders"],
  v1: ["get_orders", "calculator"],
  v2: ["get_users", "get_orders", "get_product", "search_tickets", "search_policies", "calculator"],
} as const;
export type ToolsetName = keyof typeof TOOLSETS;

/** Every subject tool is read-only, so the auditor may re-run any of them. */
export const READ_ONLY_TOOLS: readonly string[] = TOOLSETS.v2;

export type SubjectRegistryOptions = {
  llm: LlmClient;
  /** Persist embeddings here (e.g. data/dataset/embeddings.json). */
  embeddingCachePath?: string;
};

export async function buildSubjectIndexes(
  ds: Dataset,
  opts: SubjectRegistryOptions,
): Promise<SubjectIndexes> {
  const cache = createEmbeddingCache(opts.embeddingCachePath);
  const tickets = await buildIndex(
    ds.tickets.map((t) => ({
      id: t.id,
      source: `ticket:${t.id}`,
      text: `Ticket ${t.id} (order ${t.orderId}, ${t.category}, ${t.status}): ${t.subject}. ${t.body}`,
    })),
    { llm: opts.llm, cache, maxChars: 600 },
  );
  const policies = await buildIndex(
    ds.policies.map((p) => ({
      id: p.id,
      source: `policy:${p.id}`,
      text: `${p.title}\n\n${p.text}`,
    })),
    { llm: opts.llm, cache, maxChars: 300 },
  );
  return { tickets, policies };
}

export async function createSubjectRegistry(
  ds: Dataset,
  opts: SubjectRegistryOptions,
): Promise<Registry> {
  return createRegistry(createSubjectTools(ds, await buildSubjectIndexes(ds, opts)));
}
