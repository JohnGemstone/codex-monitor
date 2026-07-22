import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { discoverTasks, selectTaskByQuery } from "../src/discovery.js";

const temporary: string[] = [];
afterEach(async () => Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

async function fixtureHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "codex-monitor-discovery-"));
  temporary.push(home);
  await mkdir(join(home, "sessions", "2026", "01", "02"), { recursive: true });
  await mkdir(join(home, "archived_sessions"), { recursive: true });
  await writeFile(join(home, "session_index.jsonl"), [
    JSON.stringify({ id: "11111111-1111-1111-1111-111111111111", thread_name: "First task", updated_at: "2026-01-01T00:00:00Z" }),
    JSON.stringify({ id: "22222222-2222-2222-2222-222222222222", thread_name: "Second task", updated_at: "2026-01-02T00:00:00Z" }),
  ].join("\n") + "\n");
  await writeFile(join(home, "sessions", "2026", "01", "02", "rollout-22222222-2222-2222-2222-222222222222.jsonl"), `${JSON.stringify({ type: "session_meta", payload: { id: "22222222-2222-2222-2222-222222222222", cwd: "/two", source: "vscode" } })}\n`);
  await writeFile(join(home, "archived_sessions", "rollout-11111111-1111-1111-1111-111111111111.jsonl"), `${JSON.stringify({ type: "session_meta", payload: { id: "11111111-1111-1111-1111-111111111111", cwd: "/one", source: "cli" } })}\n`);
  return home;
}

test("discovers active and archived tasks and supports prefixes", async () => {
  const home = await fixtureHome();
  const tasks = await discoverTasks(home);
  assert.equal(tasks.length, 2);
  assert.equal(tasks.some((task) => task.archived), true);
  assert.equal(selectTaskByQuery(tasks, "22222222").title, "Second task");
  assert.equal(selectTaskByQuery(tasks, "First").cwd, "/one");
  assert.throws(() => selectTaskByQuery(tasks, "missing"), /No Codex task/);
});
