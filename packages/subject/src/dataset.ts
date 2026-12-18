import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRng } from "@ta/core";

export type Product = { id: string; name: string; category: Category; price: number };
export type Tier = "bronze" | "silver" | "gold";
export type User = { id: string; name: string; country: string; tier: Tier; signupDate: string };
export type OrderStatus = "processing" | "shipped" | "delivered" | "refunded" | "cancelled";
export type Order = {
  id: string;
  userId: string;
  productId: string;
  quantity: number;
  unitPrice: number;
  total: number;
  status: OrderStatus;
  date: string;
  deliveredDate: string | null;
};
export type Ticket = {
  id: string;
  userId: string;
  orderId: string;
  category: string;
  status: "open" | "closed";
  createdAt: string;
  subject: string;
  body: string;
};
export type PolicyDoc = { id: string; title: string; text: string };
export type Dataset = {
  seed: number;
  products: Product[];
  users: User[];
  orders: Order[];
  tickets: Ticket[];
  policies: PolicyDoc[];
};

type Category = "electronics" | "kitchen" | "home" | "outdoor" | "toys";

const PRODUCTS: [string, Category, number][] = [
  ["Wireless Earbuds", "electronics", 79.99],
  ["Smart Speaker", "electronics", 129.0],
  ["USB-C Charger", "electronics", 24.5],
  ["Portable Monitor", "electronics", 189.99],
  ["Mechanical Keyboard", "electronics", 99.0],
  ["Blender", "kitchen", 64.95],
  ["Espresso Maker", "kitchen", 249.0],
  ["Chef Knife", "kitchen", 45.0],
  ["Cast Iron Pan", "kitchen", 38.75],
  ["Air Fryer", "kitchen", 119.99],
  ["Desk Lamp", "home", 32.0],
  ["Throw Blanket", "home", 27.5],
  ["Wall Clock", "home", 19.99],
  ["Storage Baskets", "home", 22.0],
  ["Camping Tent", "outdoor", 159.0],
  ["Hiking Backpack", "outdoor", 84.5],
  ["Water Bottle", "outdoor", 14.99],
  ["Building Blocks Set", "toys", 49.99],
  ["Puzzle 1000pc", "toys", 17.5],
  ["RC Car", "toys", 69.0],
];

const FIRST = [
  "Ada",
  "Bola",
  "Chidi",
  "Dana",
  "Emeka",
  "Fatima",
  "Grace",
  "Hassan",
  "Ifeoma",
  "Jonas",
  "Kemi",
  "Lars",
  "Maya",
  "Nadia",
  "Omar",
  "Priya",
  "Quinn",
  "Rosa",
  "Sanjay",
  "Tunde",
  "Uche",
  "Vera",
  "Wei",
  "Yusuf",
  "Zara",
];
const LAST = [
  "Okafor",
  "Schmidt",
  "Adeyemi",
  "Patel",
  "Brown",
  "Mensah",
  "Silva",
  "Kim",
  "Novak",
  "Diallo",
  "Weber",
  "Haddad",
  "Costa",
  "Nwosu",
  "Reyes",
];
const COUNTRIES = [
  "Nigeria",
  "Germany",
  "United Kingdom",
  "Canada",
  "Kenya",
  "United States",
  "India",
  "Brazil",
];

const TICKET_TEMPLATES: { category: string; subject: string; body: string }[] = [
  {
    category: "late delivery",
    subject: "Where is my {product}?",
    body: "My {product} from order {order} still has not arrived and the tracking page has not updated in days.",
  },
  {
    category: "wrong item",
    subject: "Received the wrong item",
    body: "I ordered a {product} (order {order}) but the box contained something else entirely.",
  },
  {
    category: "refund request",
    subject: "Refund request for {product}",
    body: "I would like to return the {product} from order {order}. It does not fit my needs.",
  },
  {
    category: "billing",
    subject: "Charged twice",
    body: "My card was charged twice for order {order} ({product}). Please reverse the duplicate charge.",
  },
  {
    category: "damaged item",
    subject: "{product} arrived damaged",
    body: "The packaging was crushed and the {product} from order {order} has a dent on the side.",
  },
];

export const POLICIES: PolicyDoc[] = [
  {
    id: "refund-policy",
    title: "Refund policy",
    text: [
      "Customers may request a refund within 30 days of the delivery date. Requests after 30 days are declined unless the customer's loyalty tier extends the window.",
      "Opened electronics are refunded minus a 15% restocking fee. Unopened items of any category are refunded in full.",
      "Approved refunds are paid to the original payment method within 5 business days.",
      "Items sold as final sale cannot be refunded.",
    ].join("\n\n"),
  },
  {
    id: "shipping-policy",
    title: "Shipping policy",
    text: [
      "Standard shipping is free on orders over $75. Below that, standard shipping costs $6.50.",
      "Standard delivery takes 3 to 7 business days. Express delivery takes 1 to 2 business days and costs $15.",
      "We ship to Nigeria, Germany, the United Kingdom, Canada, Kenya, the United States, India and Brazil.",
    ].join("\n\n"),
  },
  {
    id: "warranty-policy",
    title: "Warranty policy",
    text: [
      "Electronics carry a 12-month limited warranty from the delivery date.",
      "Kitchen appliances carry a 24-month warranty. Home, outdoor and toy products carry a 6-month warranty.",
      "The warranty covers manufacturing defects, not accidental damage.",
    ].join("\n\n"),
  },
  {
    id: "escalation-policy",
    title: "Support escalation policy",
    text: [
      "Support tickets that stay open for more than 72 hours are escalated to tier-2 support.",
      "Refund requests above $500 need approval from a support manager before they are paid.",
      "Tickets reporting damaged items must include a photo before a replacement is sent.",
    ].join("\n\n"),
  },
  {
    id: "loyalty-policy",
    title: "Loyalty tiers",
    text: [
      "Bronze members receive standard benefits.",
      "Silver members receive free express shipping on orders over $50.",
      "Gold members receive free express shipping on every order and an extended refund window of 60 days from delivery.",
    ].join("\n\n"),
  },
  {
    id: "data-retention-policy",
    title: "Data retention policy",
    text: [
      "Order records are kept for seven years for accounting purposes.",
      "Support ticket transcripts are deleted 24 months after the ticket is closed.",
    ].join("\n\n"),
  },
];

const pad = (n: number, width: number) => String(n).padStart(width, "0");

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  const ms = Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Seeded and fully deterministic: the same seed always gives the same company. */
export function generateDataset(seed = 42): Dataset {
  const rng = createRng(seed);

  const products: Product[] = PRODUCTS.map(([name, category, price], i) => ({
    id: `P${pad(i + 1, 2)}`,
    name,
    category,
    price,
  }));

  const users: User[] = Array.from({ length: 50 }, (_, i) => ({
    id: `U${pad(i + 1, 3)}`,
    name: `${rng.pick(FIRST)} ${rng.pick(LAST)}`,
    country: rng.pick(COUNTRIES),
    tier: rng.pick<Tier>(["bronze", "bronze", "bronze", "silver", "silver", "gold"]),
    signupDate: addDays("2023-01-01", rng.int(0, 900)),
  }));

  const statuses: OrderStatus[] = [
    ...Array<OrderStatus>(11).fill("delivered"),
    ...Array<OrderStatus>(3).fill("shipped"),
    ...Array<OrderStatus>(3).fill("refunded"),
    ...Array<OrderStatus>(2).fill("cancelled"),
    "processing",
  ];

  const orders: Order[] = Array.from({ length: 200 }, (_, i) => {
    const product = rng.pick(products);
    const quantity = rng.int(1, 3);
    const date = addDays("2025-07-01", rng.int(0, 183));
    const status = rng.pick(statuses);
    const delivered = status === "delivered" || status === "refunded";
    return {
      id: `ORD-${pad(i + 1, 5)}`,
      userId: rng.pick(users).id,
      productId: product.id,
      quantity,
      unitPrice: product.price,
      total: round2(quantity * product.price),
      status,
      date,
      deliveredDate: delivered ? addDays(date, rng.int(2, 7)) : null,
    };
  });

  const productName = (id: string) => products.find((p) => p.id === id)?.name ?? id;
  const tickets: Ticket[] = Array.from({ length: 40 }, (_, i) => {
    const order = rng.pick(orders);
    const tpl = rng.pick(TICKET_TEMPLATES);
    const fill = (s: string) =>
      s.replaceAll("{product}", productName(order.productId)).replaceAll("{order}", order.id);
    return {
      id: `T${pad(i + 1, 3)}`,
      userId: order.userId,
      orderId: order.id,
      category: tpl.category,
      status: rng.next() < 0.6 ? "closed" : "open",
      createdAt: addDays(order.date, rng.int(1, 20)),
      subject: fill(tpl.subject),
      body: fill(tpl.body),
    };
  });

  // One distinctive ticket the week-7 RAG task must find.
  const blenderOrder = orders.find((o) => o.productId === "P06" && o.deliveredDate !== null);
  if (blenderOrder) {
    tickets[16] = {
      id: "T017",
      userId: blenderOrder.userId,
      orderId: blenderOrder.id,
      category: "damaged item",
      status: "open",
      createdAt: addDays(blenderOrder.deliveredDate ?? blenderOrder.date, 1),
      subject: "Blender jug cracked on arrival",
      body: `The glass jug of my blender arrived with a long crack down one side. Order ${blenderOrder.id}. I have photos of the box.`,
    };
  }

  return { seed, products, users, orders, tickets, policies: POLICIES };
}

let cached: Dataset | null = null;

/** The default dataset (seed 42), generated once per process. */
export function defaultDataset(): Dataset {
  cached ??= generateDataset(42);
  return cached;
}

/** Write the dataset as JSON plus the policy docs as markdown, for inspection. */
export function writeDataset(ds: Dataset, dir: string): void {
  mkdirSync(join(dir, "policies"), { recursive: true });
  for (const key of ["products", "users", "orders", "tickets"] as const) {
    writeFileSync(join(dir, `${key}.json`), `${JSON.stringify(ds[key], null, 2)}\n`);
  }
  for (const p of ds.policies) {
    writeFileSync(join(dir, "policies", `${p.id}.md`), `# ${p.title}\n\n${p.text}\n`);
  }
}
