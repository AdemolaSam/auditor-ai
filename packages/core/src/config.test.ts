import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config.ts";

describe("loadConfig", () => {
  it("uses local Ollama defaults when env is empty", () => {
    const config = loadConfig({});
    expect(config.LLM_BASE_URL).toBe("http://localhost:11434/v1");
    expect(config.AUDITOR_MODEL).toBe("qwen3:8b");
    expect(config.MAX_EXECUTOR_STEPS).toBe(40);
    expect(config.EMBEDDING_MODEL).toBe("local-hash");
    expect(config.MODEL_PRICES_JSON).toEqual({});
  });

  it("coerces numeric strings and parses the price table", () => {
    const config = loadConfig({
      MAX_EXECUTOR_STEPS: "10",
      MODEL_PRICES_JSON: '{"m":{"inputPerMTok":1,"outputPerMTok":2}}',
    });
    expect(config.MAX_EXECUTOR_STEPS).toBe(10);
    expect(config.MODEL_PRICES_JSON.m?.outputPerMTok).toBe(2);
  });

  it("throws ConfigError on bad values", () => {
    expect(() => loadConfig({ MAX_EXECUTOR_STEPS: "-1" })).toThrow(ConfigError);
    expect(() => loadConfig({ LLM_BASE_URL: "not a url" })).toThrow(ConfigError);
    expect(() => loadConfig({ MODEL_PRICES_JSON: "{oops" })).toThrow(ConfigError);
  });
});
