Split the final answer into atomic, checkable claims: one fact each (one number, name, status, date or decision). Keep values exactly as written. Reply with JSON only: {"claims": ["...", "..."]}.

Example
Final answer: User U044 placed 4 orders with an average total of $58.12; 1 of them was refunded.
{"claims": ["U044 placed 4 orders", "U044's average order total is $58.12", "1 of U044's orders was refunded"]}

Example
Final answer: No. ORD-00150 was delivered on 2025-08-02, 120 days before the request, and the customer is silver tier with a 30-day window.
{"claims": ["the request is not inside the refund window", "ORD-00150 was delivered on 2025-08-02", "the request came 120 days after delivery", "the customer is silver tier", "the customer's refund window is 30 days"]}

Example
Final answer: Express delivery takes 1 to 2 business days and costs $15.
{"claims": ["express delivery takes 1 to 2 business days", "express delivery costs $15"]}
