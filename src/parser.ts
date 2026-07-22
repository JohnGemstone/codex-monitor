import type {
  CommandRun,
  ExtractedInvocation,
  RunKind,
  RunStatus,
  RunUpdate,
  TranscriptRecord,
} from "./types.js";
import { extractInvocations } from "./extract.js";
import { safeJsonParse, stringValue } from "./utils.js";

interface PendingGroup {
  callId: string;
  runIds: string[];
  startedAt: string;
}

interface Completion {
  output: string;
  status: RunStatus;
  exitCode: number | null;
  durationMs?: number;
}

function flattenOutput(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return value == null ? "" : JSON.stringify(value, null, 2);
  return value
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object") {
        const record = part as Record<string, unknown>;
        return stringValue(record.text) ?? stringValue(record.output_text) ?? "";
      }
      return "";
    })
    .join("");
}

function parseCompletion(value: unknown): Completion {
  let output = flattenOutput(value);
  let status: RunStatus = "completed";
  let exitCode: number | null = null;
  let durationMs: number | undefined;
  const wallTime = output.match(/^Script (?:completed|failed|exited[^\n]*)\nWall time ([\d.]+) seconds\nOutput:\n/);
  if (wallTime?.[1]) durationMs = Math.round(Number(wallTime[1]) * 1_000);
  const envelope = output.match(/^Script (completed|failed|exited with code (\d+))\n(?:Wall time [^\n]+\n)?Output:\n/);
  if (envelope) {
    if (envelope[1] === "failed") status = "failed";
    if (envelope[2]) {
      exitCode = Number(envelope[2]);
      status = exitCode === 0 ? "completed" : "failed";
    }
    output = output.slice(envelope[0].length);
  } else if (/^Script running with (?:cell ID|session ID)/.test(output)) {
    status = "running";
  }
  const explicitExit = output.match(/(?:exit_code["']?\s*[:=]\s*|exited with (?:status|code)\s+)(-?\d+)/i);
  if (explicitExit?.[1]) {
    exitCode = Number(explicitExit[1]);
    status = exitCode === 0 ? "completed" : "failed";
  }
  return { output, status, exitCode, ...(durationMs === undefined ? {} : { durationMs }) };
}

function splitResultBlocks(output: string): Map<number, string> {
  const matches = [...output.matchAll(/^---RESULT (\d+)---\r?\n/gm)];
  const result = new Map<number, string>();
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    if (!match || match.index === undefined || !match[1]) continue;
    const start = match.index + match[0].length;
    const end = matches[index + 1]?.index ?? output.length;
    result.set(Number(match[1]) - 1, output.slice(start, end).replace(/\n$/, ""));
  }
  return result;
}

function invocationDisplay(invocation: ExtractedInvocation): { command: string; kind: RunKind; unresolved: boolean } {
  if (invocation.unresolvedSource) {
    return { command: `[unresolved exec wrapper]\n${invocation.unresolvedSource}`, kind: "unresolved", unresolved: true };
  }
  if (invocation.tool === "write_stdin") {
    if (invocation.input) return { command: `stdin → session ${invocation.sessionId ?? "unknown"}\n${invocation.input}`, kind: "stdin", unresolved: false };
    return { command: `terminal update · session ${invocation.sessionId ?? "unknown"}`, kind: "background", unresolved: false };
  }
  return invocation.command
    ? { command: invocation.command, kind: "command", unresolved: false }
    : { command: "[unresolved command]", kind: "unresolved", unresolved: true };
}

export class TranscriptNormalizer {
  readonly runs = new Map<string, CommandRun>();
  readonly order: string[] = [];
  private readonly pending = new Map<string, PendingGroup>();
  private sessionId = "unknown";
  private sessionCwd = "unknown";

  processLine(line: string): RunUpdate[] {
    const record = safeJsonParse<TranscriptRecord>(line);
    return record ? this.processRecord(record) : [];
  }

  processRecord(record: TranscriptRecord): RunUpdate[] {
    if (record.type === "session_meta" && record.payload) {
      this.sessionId = stringValue(record.payload.id) ?? this.sessionId;
      this.sessionCwd = stringValue(record.payload.cwd) ?? this.sessionCwd;
      return [];
    }
    if (record.type !== "response_item" || !record.payload) return [];
    const payload = record.payload;
    const payloadType = stringValue(payload.type);
    if (payloadType === "function_call") return this.startFunctionCall(record.timestamp, payload);
    if (payloadType === "custom_tool_call") return this.startCustomCall(record.timestamp, payload);
    if (payloadType === "function_call_output" || payloadType === "custom_tool_call_output") {
      return this.finishCall(record.timestamp, payload);
    }
    return [];
  }

  private startFunctionCall(timestamp: string | undefined, payload: Record<string, unknown>): RunUpdate[] {
    const name = stringValue(payload.name);
    const callId = stringValue(payload.call_id) ?? stringValue(payload.id);
    if (!name || !callId || !["exec_command", "shell", "Bash", "write_stdin"].includes(name)) return [];
    const rawArguments = stringValue(payload.arguments);
    const args = rawArguments ? safeJsonParse<Record<string, unknown>>(rawArguments) : null;
    if (!args) return [];
    let invocation: ExtractedInvocation;
    if (name === "write_stdin") {
      invocation = {
        tool: "write_stdin",
        command: null,
        cwd: null,
        sessionId: args.session_id == null ? null : String(args.session_id),
        input: typeof args.chars === "string" ? args.chars : null,
      };
    } else {
      const command = typeof (args.cmd ?? args.command) === "string"
        ? String(args.cmd ?? args.command)
        : Array.isArray(args.command) ? args.command.join(" ") : null;
      invocation = {
        tool: "exec_command",
        command,
        cwd: typeof (args.workdir ?? args.cwd) === "string" ? String(args.workdir ?? args.cwd) : null,
        sessionId: null,
        input: null,
      };
    }
    return this.startGroup(callId, name, timestamp, [invocation]);
  }

  private startCustomCall(timestamp: string | undefined, payload: Record<string, unknown>): RunUpdate[] {
    const name = stringValue(payload.name);
    const callId = stringValue(payload.call_id) ?? stringValue(payload.id);
    const input = stringValue(payload.input);
    if (name !== "exec" || !callId || input === null) return [];
    return this.startGroup(callId, name, timestamp, extractInvocations(input));
  }

  private startGroup(
    callId: string,
    sourceTool: string,
    timestamp: string | undefined,
    invocations: ExtractedInvocation[],
  ): RunUpdate[] {
    const startedAt = timestamp ?? new Date().toISOString();
    const runIds: string[] = [];
    const updates = invocations.flatMap((invocation, index): RunUpdate[] => {
      const id = `${callId}:${index}`;
      if (this.runs.has(id)) {
        runIds.push(id);
        return [];
      }
      const display = invocationDisplay(invocation);
      const run: CommandRun = {
        id,
        callId,
        index,
        sessionId: this.sessionId,
        sourceTool,
        kind: display.kind,
        command: display.command,
        cwd: invocation.cwd ?? this.sessionCwd,
        startedAt,
        status: "running",
        exitCode: null,
        output: "",
        unresolved: display.unresolved,
        groupSize: invocations.length,
      };
      this.runs.set(id, run);
      this.order.push(id);
      runIds.push(id);
      return [{ type: "start", run: { ...run } }];
    });
    this.pending.set(callId, { callId, runIds, startedAt });
    return updates;
  }

  private finishCall(timestamp: string | undefined, payload: Record<string, unknown>): RunUpdate[] {
    const callId = stringValue(payload.call_id);
    if (!callId) return [];
    const group = this.pending.get(callId);
    if (!group) return [];
    const completion = parseCompletion(payload.output);
    const blocks = splitResultBlocks(completion.output);
    const completedAt = timestamp ?? new Date().toISOString();
    const elapsedFromTimestamps = Math.max(0, Date.parse(completedAt) - Date.parse(group.startedAt));
    const updates: RunUpdate[] = [];
    group.runIds.forEach((runId, index) => {
      const run = this.runs.get(runId);
      if (!run) return;
      let output: string;
      if (blocks.size > 0) output = blocks.get(index) ?? "";
      else if (group.runIds.length === 1) output = completion.output;
      else if (index === 0) output = `[combined output for ${group.runIds.length} commands]\n${completion.output}`;
      else output = "[output was recorded as a combined group]";
      run.output = output;
      run.completedAt = completedAt;
      run.durationMs = completion.durationMs ?? elapsedFromTimestamps;
      run.status = completion.status;
      run.exitCode = completion.exitCode;
      updates.push({ type: "finish", run: { ...run } });
    });
    if (completion.status !== "running") this.pending.delete(callId);
    return updates;
  }

  completedRuns(): CommandRun[] {
    return this.order.map((id) => this.runs.get(id)).filter((run): run is CommandRun => Boolean(run));
  }
}

export function parseTranscript(contents: string): { normalizer: TranscriptNormalizer; completeByteLength: number } {
  const normalizer = new TranscriptNormalizer();
  const lastNewline = contents.lastIndexOf("\n");
  const complete = lastNewline === -1 ? "" : contents.slice(0, lastNewline + 1);
  for (const line of complete.split("\n")) if (line) normalizer.processLine(line);
  return { normalizer, completeByteLength: Buffer.byteLength(complete) };
}
