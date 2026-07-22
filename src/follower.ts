import { open, stat } from "node:fs/promises";

export interface FollowTarget {
  path: string;
  offset: number;
  onLine: (line: string) => void;
  onNotice?: (message: string) => void;
}

export interface FollowState extends FollowTarget {
  buffer: Buffer;
  missing: boolean;
}

export function createFollowState(target: FollowTarget): FollowState {
  return { ...target, buffer: Buffer.alloc(0), missing: false };
}

export async function pollTargetOnce(target: FollowState): Promise<void> {
  let details;
  try {
    details = await stat(target.path);
  } catch {
    if (!target.missing) target.onNotice?.(`Waiting for ${target.path}`);
    target.missing = true;
    return;
  }
  if (target.missing) target.onNotice?.(`Resumed following ${target.path}`);
  target.missing = false;
  if (details.size < target.offset) {
    target.offset = 0;
    target.buffer = Buffer.alloc(0);
    target.onNotice?.(`File was truncated; resynchronizing ${target.path}`);
  }
  if (details.size === target.offset) return;
  const length = details.size - target.offset;
  const chunk = Buffer.alloc(length);
  const handle = await open(target.path, "r");
  try {
    const { bytesRead } = await handle.read(chunk, 0, length, target.offset);
    target.offset += bytesRead;
    target.buffer = Buffer.concat([target.buffer, chunk.subarray(0, bytesRead)]);
  } finally {
    await handle.close();
  }
  let newline = target.buffer.indexOf(10);
  while (newline !== -1) {
    const line = target.buffer.subarray(0, newline).toString("utf8").replace(/\r$/, "");
    target.buffer = target.buffer.subarray(newline + 1);
    if (line) target.onLine(line);
    newline = target.buffer.indexOf(10);
  }
}

export async function followFiles(targets: FollowTarget[], intervalMs = 200): Promise<void> {
  const states = targets.map(createFollowState);
  let stopped = false;
  let polling = false;
  let resolveStop: (() => void) | undefined;
  const stoppedPromise = new Promise<void>((resolve) => {
    resolveStop = resolve;
  });
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    resolveStop?.();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  const timer = setInterval(() => {
    if (stopped || polling) return;
    polling = true;
    Promise.all(states.map(pollTargetOnce)).finally(() => {
      polling = false;
    });
  }, intervalMs);
  await Promise.all(states.map(pollTargetOnce));
  await stoppedPromise;
  clearInterval(timer);
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
}
