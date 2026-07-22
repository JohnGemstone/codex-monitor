export type RunStatus = "running" | "completed" | "failed" | "unknown";
export type RunKind = "command" | "stdin" | "background" | "unresolved";

export interface TaskInfo {
  id: string;
  title: string;
  updatedAt: string;
  cwd: string;
  source: string;
  transcriptPath: string;
  archived: boolean;
}

export interface CommandRun {
  id: string;
  callId: string;
  index: number;
  sessionId: string;
  sourceTool: string;
  kind: RunKind;
  command: string;
  cwd: string;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  status: RunStatus;
  exitCode: number | null;
  output: string;
  unresolved: boolean;
  groupSize: number;
}

export interface RunUpdate {
  type: "start" | "finish";
  run: CommandRun;
}

export interface TranscriptRecord {
  timestamp?: string;
  type?: string;
  payload?: Record<string, unknown>;
}

export interface ExtractedInvocation {
  tool: "exec_command" | "write_stdin";
  command: string | null;
  cwd: string | null;
  sessionId: string | null;
  input: string | null;
  unresolvedSource?: string;
}

export interface CliOptions {
  task?: string;
  last: boolean;
  limit: number;
  all: boolean;
  newOnly: boolean;
  follow: boolean;
  redact: boolean;
  json: boolean;
  codexHome: string;
}
