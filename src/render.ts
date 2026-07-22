import pc from "picocolors";
import type { CommandRun, RunUpdate, TaskInfo } from "./types.js";
import { elapsedLabel, redactSecrets, shortPath } from "./utils.js";

const ANSI_ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/;

interface RendererOptions {
  json: boolean;
  redact: boolean;
}

function statusLabel(run: CommandRun): string {
  if (run.status === "running") return "running";
  if (run.exitCode !== null) return `exit ${run.exitCode}`;
  return run.status;
}

export class Renderer {
  constructor(private readonly options: RendererOptions) {}

  startupWarning(): void {
    if (this.options.json || this.options.redact) return;
    process.stderr.write(
      `${pc.yellow("Warning:")} showing raw commands and output; recorded secrets may be visible. Use ${pc.bold("--redact")} to mask common patterns.\n`,
    );
  }

  taskBanner(task: TaskInfo): void {
    if (this.options.json) return;
    process.stdout.write(
      `\n${pc.bold(pc.cyan(task.title))}\n${pc.dim(`${shortPath(task.cwd)} · ${task.source} · ${task.id}`)}\n`,
    );
  }

  emptyHistory(): void {
    if (!this.options.json) process.stdout.write(`${pc.dim("No recorded terminal commands yet.")}\n`);
  }

  notice(message: string): void {
    if (this.options.json) {
      process.stdout.write(`${JSON.stringify({ type: "notice", message })}\n`);
    } else {
      process.stderr.write(`${pc.yellow("codex-monitor:")} ${message}\n`);
    }
  }

  history(run: CommandRun): void {
    if (this.options.json) return this.jsonEvent({ type: "history", run });
    this.header(run, false);
    this.output(run.output);
    this.footer(run);
  }

  update(update: RunUpdate): void {
    if (this.options.json) return this.jsonEvent(update);
    if (update.type === "start") {
      this.header(update.run, true);
      return;
    }
    this.output(update.run.output);
    this.footer(update.run);
  }

  private transform(value: string): string {
    return this.options.redact ? redactSecrets(value) : value;
  }

  private header(run: CommandRun, live: boolean): void {
    const timestamp = new Date(run.startedAt).toLocaleTimeString();
    const label = run.kind === "stdin" ? ">" : run.kind === "background" ? "·" : "$";
    const command = this.transform(run.command).replaceAll("\n", "\n  ");
    process.stdout.write(
      `\n${pc.dim(`[${timestamp}]`)} ${pc.cyan(label)} ${pc.bold(pc.cyan(command))}\n${pc.dim(`  cwd ${shortPath(run.cwd)} · ${run.sourceTool}${live ? " · running" : ""}`)}\n`,
    );
  }

  private output(value: string): void {
    if (!value) return;
    const output = this.transform(value);
    process.stdout.write(`${pc.green("response")}\n`);
    process.stdout.write(ANSI_ESCAPE.test(output) ? output : pc.green(output));
    if (!output.endsWith("\n")) process.stdout.write("\n");
  }

  private footer(run: CommandRun): void {
    const elapsed = run.durationMs === undefined ? "duration unknown" : elapsedLabel(run.durationMs);
    const status = statusLabel(run);
    const color = run.status === "failed" ? pc.red : run.status === "running" ? pc.yellow : pc.green;
    process.stdout.write(`${pc.dim("──")} ${color(status)} ${pc.dim(`· ${elapsed}`)}\n`);
  }

  private jsonEvent(value: RunUpdate | { type: "history"; run: CommandRun }): void {
    const event = this.options.redact
      ? {
          ...value,
          run: {
            ...value.run,
            command: redactSecrets(value.run.command),
            output: redactSecrets(value.run.output),
          },
        }
      : value;
    process.stdout.write(`${JSON.stringify(event)}\n`);
  }
}
