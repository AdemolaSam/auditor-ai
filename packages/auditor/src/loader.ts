import { readFileSync } from "node:fs";
import { Trace } from "@ta/core";

/** Turns some on-disk format into our Trace. Add OpenTelemetry or Garden adapters here. */
export type TraceAdapter = (raw: unknown) => Trace;

const adapters = new Map<string, TraceAdapter>([["native", (raw) => Trace.parse(raw)]]);

export class TraceLoadError extends Error {
  readonly code = "TRACE_LOAD_FAILED";
}

export function registerTraceAdapter(format: string, adapter: TraceAdapter): void {
  adapters.set(format, adapter);
}

export function parseTrace(raw: unknown, format = "native"): Trace {
  const adapter = adapters.get(format);
  if (!adapter) throw new TraceLoadError(`unknown trace format "${format}"`);
  try {
    return adapter(raw);
  } catch (err) {
    throw new TraceLoadError(
      `trace does not match the ${format} format: ${(err as Error).message}`,
      {
        cause: err,
      },
    );
  }
}

export function loadTrace(path: string, format = "native"): Trace {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new TraceLoadError(`cannot read ${path}: ${(err as Error).message}`, { cause: err });
  }
  return parseTrace(raw, format);
}
