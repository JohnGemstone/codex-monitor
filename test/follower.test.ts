import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { createFollowState, pollTargetOnce } from "../src/follower.js";

const temporary: string[] = [];
afterEach(async () => Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

test("follows appended complete lines while retaining partial lines", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-monitor-follower-"));
  temporary.push(directory);
  const path = join(directory, "events.jsonl");
  await writeFile(path, "one\npar");
  const lines: string[] = [];
  const notices: string[] = [];
  const state = createFollowState({ path, offset: 0, onLine: (line) => lines.push(line), onNotice: (notice) => notices.push(notice) });
  await pollTargetOnce(state);
  assert.deepEqual(lines, ["one"]);
  await appendFile(path, "tial\n");
  await pollTargetOnce(state);
  assert.deepEqual(lines, ["one", "partial"]);
  await writeFile(path, "fresh\n");
  await pollTargetOnce(state);
  assert.equal(lines.at(-1), "fresh");
  assert.equal(notices.some((notice) => notice.includes("truncated")), true);
});
