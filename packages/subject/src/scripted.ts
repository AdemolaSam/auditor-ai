import type { Registry, Trace } from "@ta/core";
import type { Task } from "./tasks.ts";
import type { TraceWriter } from "./trace-writer.ts";

export class ScriptError extends Error {
  readonly code = "SCRIPT_TOOL_FAILED";
}

/**
 * Run a task's reference script through the real tools and record it as a trace.
 * Clean traces for the eval come from here, so they do not depend on a model.
 */
export async function runScriptedSubject(
  task: Task,
  registry: Registry,
  writer: TraceWriter,
): Promise<Trace> {
  writer.start(task.question);
  const answer = await task.script(async (tool, args, thought) => {
    const out = await registry.dispatch(tool, args);
    if (!out.ok) throw new ScriptError(`${task.id}: ${tool} failed: ${out.error}`);
    writer.logStep({ thought, tool, args: out.args, result: out.text, error: null });
    return out.output;
  });
  return writer.finish(answer, { taskId: task.id, subject: "scripted" });
}
