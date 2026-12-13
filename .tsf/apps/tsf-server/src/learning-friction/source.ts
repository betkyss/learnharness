import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import type { LearningWindow } from "@tsf/shared";
import type { JobContext } from "#jobs";
import { collect, hash, project, type Snapshot } from "./history.ts";

// Read-only, fixed command. No job input is passed to the remote shell.
// Frame each file independently so an interrupted transfer cannot look like an empty day.
const reader = `
import json, os, pathlib, stat, sys
root = pathlib.Path(os.environ.get("LH_DATA_DIR") or pathlib.Path.home() / "Library/Application Support/LearnHarness/data")
files = sorted(p for p in (root / "chats").iterdir() if p.suffix == ".json")
for p in files:
    try:
        if not stat.S_ISREG(p.lstat().st_mode):
            raise ValueError()
        text = p.read_text(encoding="utf-8")
    except (OSError, UnicodeError, ValueError):
        text = None
    print(json.dumps([p.name, text], ensure_ascii=False))
print(json.dumps(len(files)))
`;

export async function remoteSnapshot(lines: AsyncIterable<string>, { start, end }: LearningWindow) {
  const snapshot: Snapshot = { end, lessons: [], errors: [], files: 0 };
  let total: number | undefined;
  for await (const line of lines) {
    const item = JSON.parse(line);
    if (typeof item === "number") { total = item; continue; }
    const [name, text] = item;
    snapshot.files++;
    try {
      const lesson = project(JSON.parse(text), end, snapshot.errors, start);
      if (lesson.id + ".json" !== name) throw new Error();
      if (lesson.events.some(e => e.active)) snapshot.lessons.push(lesson);
    } catch { snapshot.errors.push(hash(name) + " — ошибка чтения или формата чата"); }
  }
  if (total !== snapshot.files) throw new Error("Снимок с MacBook получен не полностью.");
  if (!snapshot.lessons.length && snapshot.errors.length) throw new Error("Не удалось проверить историю на MacBook. Ошибок " + snapshot.errors.length);
  return snapshot;
}

async function fromMac(host: string, window: LearningWindow, signal: AbortSignal) {
  const child = spawn("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=6", "-o", "ServerAliveInterval=10",
    "-o", "ServerAliveCountMax=2", "--", host, "python3 -"], { signal, stdio: ["pipe", "pipe", "ignore"] });
  const closed = new Promise<number | null>(resolve => {
    child.once("error", () => resolve(-1));
    child.once("close", resolve);
  });
  child.stdin.on("error", () => {}); // ssh can close before accepting stdin
  child.stdin.end(reader);
  const input = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const result = await remoteSnapshot(input, window).catch(() => {
    // Drain stdout if a malformed frame stopped iteration before EOF.
    child.stdout.resume();
    return undefined;
  });
  const code = await closed;
  signal.throwIfAborted();
  if (code === 255) return;
  if (code || !result) throw new Error("Не удалось прочитать историю MacBook. Проверь SSH, python3 и доступ к LearnHarness/data/chats.");
  return result;
}

export async function readSource(job: JobContext, window: LearningWindow, read = fromMac) {
  if (window.source === "local") return collect(job.rootDir, window.end, window.start);
  const { sshHost, probeIntervalSec } = job.factory.settings.get().kanban;
  for (;;) {
    job.signal.throwIfAborted();
    const snapshot = await read(sshHost, window, job.signal);
    if (snapshot) return snapshot;
    job.note("Жду подключения MacBook — " + window.title + " МСК. Можно остановить в Jobs.");
    await delay(Math.max(15, probeIntervalSec || 60) * 1000, undefined, { signal: job.signal });
  }
}
