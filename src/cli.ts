#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pc from "picocolors";
import { discoverTasks, pickTask, selectTaskByQuery } from "./discovery.js";
import { runDoctor } from "./doctor.js";
import { followFiles, type FollowTarget } from "./follower.js";
import {
  eventFileSize,
  getHookStatus,
  HookEventNormalizer,
  hookEventPath,
  installHooks,
  recordHookEvent,
  uninstallHooks,
} from "./hooks.js";
import { parseTranscript } from "./parser.js";
import { Renderer } from "./render.js";
import type { CliOptions, RunUpdate, TaskInfo } from "./types.js";
import { asError, fingerprint, resolveCodexHome } from "./utils.js";

const CLI_PATH = fileURLToPath(import.meta.url);

const HELP = `codex-monitor — replay and follow local Codex terminal activity

Usage:
  codex-monitor [options]
  codex-monitor doctor [--codex-home <path>]
  codex-monitor hook <install|status|uninstall> [--codex-home <path>]

Selection:
  --task <id-or-title-prefix>  Select a task without the picker
  --last                       Select the most recently updated task

History:
  --limit <number>             Replay this many commands (default: 20)
  --all                        Replay all commands
  --new                        Print only activity recorded after startup
  --no-follow                  Print history and exit

Output:
  --redact                     Mask common secret patterns
  --json                       Emit normalized JSONL
  --codex-home <path>          Override CODEX_HOME (default: ~/.codex)
  -h, --help                   Show this help
`;

interface ParsedArguments {
  command: "monitor" | "doctor" | "hook" | "hook-event";
  hookAction?: "install" | "status" | "uninstall";
  options: CliOptions;
  help: boolean;
}

function requireValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value.`);
  return value;
}

export function parseArguments(args: string[]): ParsedArguments {
  let command: ParsedArguments["command"] = "monitor";
  let hookAction: ParsedArguments["hookAction"];
  let position = 0;
  if (args[0] === "doctor") {
    command = "doctor";
    position = 1;
  } else if (args[0] === "hook") {
    command = "hook";
    const action = args[1];
    if (!["install", "status", "uninstall"].includes(action ?? "")) throw new Error("hook requires install, status, or uninstall.");
    hookAction = action as ParsedArguments["hookAction"];
    position = 2;
  } else if (args[0] === "hook-event") {
    command = "hook-event";
    position = 1;
  }

  const options: CliOptions = {
    last: false,
    limit: 20,
    all: false,
    newOnly: false,
    follow: true,
    redact: false,
    json: false,
    codexHome: resolveCodexHome(),
  };
  let help = false;
  for (let index = position; index < args.length; index += 1) {
    const arg = args[index];
    switch (arg) {
      case "--task":
        options.task = requireValue(args, index, arg);
        index += 1;
        break;
      case "--last":
        options.last = true;
        break;
      case "--limit": {
        const value = Number(requireValue(args, index, arg));
        if (!Number.isInteger(value) || value < 0) throw new Error("--limit must be a non-negative integer.");
        options.limit = value;
        index += 1;
        break;
      }
      case "--all":
        options.all = true;
        break;
      case "--new":
        options.newOnly = true;
        break;
      case "--no-follow":
        options.follow = false;
        break;
      case "--redact":
        options.redact = true;
        break;
      case "--json":
        options.json = true;
        break;
      case "--codex-home":
        options.codexHome = resolveCodexHome(requireValue(args, index, arg));
        index += 1;
        break;
      case "-h":
      case "--help":
        help = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (options.task && options.last) throw new Error("Use either --task or --last, not both.");
  if (options.all && options.newOnly) throw new Error("Use either --all or --new, not both.");
  return { command, ...(hookAction ? { hookAction } : {}), options, help };
}

async function chooseTask(tasks: TaskInfo[], options: CliOptions): Promise<TaskInfo> {
  if (tasks.length === 0) throw new Error(`No Codex transcripts found under ${options.codexHome}.`);
  if (options.task) return selectTaskByQuery(tasks, options.task);
  if (options.last || options.json || !process.stdin.isTTY) return tasks[0] as TaskInfo;
  return pickTask(tasks);
}

class LiveDeduplicator {
  private readonly starts = new Map<string, { source: "transcript" | "hook"; at: number }>();
  private readonly transcriptFinishes = new Map<string, number>();

  constructor(private readonly renderer: Renderer) {}

  transcript(update: RunUpdate): void {
    const key = fingerprint(update.run.command, update.run.cwd);
    const now = Date.now();
    if (update.type === "start") {
      const recent = this.starts.get(key);
      this.starts.set(key, { source: "transcript", at: now });
      if (recent?.source === "hook" && now - recent.at < 3_000) return;
      this.renderer.update(update);
      return;
    }
    this.transcriptFinishes.set(key, now);
    this.renderer.update(update);
  }

  hook(update: RunUpdate): void {
    const key = fingerprint(update.run.command, update.run.cwd);
    const now = Date.now();
    if (update.type === "start") {
      const recent = this.starts.get(key);
      this.starts.set(key, { source: "hook", at: now });
      if (recent?.source === "transcript" && now - recent.at < 3_000) return;
      this.renderer.update(update);
      return;
    }
    setTimeout(() => {
      const transcriptFinish = this.transcriptFinishes.get(key);
      if (!transcriptFinish || transcriptFinish < now) this.renderer.update(update);
    }, 750).unref();
  }
}

async function monitor(options: CliOptions): Promise<void> {
  const tasks = await discoverTasks(options.codexHome);
  const task = await chooseTask(tasks, options);
  const renderer = new Renderer({ json: options.json, redact: options.redact });
  renderer.startupWarning();
  renderer.taskBanner(task);

  const contents = await readFile(task.transcriptPath, "utf8");
  const { normalizer, completeByteLength } = parseTranscript(contents);
  if (!options.newOnly) {
    const runs = normalizer.completedRuns();
    const selected = options.all ? runs : runs.slice(-options.limit);
    if (selected.length === 0) renderer.emptyHistory();
    else selected.forEach((run) => renderer.history(run));
  }
  if (!options.follow) return;
  if (!options.json) process.stdout.write(`${pc.dim("\nFollowing new activity. Press Ctrl+C to stop.\n")}`);

  const deduplicator = new LiveDeduplicator(renderer);
  const targets: FollowTarget[] = [{
    path: task.transcriptPath,
    offset: completeByteLength,
    onLine: (line) => normalizer.processLine(line).forEach((update) => deduplicator.transcript(update)),
    onNotice: (message) => renderer.notice(message),
  }];
  const hookStatus = await getHookStatus(options.codexHome, CLI_PATH);
  if (hookStatus.installed) {
    const hookNormalizer = new HookEventNormalizer(task.id);
    targets.push({
      path: hookEventPath(options.codexHome),
      offset: await eventFileSize(options.codexHome),
      onLine: (line) => hookNormalizer.processLine(line).forEach((update) => deduplicator.hook(update)),
      ...(hookStatus.current ? {} : { onNotice: (message: string) => renderer.notice(message) }),
    });
  }
  await followFiles(targets);
  if (!options.json) process.stdout.write("\n");
}

async function hookCommand(action: NonNullable<ParsedArguments["hookAction"]>, codexHome: string): Promise<void> {
  if (action === "install") {
    const result = await installHooks(codexHome, CLI_PATH);
    process.stdout.write(result.changed ? "Installed Codex Monitor hooks.\n" : "Codex Monitor hooks are already current.\n");
    if (result.backup) process.stdout.write(`Backup: ${result.backup}\n`);
    process.stdout.write("Open /hooks in Codex, review and trust the new handlers, then start a new task or restart Codex.\n");
    return;
  }
  if (action === "uninstall") {
    const result = await uninstallHooks(codexHome);
    process.stdout.write(result.removed > 0 ? `Removed ${result.removed} Codex Monitor hook handlers.\n` : "No Codex Monitor hooks were installed.\n");
    if (result.backup) process.stdout.write(`Backup: ${result.backup}\n`);
    return;
  }
  const status = await getHookStatus(codexHome, CLI_PATH);
  process.stdout.write(`Hooks: ${status.installed ? (status.current ? "installed and current" : "installed but stale") : "not installed"}\n`);
  process.stdout.write(`Configuration: ${status.hooksPath}\nEvents: ${status.eventPath}\n`);
}

async function doctor(codexHome: string): Promise<void> {
  const checks = await runDoctor(codexHome, CLI_PATH);
  for (const check of checks) {
    const mark = check.ok ? pc.green("✓") : pc.red("✗");
    process.stdout.write(`${mark} ${pc.bold(check.name)} — ${check.detail}\n`);
  }
  if (checks.some((check) => !check.ok)) process.exitCode = 1;
}

async function main(): Promise<void> {
  const parsed = parseArguments(process.argv.slice(2));
  if (parsed.help) {
    process.stdout.write(HELP);
    return;
  }
  if (parsed.command === "hook-event") {
    await recordHookEvent(parsed.options.codexHome);
    return;
  }
  if (parsed.command === "doctor") return doctor(parsed.options.codexHome);
  if (parsed.command === "hook" && parsed.hookAction) return hookCommand(parsed.hookAction, parsed.options.codexHome);
  return monitor(parsed.options);
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(CLI_PATH);
  } catch {
    return resolve(process.argv[1]) === resolve(CLI_PATH);
  }
}

if (isMainModule()) {
  main().catch((error) => {
    process.stderr.write(`${pc.red("codex-monitor:")} ${asError(error).message}\n`);
    process.exitCode = 1;
  });
}
