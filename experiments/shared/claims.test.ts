import { describe, expect, it } from "vitest";
import { CLAIM_SET } from "./claim-set.ts";
import { parseClaims, scoreClaims } from "./claims.ts";

describe("claim scoring", () => {
  it("parses JSON and bullet replies", () => {
    expect(parseClaims('{"claims":["a",{"text":"b"}]}', "json")).toEqual(["a", "b"]);
    expect(parseClaims("Claims:\n- one\n2. two", "list")).toEqual(["one", "two"]);
    expect(parseClaims("nothing", "list")).toBeNull();
  });

  it("gives a perfect score to the gold claims themselves", () => {
    for (const item of CLAIM_SET) {
      expect(
        scoreClaims(
          item.gold.map((g) => g.text),
          item.gold,
        ).recall,
        item.id,
      ).toBe(1);
    }
    const a01 = CLAIM_SET[0]!;
    const s = scoreClaims(
      ["14 orders were refunded in October 2025", "they were worth $1,287.40"],
      a01.gold,
    );
    expect(s).toMatchObject({ recall: 1, precision: 1, f1: 1 });
  });

  it("penalises missing and invented claims", () => {
    const a01 = CLAIM_SET[0]!;
    expect(scoreClaims(["14 orders were refunded"], a01.gold).recall).toBe(0.5);
    expect(
      scoreClaims(["14 orders were refunded", "1287.40 total", "it rained"], a01.gold).precision,
    ).toBeCloseTo(2 / 3);
  });
});
