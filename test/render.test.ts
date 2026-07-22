import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

function render(output: string): string {
  const script = `
    import { Renderer } from "./src/render.ts";
    const renderer = new Renderer({ json: false, redact: false });
    renderer.history({
      id: "run", callId: "call", index: 0, sessionId: "session",
      sourceTool: "exec", kind: "command", command: "npm test",
      cwd: "/repo", startedAt: "2026-01-01T00:00:00Z",
      completedAt: "2026-01-01T00:00:01Z", durationMs: 1000,
      status: "completed", exitCode: 0, output: ${JSON.stringify(output)},
      unresolved: false, groupSize: 1
    });
  `;
  const environment = { ...process.env, FORCE_COLOR: "1", TERM: "xterm-256color" };
  delete environment.NO_COLOR;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: environment,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test("uses distinct colours for commands and terminal responses", () => {
  const output = render("tests passed\n");
  assert.match(output, /\u001b\[36m(?:\u001b\[1m)?npm test/);
  assert.match(output, /\u001b\[32mresponse/);
  assert.match(output, /\u001b\[32mtests passed/);
});

test("preserves ANSI colours already present in terminal output", () => {
  const terminalOutput = "\u001b[31merror from tool\u001b[39m\n";
  const output = render(terminalOutput);
  assert.ok(output.includes(terminalOutput));
});
