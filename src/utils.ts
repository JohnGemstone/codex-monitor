import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { resolve } from "node:path";

export function resolveCodexHome(value?: string): string {
  const configured = value ?? process.env.CODEX_HOME ?? resolve(homedir(), ".codex");
  if (configured === "~") return homedir();
  if (configured.startsWith("~/")) return resolve(homedir(), configured.slice(2));
  return resolve(configured);
}

export function safeJsonParse<T = unknown>(value: string): T | null {
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export function stringValue(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function sourceLabel(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>);
    return keys[0] ?? "unknown";
  }
  return "unknown";
}

export function shortPath(path: string): string {
  const home = homedir();
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path;
}

export function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

export function fingerprint(command: string, cwd: string): string {
  return hashText(`${cwd}\0${command}`);
}

export function elapsedLabel(milliseconds: number): string {
  if (milliseconds < 1_000) return `${milliseconds}ms`;
  if (milliseconds < 60_000) return `${(milliseconds / 1_000).toFixed(1)}s`;
  const minutes = Math.floor(milliseconds / 60_000);
  const seconds = Math.round((milliseconds % 60_000) / 1_000);
  return `${minutes}m ${seconds}s`;
}

export function redactSecrets(input: string): string {
  let output = input;
  output = output.replace(
    /\b(authorization\s*:\s*(?:bearer|basic)\s+)[^\s'"`]+/gi,
    "$1[REDACTED]",
  );
  output = output.replace(
    /\b((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd)\s*[=:]\s*)[^\s'"`]+/gi,
    "$1[REDACTED]",
  );
  output = output.replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, "[REDACTED]");
  output = output.replace(/\b(gh[opurs]_[A-Za-z0-9]{20,})\b/g, "[REDACTED]");
  output = output.replace(/\b(AKIA[0-9A-Z]{16})\b/g, "[REDACTED]");
  return output;
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
