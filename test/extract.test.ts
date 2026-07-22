import assert from "node:assert/strict";
import { test } from "node:test";
import { extractInvocations } from "../src/extract.js";

test("extracts parallel exec commands and static bindings without evaluation", () => {
  delete (globalThis as Record<string, unknown>).codexMonitorWasEvaluated;
  const source = `
    globalThis.codexMonitorWasEvaluated = true;
    const cwd = "/tmp/project";
    const calls = await Promise.all([
      tools.exec_command({ cmd: "npm test", workdir: cwd }),
      tools.exec_command({ cmd: \`git status\`, workdir: "/tmp/other" })
    ]);
  `;
  const calls = extractInvocations(source);
  assert.equal((globalThis as Record<string, unknown>).codexMonitorWasEvaluated, undefined);
  assert.deepEqual(calls.map(({ command, cwd }) => ({ command, cwd })), [
    { command: "npm test", cwd: "/tmp/project" },
    { command: "git status", cwd: "/tmp/other" },
  ]);
});

test("extracts terminal input and reports dynamic commands as unresolved", () => {
  const calls = extractInvocations(`
    tools.write_stdin({ session_id: 42, chars: "y\\n" });
    tools.exec_command({ cmd: makeCommand() });
  `);
  assert.equal(calls[0]?.tool, "write_stdin");
  assert.equal(calls[0]?.sessionId, "42");
  assert.equal(calls[0]?.input, "y\n");
  assert.equal(calls[1]?.command, null);
  assert.match(calls[1]?.unresolvedSource ?? "", /exec_command/);
});

test("malformed wrapper source is returned without guessing", () => {
  const calls = extractInvocations("tools.exec_command({ cmd:");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.command, null);
  assert.equal(calls[0]?.unresolvedSource, "tools.exec_command({ cmd:");
});
