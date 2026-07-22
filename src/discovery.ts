import { open, readFile, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { select } from "@inquirer/prompts";
import type { TaskInfo, TranscriptRecord } from "./types.js";
import { safeJsonParse, shortPath, sourceLabel, stringValue } from "./utils.js";

interface IndexEntry {
  id: string;
  thread_name?: string;
  updated_at?: string;
}

async function collectJsonlFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  async function visit(current: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    await Promise.all(
      entries.map(async (entry) => {
        const path = join(current, entry.name);
        if (entry.isDirectory()) await visit(path);
        else if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(path);
      }),
    );
  }
  await visit(directory);
  return files;
}

async function readFirstRecord(path: string): Promise<TranscriptRecord | null> {
  let handle;
  try {
    handle = await open(path, "r");
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const contents = buffer.subarray(0, bytesRead).toString("utf8");
    const newline = contents.indexOf("\n");
    return safeJsonParse<TranscriptRecord>(newline === -1 ? contents : contents.slice(0, newline));
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

async function readIndex(codexHome: string): Promise<Map<string, IndexEntry>> {
  const result = new Map<string, IndexEntry>();
  try {
    const contents = await readFile(join(codexHome, "session_index.jsonl"), "utf8");
    for (const line of contents.split("\n")) {
      if (!line.trim()) continue;
      const entry = safeJsonParse<IndexEntry>(line);
      if (entry?.id) result.set(entry.id, entry);
    }
  } catch {
    // A missing index is supported; rollout metadata remains usable.
  }
  return result;
}

export async function discoverTasks(codexHome: string): Promise<TaskInfo[]> {
  const [index, activeFiles, archivedFiles] = await Promise.all([
    readIndex(codexHome),
    collectJsonlFiles(join(codexHome, "sessions")),
    collectJsonlFiles(join(codexHome, "archived_sessions")),
  ]);
  const archivedSet = new Set(archivedFiles);
  const files = [...activeFiles, ...archivedFiles];
  const tasks = await Promise.all(
    files.map(async (transcriptPath): Promise<TaskInfo | null> => {
      const record = await readFirstRecord(transcriptPath);
      if (record?.type !== "session_meta" || !record.payload) return null;
      const id = stringValue(record.payload.id) ?? basename(transcriptPath).match(/([0-9a-f-]{36})\.jsonl$/i)?.[1];
      if (!id) return null;
      const indexEntry = index.get(id);
      const fileStat = await stat(transcriptPath);
      const indexedTime = indexEntry?.updated_at ? Date.parse(indexEntry.updated_at) : 0;
      const updatedAt = new Date(Math.max(indexedTime, fileStat.mtimeMs)).toISOString();
      return {
        id,
        title: indexEntry?.thread_name?.trim() || `Untitled task ${id.slice(0, 8)}`,
        updatedAt,
        cwd: stringValue(record.payload.cwd) ?? "unknown",
        source: sourceLabel(record.payload.source),
        transcriptPath,
        archived: archivedSet.has(transcriptPath),
      };
    }),
  );
  return tasks
    .filter((task): task is TaskInfo => task !== null)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function selectTaskByQuery(tasks: TaskInfo[], query: string): TaskInfo {
  const normalized = query.toLowerCase();
  const exact = tasks.find((task) => task.id === query || task.title.toLowerCase() === normalized);
  if (exact) return exact;
  const matches = tasks.filter(
    (task) => task.id.startsWith(query) || task.title.toLowerCase().startsWith(normalized),
  );
  if (matches.length === 1 && matches[0]) return matches[0];
  if (matches.length === 0) throw new Error(`No Codex task matches “${query}”.`);
  throw new Error(`Task selector “${query}” is ambiguous (${matches.length} matches).`);
}

function relativeTime(iso: string): string {
  const elapsed = Math.max(0, Date.now() - Date.parse(iso));
  if (elapsed < 60_000) return "just now";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m ago`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h ago`;
  return `${Math.floor(elapsed / 86_400_000)}d ago`;
}

export async function pickTask(tasks: TaskInfo[]): Promise<TaskInfo> {
  if (tasks.length === 0) throw new Error("No local Codex tasks were found.");
  const chosen = await select({
    message: "Choose a Codex task to monitor",
    pageSize: 15,
    choices: tasks.slice(0, 50).map((task) => ({
      name: `${task.title}  ·  ${shortPath(task.cwd)}  ·  ${task.source}  ·  ${relativeTime(task.updatedAt)}${task.archived ? "  ·  archived" : ""}`,
      short: task.title,
      value: task.id,
    })),
  });
  return selectTaskByQuery(tasks, chosen);
}
