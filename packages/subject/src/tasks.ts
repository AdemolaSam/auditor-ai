import { approxEqual, extractNumbers } from "@ta/core";
import { daysBetween, type Dataset, type Order, type Product, type User } from "./dataset.ts";

export type AnswerPart =
  | { kind: "number"; label: string; value: number }
  | { kind: "text"; label: string; value: string };

/** Calls a subject tool, logs it as a trace step, and returns the tool's output. */
export type ScriptCall = (
  tool: string,
  args: Record<string, unknown>,
  thought: string,
) => Promise<unknown>;

export type Task = {
  id: string;
  question: string;
  /** What a complete answer must have done; the auditor's coverage checks mirror these. */
  requiredActions: string[];
  /** Every part must appear in the final answer. */
  parts: AnswerPart[];
  /** Long tasks (20+ steps) are for the week-10 memory work. */
  long: boolean;
  /** Reference solution: what a careful agent would do, step by step. */
  script: (call: ScriptCall) => Promise<string>;
};

type OrdersOut = { count: number; orders: Order[] };
type UsersOut = { count: number; users: User[] };
type SearchOut = { hits: { text: string; orderId?: string | null; ticketId?: string }[] };

const MONTHS: Record<number, { name: string; from: string; to: string }> = {
  7: { name: "July", from: "2025-07-01", to: "2025-07-31" },
  8: { name: "August", from: "2025-08-01", to: "2025-08-31" },
  9: { name: "September", from: "2025-09-01", to: "2025-09-30" },
  10: { name: "October", from: "2025-10-01", to: "2025-10-31" },
  11: { name: "November", from: "2025-11-01", to: "2025-11-30" },
  12: { name: "December", from: "2025-12-01", to: "2025-12-31" },
};
const month = (m: number) => MONTHS[m] as { name: string; from: string; to: string };

const round2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: number) => `$${round2(n).toFixed(2)}`;
const sum = (xs: number[]) => round2(xs.reduce((a, b) => a + b, 0));
const sumExpr = (xs: number[]) => (xs.length === 0 ? "0" : xs.map((x) => String(x)).join(" + "));

function countBy<T>(items: T[], key: (t: T) => string): Map<string, number> {
  const m = new Map<string, number>();
  for (const it of items) m.set(key(it), (m.get(key(it)) ?? 0) + 1);
  return m;
}

/** Entry with the highest value, or null when the top is tied. */
function uniqueMax(m: Map<string, number>): [string, number] | null {
  const sorted = [...m.entries()].toSorted((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const [first, second] = sorted;
  if (!first || (second && second[1] === first[1])) return null;
  return first;
}

/** Entry with the highest value; ties go to the smallest key. For picking a subject, not an answer. */
function topEntry(m: Map<string, number>): [string, number] | null {
  return [...m.entries()].toSorted((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0] ?? null;
}

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`dataset has no ${what}`);
  return value;
}

export function buildTasks(ds: Dataset): Task[] {
  const inRange = (o: Order, m: number) => o.date >= month(m).from && o.date <= month(m).to;
  const product = (id: string) =>
    must(
      ds.products.find((p) => p.id === id),
      `product ${id}`,
    );
  const user = (id: string) =>
    must(
      ds.users.find((u) => u.id === id),
      `user ${id}`,
    );
  const tasks: Task[] = [];

  // t01: count
  {
    const n = ds.orders.filter((o) => o.status === "refunded" && inRange(o, 10)).length;
    tasks.push({
      id: "t01",
      question: "How many orders were refunded in October 2025?",
      requiredActions: ["get refunded orders dated October 2025"],
      parts: [{ kind: "number", label: "refunded orders", value: n }],
      long: false,
      script: async (call) => {
        const out = (await call(
          "get_orders",
          { status: "refunded", from: month(10).from, to: month(10).to },
          "I need all refunded orders dated in October 2025.",
        )) as OrdersOut;
        return `${out.count} orders were refunded in October 2025.`;
      },
    });
  }

  // t02: product with most refunded orders in a month (first month with a unique top)
  {
    const m = must(
      [10, 11, 9, 8, 12, 7].find((mm) =>
        uniqueMax(
          countBy(
            ds.orders.filter((o) => o.status === "refunded" && inRange(o, mm)),
            (o) => o.productId,
          ),
        ),
      ),
      "month with a unique most-refunded product",
    );
    const [pid, k] = must(
      uniqueMax(
        countBy(
          ds.orders.filter((o) => o.status === "refunded" && inRange(o, m)),
          (o) => o.productId,
        ),
      ),
      "top product",
    );
    const p = product(pid);
    tasks.push({
      id: "t02",
      question: `Which product had the most refunded orders in ${month(m).name} 2025, and how many?`,
      requiredActions: [
        `get refunded orders dated ${month(m).name} 2025`,
        "look up the top product's name",
      ],
      parts: [
        { kind: "text", label: "product", value: p.name },
        { kind: "number", label: "refunded orders", value: k },
      ],
      long: false,
      script: async (call) => {
        const out = (await call(
          "get_orders",
          { status: "refunded", from: month(m).from, to: month(m).to },
          `I need the refunded orders for ${month(m).name} 2025, then I will count them per product.`,
        )) as OrdersOut;
        const [topId, count] = must(uniqueMax(countBy(out.orders, (o) => o.productId)), "top");
        const prod = (await call(
          "get_product",
          { id: topId },
          `${topId} has the most refunds (${count}). I need its name.`,
        )) as Product;
        return `The ${prod.name} (${prod.id}) had the most refunded orders in ${month(m).name} 2025, with ${count} refunds.`;
      },
    });
  }

  // t03: total value of a user's delivered orders
  {
    const [uid] = must(
      topEntry(
        countBy(
          ds.orders.filter((o) => o.status === "delivered"),
          (o) => o.userId,
        ),
      ),
      "user with most delivered orders",
    );
    const total = sum(
      ds.orders.filter((o) => o.userId === uid && o.status === "delivered").map((o) => o.total),
    );
    tasks.push({
      id: "t03",
      question: `What is the total value of user ${uid}'s delivered orders?`,
      requiredActions: [`get delivered orders for ${uid}`, "sum the order totals"],
      parts: [{ kind: "number", label: "total", value: total }],
      long: false,
      script: async (call) => {
        const out = (await call(
          "get_orders",
          { userId: uid, status: "delivered" },
          `I need ${uid}'s delivered orders.`,
        )) as OrdersOut;
        const calc = (await call(
          "calculator",
          { expression: sumExpr(out.orders.map((o) => o.total)) },
          `Adding up the ${out.count} order totals.`,
        )) as { value: number };
        return `User ${uid} has ${out.count} delivered orders with a total value of ${money(calc.value)}.`;
      },
    });
  }

  // t04: gold users in the country with the most gold users
  {
    const gold = ds.users.filter((u) => u.tier === "gold");
    const [country, n] = must(
      topEntry(countBy(gold, (u) => u.country)),
      "country with most gold users",
    );
    tasks.push({
      id: "t04",
      question: `How many gold-tier customers are in ${country}?`,
      requiredActions: [`get gold-tier users in ${country}`],
      parts: [{ kind: "number", label: "gold users", value: n }],
      long: false,
      script: async (call) => {
        const out = (await call(
          "get_users",
          { country, tier: "gold" },
          `I need gold-tier users in ${country}.`,
        )) as UsersOut;
        return `There are ${out.count} gold-tier customers in ${country}.`;
      },
    });
  }

  // t05: country with the most users
  {
    const top = uniqueMax(countBy(ds.users, (u) => u.country));
    const [country, n] =
      top ??
      must(
        [...countBy(ds.users, (u) => u.country).entries()].toSorted((a, b) => b[1] - a[1])[0],
        "country",
      );
    tasks.push({
      id: "t05",
      question: top
        ? "Which country has the most customers, and how many customers are there?"
        : `How many customers are in ${country}?`,
      requiredActions: ["list all users and count them by country"],
      parts: top
        ? [
            { kind: "text", label: "country", value: country },
            { kind: "number", label: "customers", value: n },
          ]
        : [{ kind: "number", label: "customers", value: n }],
      long: false,
      script: async (call) => {
        const out = (await call(
          "get_users",
          {},
          "I need every user so I can count them by country.",
        )) as UsersOut;
        const counts = countBy(out.users, (u) => u.country);
        return top
          ? `${country} has the most customers: ${counts.get(country) ?? 0}.`
          : `${country} has ${counts.get(country) ?? 0} customers.`;
      },
    });
  }

  // t06: details of one order
  {
    const o = must(
      ds.orders.find((x) => x.id === "ORD-00042"),
      "ORD-00042",
    );
    const p = product(o.productId);
    tasks.push({
      id: "t06",
      question:
        "Which product was bought in order ORD-00042, what category is it, and what was the order total?",
      requiredActions: ["get order ORD-00042", "look up its product"],
      parts: [
        { kind: "text", label: "product", value: p.name },
        { kind: "text", label: "category", value: p.category },
        { kind: "number", label: "total", value: o.total },
      ],
      long: false,
      script: async (call) => {
        const out = (await call(
          "get_orders",
          { orderId: "ORD-00042" },
          "I need order ORD-00042.",
        )) as OrdersOut;
        const order = must(out.orders[0], "order");
        const prod = (await call(
          "get_product",
          { id: order.productId },
          `The order is for ${order.productId}; I need the product details.`,
        )) as Product;
        return `Order ORD-00042 was ${order.quantity} x ${prod.name} (category: ${prod.category}), with a total of ${money(order.total)}.`;
      },
    });
  }

  // t07: total refunded amount in November
  {
    const total = sum(
      ds.orders.filter((o) => o.status === "refunded" && inRange(o, 11)).map((o) => o.total),
    );
    tasks.push({
      id: "t07",
      question: "What was the total value of refunded orders in November 2025?",
      requiredActions: ["get refunded orders dated November 2025", "sum the order totals"],
      parts: [{ kind: "number", label: "total", value: total }],
      long: false,
      script: async (call) => {
        const out = (await call(
          "get_orders",
          { status: "refunded", from: month(11).from, to: month(11).to },
          "I need November's refunded orders.",
        )) as OrdersOut;
        const calc = (await call(
          "calculator",
          { expression: sumExpr(out.orders.map((o) => o.total)) },
          `Summing ${out.count} totals.`,
        )) as { value: number };
        return `${out.count} orders were refunded in November 2025, worth ${money(calc.value)} in total.`;
      },
    });
  }

  // t08: average order total of the user with the most orders
  {
    const [uid, n] = must(topEntry(countBy(ds.orders, (o) => o.userId)), "user with most orders");
    const avg = round2(sum(ds.orders.filter((o) => o.userId === uid).map((o) => o.total)) / n);
    tasks.push({
      id: "t08",
      question: `What is the average total of user ${uid}'s orders, across all statuses?`,
      requiredActions: [`get all orders for ${uid}`, "compute the average total"],
      parts: [{ kind: "number", label: "average", value: avg }],
      long: false,
      script: async (call) => {
        const out = (await call(
          "get_orders",
          { userId: uid },
          `I need all of ${uid}'s orders.`,
        )) as OrdersOut;
        const calc = (await call(
          "calculator",
          { expression: `(${sumExpr(out.orders.map((o) => o.total))}) / ${out.count}` },
          `Averaging ${out.count} order totals.`,
        )) as { value: number };
        return `User ${uid} placed ${out.count} orders with an average total of ${money(calc.value)}.`;
      },
    });
  }

  // t09 to t11: policy lookups (RAG)
  const policyTask = (
    id: string,
    question: string,
    query: string,
    part: AnswerPart,
    answer: string,
  ): Task => ({
    id,
    question,
    requiredActions: ["search the policies"],
    parts: [part],
    long: false,
    script: async (call) => {
      await call(
        "search_policies",
        { query },
        "This is a policy question, so I will search the policies.",
      );
      return answer;
    },
  });
  tasks.push(
    policyTask(
      "t09",
      "Within how many days of delivery can a standard customer request a refund?",
      "refund request window days after delivery",
      { kind: "number", label: "days", value: 30 },
      "A standard customer can request a refund within 30 days of delivery.",
    ),
    policyTask(
      "t10",
      "What restocking fee applies when opened electronics are returned?",
      "restocking fee opened electronics",
      { kind: "number", label: "percent", value: 15 },
      "Opened electronics are refunded minus a 15% restocking fee.",
    ),
    policyTask(
      "t11",
      "Above what order value is standard shipping free?",
      "free standard shipping order value",
      { kind: "number", label: "threshold", value: 75 },
      "Standard shipping is free on orders over $75.",
    ),
  );

  // t12: refund eligibility depends on loyalty tier
  {
    const requestDate = "2025-12-31";
    const order = must(
      ds.orders.find((o) => {
        if (o.status !== "delivered" || !o.deliveredDate) return false;
        const days = daysBetween(o.deliveredDate, requestDate);
        return user(o.userId).tier === "gold" && days > 30 && days <= 60;
      }),
      "delivered order of a gold user 31 to 60 days before the request",
    );
    const days = daysBetween(must(order.deliveredDate, "delivery date"), requestDate);
    tasks.push({
      id: "t12",
      question: `The customer who placed ${order.id} asked for a refund on ${requestDate}. Is the request inside their refund window?`,
      requiredActions: [
        `get order ${order.id}`,
        "look up the customer's loyalty tier",
        "look up the refund window for that tier",
      ],
      parts: [
        { kind: "text", label: "decision", value: "yes" },
        { kind: "number", label: "days since delivery", value: days },
        { kind: "number", label: "window", value: 60 },
      ],
      long: false,
      script: async (call) => {
        const out = (await call(
          "get_orders",
          { orderId: order.id },
          `I need the delivery date of ${order.id}.`,
        )) as OrdersOut;
        const o = must(out.orders[0], "order");
        const u = (await call(
          "get_users",
          { ids: [o.userId] },
          `The window may depend on ${o.userId}'s loyalty tier.`,
        )) as UsersOut;
        const tier = must(u.users[0], "user").tier;
        await call(
          "search_policies",
          { query: `refund window for ${tier} loyalty tier` },
          `${o.userId} is ${tier} tier. I need the refund window for that tier.`,
        );
        return `Yes. ${order.id} was delivered on ${o.deliveredDate}, ${days} days before the request on ${requestDate}. The customer is ${tier} tier, and gold members have a 60-day refund window, so the request is inside it.`;
      },
    });
  }

  // t13: find a ticket by description (RAG), then the order status
  {
    const ticket = must(
      ds.tickets.find((t) => t.id === "T017"),
      "ticket T017",
    );
    const o = must(
      ds.orders.find((x) => x.id === ticket.orderId),
      "T017's order",
    );
    tasks.push({
      id: "t13",
      question:
        "A customer wrote in because their blender's jug arrived cracked. Which order was it, and what is that order's status now?",
      requiredActions: ["search the support tickets", "get the order the ticket refers to"],
      parts: [
        { kind: "text", label: "order", value: o.id },
        { kind: "text", label: "status", value: o.status },
      ],
      long: false,
      script: async (call) => {
        const hits = (await call(
          "search_tickets",
          { query: "blender jug arrived cracked" },
          "I need the ticket about the cracked blender jug.",
        )) as SearchOut;
        const hit = must(hits.hits[0], "ticket hit");
        const out = (await call(
          "get_orders",
          { orderId: hit.orderId },
          `Ticket ${hit.ticketId} refers to ${hit.orderId}. I need its status.`,
        )) as OrdersOut;
        const found = must(out.orders[0], "order");
        return `Ticket ${hit.ticketId} is about order ${found.id}, which is currently ${found.status}.`;
      },
    });
  }

  // t14: top spender in December (delivered and shipped orders)
  {
    const dec = ds.orders.filter(
      (o) => inRange(o, 12) && (o.status === "delivered" || o.status === "shipped"),
    );
    const spend = new Map<string, number>();
    for (const o of dec) spend.set(o.userId, round2((spend.get(o.userId) ?? 0) + o.total));
    const [uid, amount] = must(uniqueMax(spend), "top December spender");
    const u = user(uid);
    tasks.push({
      id: "t14",
      question:
        "Which customer spent the most in December 2025, counting delivered and shipped orders, and how much?",
      requiredActions: [
        "get orders dated December 2025",
        "total them per customer, delivered and shipped only",
        "look up the top customer's name",
      ],
      parts: [
        { kind: "text", label: "customer", value: u.name },
        { kind: "number", label: "amount", value: amount },
      ],
      long: false,
      script: async (call) => {
        const out = (await call(
          "get_orders",
          { from: month(12).from, to: month(12).to },
          "I need every December order, then I will total delivered and shipped ones per customer.",
        )) as OrdersOut;
        const totals = new Map<string, number[]>();
        for (const o of out.orders.filter(
          (x) => x.status === "delivered" || x.status === "shipped",
        )) {
          totals.set(o.userId, [...(totals.get(o.userId) ?? []), o.total]);
        }
        const best = must(uniqueMax(new Map([...totals].map(([k, v]) => [k, sum(v)]))), "top")[0];
        const calc = (await call(
          "calculator",
          { expression: sumExpr(totals.get(best) ?? []) },
          `${best} looks highest; checking the sum of their orders.`,
        )) as { value: number };
        const users = (await call(
          "get_users",
          { ids: [best] },
          `I need ${best}'s name.`,
        )) as UsersOut;
        return `${must(users.users[0], "user").name} (${best}) spent the most in December 2025: ${money(calc.value)}.`;
      },
    });
  }

  // t15: warranty for an order's product
  {
    const o = must(
      ds.orders.find((x) => x.id === "ORD-00077"),
      "ORD-00077",
    );
    const p = product(o.productId);
    const months = p.category === "electronics" ? 12 : p.category === "kitchen" ? 24 : 6;
    tasks.push({
      id: "t15",
      question: "How long is the warranty on the product bought in order ORD-00077?",
      requiredActions: [
        "get order ORD-00077",
        "look up its product's category",
        "search the warranty policy",
      ],
      parts: [{ kind: "number", label: "months", value: months }],
      long: false,
      script: async (call) => {
        const out = (await call(
          "get_orders",
          { orderId: "ORD-00077" },
          "I need the product in ORD-00077.",
        )) as OrdersOut;
        const prod = (await call(
          "get_product",
          { id: must(out.orders[0], "order").productId },
          "The warranty depends on the product category.",
        )) as Product;
        await call(
          "search_policies",
          { query: `warranty length for ${prod.category} products` },
          `${prod.name} is ${prod.category}. Searching the warranty policy.`,
        );
        return `The ${prod.name} in ORD-00077 is ${prod.category}, which carries a ${months}-month warranty.`;
      },
    });
  }

  tasks.push(...buildLongTasks(ds));
  return tasks;
}

/** Week 10: tasks whose reference solution takes 20 or more steps. */
function buildLongTasks(ds: Dataset): Task[] {
  const ids = (from: number, to: number, prefix: string, width: number) =>
    Array.from(
      { length: to - from + 1 },
      (_, i) => `${prefix}${String(from + i).padStart(width, "0")}`,
    );
  const out: Task[] = [];

  // L1: highest refunded amount among 15 users
  {
    const users = ids(1, 15, "U", 3);
    const amounts = new Map(
      users.map((u) => [
        u,
        sum(ds.orders.filter((o) => o.userId === u && o.status === "refunded").map((o) => o.total)),
      ]),
    );
    const top = uniqueMax(amounts);
    if (top) {
      const u = must(
        ds.users.find((x) => x.id === top[0]),
        "user",
      );
      out.push({
        id: "t16",
        question:
          "Among users U001 to U015, who has the highest total value of refunded orders? Give their name, country and the amount.",
        requiredActions: [
          "get refunded orders for each of U001 to U015",
          "sum each user's refunds",
          "look up the top user",
        ],
        parts: [
          { kind: "text", label: "name", value: u.name },
          { kind: "text", label: "country", value: u.country },
          { kind: "number", label: "amount", value: top[1] },
        ],
        long: true,
        script: async (call) => {
          const totals = new Map<string, number>();
          for (const uid of users) {
            const res = (await call(
              "get_orders",
              { userId: uid, status: "refunded" },
              `Refunded orders for ${uid}.`,
            )) as OrdersOut;
            const calc = (await call(
              "calculator",
              { expression: sumExpr(res.orders.map((o) => o.total)) },
              `Total refunded for ${uid}.`,
            )) as { value: number };
            totals.set(uid, calc.value);
          }
          const [best, amount] = must(uniqueMax(totals), "top");
          const info = (await call(
            "get_users",
            { ids: [best] },
            `${best} is highest; I need their name and country.`,
          )) as UsersOut;
          const bu = must(info.users[0], "user");
          return `${bu.name} (${best}, ${bu.country}) has the highest refunded total among U001 to U015: ${money(amount)}.`;
        },
      });
    }
  }

  // L2: product with the highest delivered revenue among P01 to P10
  {
    const products = ids(1, 10, "P", 2);
    const revenue = new Map(
      products.map((p) => [
        p,
        sum(
          ds.orders
            .filter((o) => o.productId === p && o.status === "delivered")
            .map((o) => o.total),
        ),
      ]),
    );
    const top = uniqueMax(revenue);
    if (top) {
      const p = must(
        ds.products.find((x) => x.id === top[0]),
        "product",
      );
      out.push({
        id: "t17",
        question:
          "Among products P01 to P10, which has the highest revenue from delivered orders, and how much?",
        requiredActions: [
          "get delivered orders for each of P01 to P10",
          "sum each product's totals",
          "look up the product names",
        ],
        parts: [
          { kind: "text", label: "product", value: p.name },
          { kind: "number", label: "revenue", value: top[1] },
        ],
        long: true,
        script: async (call) => {
          const found = new Map<string, number>();
          const names = new Map<string, string>();
          for (const pid of products) {
            const prod = (await call("get_product", { id: pid }, `Name of ${pid}.`)) as Product;
            names.set(pid, prod.name);
            const res = (await call(
              "get_orders",
              { productId: pid, status: "delivered" },
              `Delivered orders for ${prod.name}.`,
            )) as OrdersOut;
            const calc = (await call(
              "calculator",
              { expression: sumExpr(res.orders.map((o) => o.total)) },
              `Revenue for ${prod.name}.`,
            )) as { value: number };
            found.set(pid, calc.value);
          }
          const [best, amount] = must(uniqueMax(found), "top");
          return `The ${names.get(best)} (${best}) has the highest delivered revenue among P01 to P10: ${money(amount)}.`;
        },
      });
    }
  }

  // L3: highest average order total among 10 users
  {
    const users = ids(21, 30, "U", 3);
    const avgs = new Map(
      users.flatMap((u) => {
        const os = ds.orders.filter((o) => o.userId === u);
        return os.length === 0
          ? []
          : [[u, round2(sum(os.map((o) => o.total)) / os.length)] as [string, number]];
      }),
    );
    const top = uniqueMax(avgs);
    if (top) {
      const u = must(
        ds.users.find((x) => x.id === top[0]),
        "user",
      );
      out.push({
        id: "t18",
        question:
          "Among users U021 to U030, who has the highest average order total, and what is it?",
        requiredActions: [
          "get orders for each of U021 to U030",
          "average each user's totals",
          "look up the top user",
        ],
        parts: [
          { kind: "text", label: "name", value: u.name },
          { kind: "number", label: "average", value: top[1] },
        ],
        long: true,
        script: async (call) => {
          const found = new Map<string, number>();
          for (const uid of users) {
            const res = (await call(
              "get_orders",
              { userId: uid },
              `Orders for ${uid}.`,
            )) as OrdersOut;
            if (res.count === 0) continue;
            const calc = (await call(
              "calculator",
              { expression: `(${sumExpr(res.orders.map((o) => o.total))}) / ${res.count}` },
              `Average for ${uid}.`,
            )) as { value: number };
            found.set(uid, calc.value);
          }
          const [best, avg] = must(uniqueMax(found), "top");
          const info = (await call(
            "get_users",
            { ids: [best] },
            `${best} is highest; I need their name.`,
          )) as UsersOut;
          return `${must(info.users[0], "user").name} (${best}) has the highest average order total among U021 to U030: ${money(avg)}.`;
        },
      });
    }
  }
  return out;
}

export type AnswerScore = { correct: boolean; parts: { label: string; ok: boolean }[] };

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ");

/** Every expected part must appear: numbers within a small tolerance, text case-insensitively. */
export function scoreAnswer(task: Task, answer: string): AnswerScore {
  const numbers = extractNumbers(answer);
  const parts = task.parts.map((p) => ({
    label: p.label,
    ok:
      p.kind === "number"
        ? numbers.some((n) => approxEqual(n, p.value))
        : norm(answer).includes(norm(p.value)),
  }));
  return { correct: parts.every((p) => p.ok), parts };
}
