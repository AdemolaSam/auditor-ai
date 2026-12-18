/**
 * Gold set for claim extraction (weeks 2 and 5). Each answer is split into the
 * atomic claims a good planner should find; `keys` are the values a predicted
 * claim must contain to count as covering that gold claim. Review and correct
 * these by hand: they are the ground truth for both experiments.
 */
export type GoldClaim = { text: string; keys: string[] };
export type ClaimItem = { id: string; answer: string; gold: GoldClaim[] };

export const CLAIM_SET: ClaimItem[] = [
  {
    id: "a01",
    answer: "14 orders were refunded in October 2025, worth $1,287.40 in total.",
    gold: [
      { text: "14 orders were refunded in October 2025", keys: ["14", "refunded"] },
      { text: "the refunds were worth $1,287.40", keys: ["1287.40"] },
    ],
  },
  {
    id: "a02",
    answer: "The Air Fryer (P10) had the most refunded orders in November 2025, with 4 refunds.",
    gold: [
      { text: "the Air Fryer had the most refunded orders in November 2025", keys: ["air fryer"] },
      { text: "it had 4 refunds", keys: ["4"] },
    ],
  },
  {
    id: "a03",
    answer: "User U012 has 6 delivered orders with a total value of $712.85.",
    gold: [
      { text: "U012 has 6 delivered orders", keys: ["6", "delivered"] },
      { text: "their total value is $712.85", keys: ["712.85"] },
    ],
  },
  {
    id: "a04",
    answer: "There are 3 gold-tier customers in Kenya.",
    gold: [{ text: "3 gold-tier customers are in Kenya", keys: ["3", "kenya"] }],
  },
  {
    id: "a05",
    answer:
      "Order ORD-00042 was 2 x Chef Knife (category: kitchen), with a total of $90.00. It was delivered on 2025-09-14.",
    gold: [
      { text: "ORD-00042 contained 2 x Chef Knife", keys: ["2", "chef knife"] },
      { text: "the product is in the kitchen category", keys: ["kitchen"] },
      { text: "the order total was $90.00", keys: ["90"] },
      { text: "it was delivered on 2025-09-14", keys: ["2025-09-14"] },
    ],
  },
  {
    id: "a06",
    answer:
      "A standard customer can request a refund within 30 days of delivery; gold members get 60 days.",
    gold: [
      { text: "standard customers have a 30-day refund window", keys: ["30"] },
      { text: "gold members have a 60-day refund window", keys: ["60", "gold"] },
    ],
  },
  {
    id: "a07",
    answer:
      "Yes. ORD-00117 was delivered on 2025-11-08, 53 days before the request. The customer is gold tier, so the 60-day window applies and the refund is allowed.",
    gold: [
      { text: "the refund is allowed", keys: ["allowed"] },
      { text: "ORD-00117 was delivered on 2025-11-08", keys: ["2025-11-08"] },
      { text: "the request came 53 days after delivery", keys: ["53"] },
      { text: "the customer is gold tier", keys: ["gold"] },
      { text: "the 60-day window applies", keys: ["60"] },
    ],
  },
  {
    id: "a08",
    answer:
      "Ticket T017 is about order ORD-00063, which is currently delivered. The customer reported a cracked blender jug.",
    gold: [
      { text: "T017 is about ORD-00063", keys: ["t017", "ord-00063"] },
      { text: "ORD-00063 is delivered", keys: ["delivered"] },
      { text: "the customer reported a cracked blender jug", keys: ["cracked"] },
    ],
  },
  {
    id: "a09",
    answer: "Rosa Mensah (U031) spent the most in December 2025: $1,045.97 across 5 orders.",
    gold: [
      { text: "Rosa Mensah spent the most in December 2025", keys: ["rosa mensah"] },
      { text: "she spent $1,045.97", keys: ["1045.97"] },
      { text: "across 5 orders", keys: ["5"] },
    ],
  },
  {
    id: "a10",
    answer: "Germany has the most customers (9), followed by Nigeria with 8.",
    gold: [
      { text: "Germany has the most customers, 9", keys: ["germany", "9"] },
      { text: "Nigeria has 8 customers", keys: ["nigeria", "8"] },
    ],
  },
  {
    id: "a11",
    answer: "Standard shipping is free on orders over $75; otherwise it costs $6.50.",
    gold: [
      { text: "standard shipping is free over $75", keys: ["75"] },
      { text: "otherwise shipping costs $6.50", keys: ["6.50"] },
    ],
  },
  {
    id: "a12",
    answer:
      "The Espresso Maker in ORD-00077 is a kitchen appliance, so it carries a 24-month warranty. It cost $249.00.",
    gold: [
      { text: "ORD-00077 is an Espresso Maker", keys: ["espresso maker"] },
      { text: "it is a kitchen appliance", keys: ["kitchen"] },
      { text: "it has a 24-month warranty", keys: ["24"] },
      { text: "it cost $249.00", keys: ["249"] },
    ],
  },
];
