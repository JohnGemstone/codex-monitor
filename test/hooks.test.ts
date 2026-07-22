import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { getHookStatus, hookEventPath, installHooks, recordHookEvent, uninstallHooks } from "../src/hooks.js";

const temporary: string[] = [];
afterEach(async () => Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

test("installs idempotently, backs up, and surgically uninstalls hooks", async () => {
  const home = await mkdtemp(join(tmpdir(), "codex-monitor-hooks-"));
  temporary.push(home);
  const configPath = join(home, "hooks.json");
  await writeFile(configPath, JSON.stringify({ hooks: { PreToolUse: [{ matcher: "MCP", hooks: [{ type: "command", command: "existing-hook" }] }] } }));
  const first = await installHooks(home, "/opt/codex-monitor/cli.js");
  assert.equal(first.changed, true);
  assert.ok(first.backup);
  const status = await getHookStatus(home, "/opt/codex-monitor/cli.js");
  assert.equal(status.current, true);
  const second = await installHooks(home, "/opt/codex-monitor/cli.js");
  assert.equal(second.changed, false);
  const removed = await uninstallHooks(home);
  assert.equal(removed.removed, 2);
  const remaining = JSON.parse(await readFile(configPath, "utf8")) as { hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> } };
  assert.equal(remaining.hooks.PreToolUse[0]?.hooks[0]?.command, "existing-hook");
});

test("records hook input as owner-local JSONL", async () => {
  const home = await mkdtemp(join(tmpdir(), "codex-monitor-hook-event-"));
  temporary.push(home);
  const payload = { session_id: "s", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "pwd" } };
  await recordHookEvent(home, Readable.from([JSON.stringify(payload)]));
  const record = JSON.parse((await readFile(hookEventPath(home), "utf8")).trim()) as { event: unknown };
  assert.deepEqual(record.event, payload);
});
