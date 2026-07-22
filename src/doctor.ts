import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { TaskInfo } from "./types.js";
import { discoverTasks } from "./discovery.js";
import { getHookStatus } from "./hooks.js";

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function knownRecordCount(task: TaskInfo | undefined): Promise<number> {
  if (!task) return 0;
  const contents = await readFile(task.transcriptPath, "utf8");
  return contents.split("\n").filter((line) => /"type":"(?:custom_tool_call|function_call)"/.test(line)).length;
}

export async function runDoctor(codexHome: string, cliPath: string): Promise<Check[]> {
  const checks: Check[] = [];
  const major = Number(process.versions.node.split(".")[0]);
  checks.push({ name: "Node.js", ok: major >= 20, detail: `${process.version} (20+ required)` });
  checks.push({ name: "Codex home", ok: await exists(codexHome), detail: codexHome });
  checks.push({
    name: "Session index",
    ok: await exists(join(codexHome, "session_index.jsonl")),
    detail: join(codexHome, "session_index.jsonl"),
  });
  let tasks: TaskInfo[] = [];
  try {
    tasks = await discoverTasks(codexHome);
    checks.push({ name: "Task discovery", ok: tasks.length > 0, detail: `${tasks.length} transcript(s) found` });
    checks.push({
      name: "Transcript format",
      ok: (await knownRecordCount(tasks[0])) > 0,
      detail: tasks[0] ? `execution records found in ${tasks[0].id}` : "no task available to inspect",
    });
  } catch (error) {
    checks.push({ name: "Task discovery", ok: false, detail: String(error) });
  }
  try {
    const hook = await getHookStatus(codexHome, cliPath);
    checks.push({
      name: "Optional hook",
      ok: !hook.installed || hook.current,
      detail: hook.installed ? (hook.current ? `${hook.handlerCount} current handlers` : "installed path is stale; reinstall it") : "not installed (optional)",
    });
  } catch (error) {
    checks.push({ name: "Optional hook", ok: false, detail: String(error) });
  }
  return checks;
}
