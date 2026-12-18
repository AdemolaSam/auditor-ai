import { describe, expect, it } from "vitest";
import { createFakeLlm } from "@ta/core";
import { ProbeFile, probePrompts, renderMarkdown, showPiece, tokenise } from "./lib.ts";

describe("tokenise", () => {
  it("splits text into pieces that join back to the original", () => {
    const t = tokenise("o200k_base", "Refund for ORD-00123 was $1,234.50");
    expect(t.count).toBe(t.pieces.length);
    expect(t.pieces.join("")).toBe("Refund for ORD-00123 was $1,234.50");
  });

  it("round-trips under both encodings", () => {
    const text = "2025-10-31T23:59:59Z";
    const a = tokenise("o200k_base", text);
    const b = tokenise("cl100k_base", text);
    expect(a.pieces.join("")).toBe(b.pieces.join(""));
  });
});

describe("showPiece", () => {
  it("makes whitespace and pipes visible", () => {
    expect(showPiece(" a|\n")).toBe("\u00b7a\\|\\n");
  });
});

const file = ProbeFile.parse({
  strings: [{ id: "s1", text: "1,234" }],
  prompts: [{ id: "p1", text: "How many?", prediction: "2" }],
});

describe("probePrompts", () => {
  it("converts logprobs to probabilities", async () => {
    const llm = createFakeLlm([
      {
        content: "2",
        logprobs: [
          {
            token: "2",
            logprob: Math.log(0.8),
            top: [
              { token: "2", logprob: Math.log(0.8) },
              { token: "3", logprob: Math.log(0.1) },
            ],
          },
        ],
      },
    ]);
    const [probe] = await probePrompts(llm, file);
    expect(probe?.positions?.[0]?.prob).toBeCloseTo(0.8);
    expect(probe?.positions?.[0]?.top[1]?.token).toBe("3");
    expect(llm.calls[0]?.topLogprobs).toBe(5);
    expect(llm.calls[0]?.maxTokens).toBe(1);
  });

  it("records missing logprobs and errors instead of throwing", async () => {
    const llm = createFakeLlm([{ content: "2" }]);
    const [noLogprobs] = await probePrompts(llm, file);
    expect(noLogprobs?.positions).toBeNull();
    expect(noLogprobs?.error).toBeNull();

    const failing = createFakeLlm([new Error("down")]);
    const [failed] = await probePrompts(failing, file);
    expect(failed?.error).toContain("down");
  });
});

describe("renderMarkdown", () => {
  it("renders both sections", async () => {
    const llm = createFakeLlm([{ content: "2" }]);
    const md = renderMarkdown({
      ranAt: "2026-12-18T00:00:00Z",
      strings: [
        {
          id: "s1",
          group: "numbers",
          text: "1,234",
          prediction: null,
          tokenisations: [tokenise("o200k_base", "1,234")],
        },
      ],
      prompts: await probePrompts(llm, file),
    });
    expect(md).toContain("## Tokenisation");
    expect(md).toContain("o200k_base count");
    expect(md).toContain("returned no logprobs");
  });
});
