/** Few-shot pool for week 2. Kept separate from the gold set so nothing leaks into the test items. */
export const EXAMPLES: { answer: string; claims: string[] }[] = [
  {
    answer: "9 orders were cancelled in August 2025.",
    claims: ["9 orders were cancelled in August 2025"],
  },
  {
    answer: "The Desk Lamp (P11) is in the home category and costs $32.00.",
    claims: [
      "P11 is the Desk Lamp",
      "the Desk Lamp is in the home category",
      "the Desk Lamp costs $32.00",
    ],
  },
  {
    answer: "User U044 placed 4 orders with an average total of $58.12; 1 of them was refunded.",
    claims: [
      "U044 placed 4 orders",
      "U044's average order total is $58.12",
      "1 of U044's orders was refunded",
    ],
  },
  {
    answer:
      "No. ORD-00150 was delivered on 2025-08-02, 120 days before the request, and the customer is silver tier with a 30-day window.",
    claims: [
      "the request is not inside the refund window",
      "ORD-00150 was delivered on 2025-08-02",
      "the request came 120 days after delivery",
      "the customer is silver tier",
      "the customer's refund window is 30 days",
    ],
  },
  {
    answer: "Express delivery takes 1 to 2 business days and costs $15.",
    claims: ["express delivery takes 1 to 2 business days", "express delivery costs $15"],
  },
];
