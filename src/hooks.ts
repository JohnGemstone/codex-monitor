import { appendFile, chmod, copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CommandRun, RunUpdate } from "./types.js";
import { extractInvocations } from "./extract.js";
import { fingerprint, safeJsonParse, shellQuote, stringValue } from "./utils.js";

const HOOK_MARKER = "codex-monitor-hook-v1";
const HOOK_DESCRIPTION = "Codex Monitor command capture hooks.";

type JsonObject = Record<string, any>;

export interface HookStatus {
  installed: boolean;
  current: boolean;
  handlerCount: number;
  hooksPath: string;
  eventPath: string;
}

function hooksPath(codexHome: string): string {
  return join(codexHome, "hooks.json");
}

export function hookEventPath(codexHome: string): string {
  return join(codexHome, "codex-monitor", "events.jsonl");
}

function hookCommand(cliPath: string, codexHome: string): string {
  return `${shellQuote(process.execPath)} ${shellQuote(cliPath)} hook-event --codex-home ${shellQuote(codexHome)} # ${HOOK_MARKER}`;
}

function monitorHandler(command: string, statusMessage: string): JsonObject {
  return { type: "command", command, timeout: 5, statusMessage };
}

function monitorGroups(command: string): Record<string, JsonObject[]> {
  return {
    PreToolUse: [{ matcher: "^(Bash|exec|exec_command)$", hooks: [monitorHandler(command, "Recording Codex command")] }],
    PostToolUse: [{ matcher: "^(Bash|exec|exec_command)$", hooks: [monitorHandler(command, "Recording Codex command result")] }],
  };
}

function isMonitorHandler(handler: unknown): boolean {
  return Boolean(handler && typeof handler === "object" && stringValue((handler as JsonObject).command)?.includes(HOOK_MARKER));
}

function removeMonitorHandlers(config: JsonObject): number {
  let removed = 0;
  if (!config.hooks || typeof config.hooks !== "object") return removed;
  for (const [event, groups] of Object.entries(config.hooks as JsonObject)) {
    if (!Array.isArray(groups)) continue;
    const keptGroups = groups.flatMap((group: JsonObject) => {
      if (!group || !Array.isArray(group.hooks)) return [group];
      const kept = group.hooks.filter((handler: unknown) => {
        const monitorOwned = isMonitorHandler(handler);
        if (monitorOwned) removed += 1;
        return !monitorOwned;
      });
      return kept.length > 0 ? [{ ...group, hooks: kept }] : [];
    });
    if (keptGroups.length > 0) (config.hooks as JsonObject)[event] = keptGroups;
    else delete (config.hooks as JsonObject)[event];
  }
  return removed;
}

async function readHooksConfig(path: string): Promise<{ config: JsonObject; existed: boolean }> {
  try {
    const raw = await readFile(path, "utf8");
    const config = safeJsonParse<JsonObject>(raw);
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error(`${path} is not a valid JSON object.`);
    return { config, existed: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { config: { description: HOOK_DESCRIPTION, hooks: {} }, existed: false };
    throw error;
  }
}

async function backupAndWrite(path: string, config: JsonObject, existed: boolean): Promise<string | null> {
  await mkdir(dirname(path), { recursive: true });
  let backup: string | null = null;
  if (existed) {
    backup = `${path}.bak-${new Date().toISOString().replaceAll(":", "-")}`;
    await copyFile(path, backup);
  }
  const temporary = `${path}.tmp-${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
  await chmod(path, 0o600);
  return backup;
}

export async function installHooks(codexHome: string, cliPath: string): Promise<{ backup: string | null; changed: boolean }> {
  const path = hooksPath(codexHome);
  const { config, existed } = await readHooksConfig(path);
  const expected = hookCommand(cliPath, codexHome);
  const before = JSON.stringify(config);
  removeMonitorHandlers(config);
  if (!config.hooks || typeof config.hooks !== "object") config.hooks = {};
  for (const [event, groups] of Object.entries(monitorGroups(expected))) {
    const existing = Array.isArray(config.hooks[event]) ? config.hooks[event] : [];
    config.hooks[event] = [...existing, ...groups];
  }
  if (JSON.stringify(config) === before) return { backup: null, changed: false };
  return { backup: await backupAndWrite(path, config, existed), changed: true };
}

export async function uninstallHooks(codexHome: string): Promise<{ backup: string | null; removed: number }> {
  const path = hooksPath(codexHome);
  const { config, existed } = await readHooksConfig(path);
  if (!existed) return { backup: null, removed: 0 };
  const removed = removeMonitorHandlers(config);
  if (removed === 0) return { backup: null, removed: 0 };
  const backup = `${path}.bak-${new Date().toISOString().replaceAll(":", "-")}`;
  await copyFile(path, backup);
  const remainingHooks = config.hooks && Object.keys(config.hooks).length > 0;
  const remainingKeys = Object.keys(config).filter((key) => key !== "description" && key !== "hooks");
  if (!remainingHooks && remainingKeys.length === 0 && config.description === HOOK_DESCRIPTION) await rm(path);
  else await backupAndWrite(path, config, false);
  return { backup, removed };
}

export async function getHookStatus(codexHome: string, cliPath: string): Promise<HookStatus> {
  const path = hooksPath(codexHome);
  const { config, existed } = await readHooksConfig(path);
  if (!existed) return { installed: false, current: false, handlerCount: 0, hooksPath: path, eventPath: hookEventPath(codexHome) };
  const commands: string[] = [];
  for (const groups of Object.values(config.hooks ?? {})) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      for (const handler of Array.isArray(group?.hooks) ? group.hooks : []) {
        if (isMonitorHandler(handler)) commands.push(String(handler.command));
      }
    }
  }
  const expected = hookCommand(cliPath, codexHome);
  return {
    installed: commands.length > 0,
    current: commands.length === 2 && commands.every((command) => command === expected),
    handlerCount: commands.length,
    hooksPath: path,
    eventPath: hookEventPath(codexHome),
  };
}

export async function recordHookEvent(codexHome: string, stdin: NodeJS.ReadableStream = process.stdin): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  const payload = safeJsonParse<JsonObject>(Buffer.concat(chunks).toString("utf8"));
  if (!payload) return;
  const path = hookEventPath(codexHome);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await appendFile(path, `${JSON.stringify({ captured_at: new Date().toISOString(), event: payload })}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function eventFileSize(codexHome: string): Promise<number> {
  try {
    return (await stat(hookEventPath(codexHome))).size;
  } catch {
    return 0;
  }
}

export class HookEventNormalizer {
  private readonly pending = new Map<string, CommandRun[]>();

  constructor(private readonly selectedSessionId: string) {}

  processLine(line: string): RunUpdate[] {
    const envelope = safeJsonParse<JsonObject>(line);
    const event = envelope?.event;
    if (!event || stringValue(event.session_id) !== this.selectedSessionId) return [];
    const eventName = stringValue(event.hook_event_name);
    const toolName = stringValue(event.tool_name) ?? stringValue(event.tool);
    if (!eventName || !toolName || !["Bash", "exec", "exec_command"].includes(toolName)) return [];
    const input = (event.tool_input ?? event.input ?? {}) as JsonObject;
    const key = stringValue(event.tool_use_id) ?? stringValue(event.call_id) ?? fingerprint(JSON.stringify(input), stringValue(event.cwd) ?? "unknown");
    if (eventName === "PreToolUse") {
      const invocations = toolName === "exec" && typeof (input.input ?? event.input) === "string"
        ? extractInvocations(String(input.input ?? event.input))
        : [{
            tool: "exec_command" as const,
            command: typeof (input.command ?? input.cmd) === "string" ? String(input.command ?? input.cmd) : null,
            cwd: typeof (input.cwd ?? input.workdir) === "string" ? String(input.cwd ?? input.workdir) : null,
            sessionId: null,
            input: null,
          }];
      const runs = invocations.map((invocation, index): CommandRun => ({
        id: `hook:${key}:${index}`,
        callId: key,
        index,
        sessionId: this.selectedSessionId,
        sourceTool: `hook:${toolName}`,
        kind: invocation.command ? "command" : "unresolved",
        command: invocation.command ?? invocation.unresolvedSource ?? "[unresolved hook command]",
        cwd: invocation.cwd ?? stringValue(event.cwd) ?? "unknown",
        startedAt: stringValue(envelope.captured_at) ?? new Date().toISOString(),
        status: "running",
        exitCode: null,
        output: "",
        unresolved: !invocation.command,
        groupSize: invocations.length,
      }));
      this.pending.set(key, runs);
      return runs.map((run) => ({ type: "start", run: { ...run } }));
    }
    if (eventName !== "PostToolUse") return [];
    const runs = this.pending.get(key);
    if (!runs) return [];
    const outputValue = event.tool_response ?? event.tool_output ?? event.output ?? "";
    const output = typeof outputValue === "string" ? outputValue : JSON.stringify(outputValue, null, 2);
    const completedAt = stringValue(envelope.captured_at) ?? new Date().toISOString();
    this.pending.delete(key);
    return runs.map((run) => ({
      type: "finish",
      run: {
        ...run,
        completedAt,
        durationMs: Math.max(0, Date.parse(completedAt) - Date.parse(run.startedAt)),
        status: "completed",
        output,
      },
    }));
  }
}
