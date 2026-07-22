import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTranscript, TranscriptNormalizer } from "../src/parser.js";

function line(value: unknown): string {
  return JSON.stringify(value);
}

test("normalizes native execution and ignores messages and reasoning", () => {
  const normalizer = new TranscriptNormalizer();
  const records = [
    { type: "session_meta", payload: { id: "session-1", cwd: "/repo" } },
    { type: "response_item", payload: { type: "reasoning", text: "private thought" } },
    { type: "response_item", payload: { type: "message", role: "assistant", content: "chat prose" } },
    {
      timestamp: "2026-01-01T00:00:00.000Z",
      type: "response_item",
      payload: { type: "function_call", name: "exec_command", call_id: "call-1", arguments: JSON.stringify({ cmd: "npm test", workdir: "/repo/app" }) },
    },
    {
      timestamp: "2026-01-01T00:00:01.250Z",
      type: "response_item",
      payload: { type: "function_call_output", call_id: "call-1", output: "tests passed\n" },
    },
  ];
  const updates = records.flatMap((record) => normalizer.processLine(line(record)));
  assert.deepEqual(updates.map((update) => update.type), ["start", "finish"]);
  const run = normalizer.completedRuns()[0];
  assert.equal(run?.command, "npm test");
  assert.equal(run?.cwd, "/repo/app");
  assert.equal(run?.output, "tests passed\n");
  assert.equal(run?.durationMs, 1_250);
  assert.doesNotMatch(JSON.stringify(run), /private thought|chat prose/);
});

test("splits code-mode parallel result blocks", () => {
  const source = `const results = await Promise.all([
    tools.exec_command({cmd:"npm test",workdir:"/repo"}),
    tools.exec_command({cmd:"npm run lint",workdir:"/repo"})
  ]);`;
  const transcript = [
    line({ type: "session_meta", payload: { id: "session-2", cwd: "/repo" } }),
    line({ timestamp: "2026-01-01T00:00:00Z", type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "custom-1", input: source } }),
    line({ timestamp: "2026-01-01T00:00:02Z", type: "response_item", payload: {
      type: "custom_tool_call_output",
      call_id: "custom-1",
      output: [{ type: "input_text", text: "Script completed\nWall time 2 seconds\nOutput:\n" }, { type: "input_text", text: "---RESULT 1---\npass\n---RESULT 2---\nclean\n" }],
    } }),
  ].join("\n") + "\n";
  const { normalizer } = parseTranscript(transcript);
  const runs = normalizer.completedRuns();
  assert.equal(runs.length, 2);
  assert.equal(runs[0]?.output, "pass");
  assert.equal(runs[1]?.output, "clean");
  assert.equal(runs[0]?.durationMs, 2_000);
});

test("labels output that Codex recorded only as a combined group", () => {
  const normalizer = new TranscriptNormalizer();
  normalizer.processLine(line({ type: "session_meta", payload: { id: "s", cwd: "/repo" } }));
  normalizer.processLine(line({ type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "c", input: "tools.exec_command({cmd:'one'}); tools.exec_command({cmd:'two'});" } }));
  normalizer.processLine(line({ type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c", output: "combined" } }));
  const runs = normalizer.completedRuns();
  assert.match(runs[0]?.output ?? "", /combined output for 2 commands/);
  assert.match(runs[1]?.output ?? "", /combined group/);
});

test("leaves incomplete final JSONL lines for the follower", () => {
  const complete = `${line({ type: "session_meta", payload: { id: "s", cwd: "/repo" } })}\n`;
  const partial = '{"type":"response_item"';
  const result = parseTranscript(complete + partial);
  assert.equal(result.completeByteLength, Buffer.byteLength(complete));
  assert.equal(result.normalizer.completedRuns().length, 0);
});
