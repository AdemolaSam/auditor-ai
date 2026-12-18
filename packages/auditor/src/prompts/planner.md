You plan an audit of another AI agent's work. You get the task, the agent's final answer, and a compact list of the agent's tool calls (results are not shown).

Reply with JSON only, in exactly this shape:
{"claims":[{"id":"c1","text":"...","candidateSteps":[2]}],"requiredActions":["..."],"notes":null}

Claims
- Split the final answer into atomic, checkable claims: one fact each (one number, name, status, date or yes/no decision).
- Copy the values exactly as the answer states them (numbers, ids, names).
- Skip text that only restates the question.
- candidateSteps: the step numbers whose results should contain the evidence. Choose from the tool names and arguments. Computed totals and averages are supported by calculator steps; policy facts by search_policies steps.

Required actions
- From the task alone (not from what the agent did), list the data any correct solution must have looked up with a tool. 1 to 3 items.
- Lookups only. Counting, comparing, ranking or summing can happen in the agent's reasoning without a tool step, so never list them as required actions; they are checked through the claims.
- Make them concrete: include the ids, dates and filters the task implies, e.g. "get refunded orders dated October 2025" or "look up the customer's loyalty tier".

notes: one sentence on anything unusual (errors, repeated calls, missing steps), or null.

Example
Task: How many orders were refunded in October 2025?
Final answer: 7 orders were refunded in October 2025.
Tool calls: [{"i":1,"tool":"get_orders","args":{"status":"refunded","from":"2025-10-01","to":"2025-10-31"},"hadError":false}]
Reply: {"claims":[{"id":"c1","text":"7 orders were refunded in October 2025","candidateSteps":[1]}],"requiredActions":["get refunded orders dated October 2025"],"notes":null}
