import { execFile } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { hash, sensitive } from "./history.ts";

// The model only sees relative names and can select numbered excerpts. Never
// interpret a model response as a path, a command or a regular expression.
const git = promisify(execFile);
const source = /^(?:(?:src|app|components|lib|electron|desktop-ui|mobile|core-plugins|plugins\/[^/]+\/src)\/.+\.(?:[cm]?[jt]sx?|css)|src\/agent\/(?:system-prompt|prompts\/[^/]+\/\d+-[\w.-]+)\.md)$/;
const exclude = /(?:^|\/)(?:\.[^/]*|node_modules|dist|build|tests?|__tests__|fixtures|data|generated)\/|\.(?:test|spec|d|min)\.[^.]+$/;
export type SourceProof = { path: string; line: number; text: string; reason: string; version: string };
export type Block = { id: number; path: string; start: number; lines: string[] };

export async function productSources(rootDir: string) {
  const root = await realpath(rootDir);
  const revision = async () => (await git("git", ["rev-parse","--verify","HEAD"], { cwd: root })).stdout.trim();
  const head = await revision().catch(() => "unborn");
  const { stdout } = await git("git", ["ls-files", "-z", "--", "src", "app", "components", "lib", "electron",
    "desktop-ui", "mobile", "core-plugins", "plugins"], { cwd: root, encoding:"utf8", maxBuffer: 8 * 1024 * 1024 });
  const paths = stdout.split("\0").filter(p => source.test(p) && !exclude.test(p) && !p.includes("/.") && !sensitive(p) && !/[`\r\n]/.test(p));
  const blocks: Block[] = [];
  for (const path of paths) {
    const file = join(root, path);
    if (await realpath(file).catch(() => undefined) !== file) continue;
    const info = await stat(file);
    if (!info.isFile() || info.size > 512_000) continue;
    const text = await readFile(file, "utf8");
    if (text.includes("\0") || /-----BEGIN [\w ]*PRIVATE KEY/.test(text)) continue;
    let block: Block | undefined;
    let size = 0;
    for (const [i,raw] of text.split(/\r?\n/).entries()) {
      // Preserve source line numbers even when a line is excluded.
      const line = raw.length > 2000 || sensitive(raw) || /\btsf_[\w-]{20,}/.test(raw) ? "" : raw.trimEnd();
      if (!block || size + line.length > 6000) {
        block = { id: blocks.length + 1, path, start: i+1, lines: [] };
        blocks.push(block);
        size = 0;
      }
      block.lines.push(line);
      size += line.length + 1;
    }
  }
  if (head !== await revision().catch(() => "unborn")) throw new Error("Смена ревизии во время проверки исходников. Повтори проверку.");
  return { version: head + ":" + hash(blocks), blocks };
}

export function sourceIndex(blocks: Block[]) {
  // For large files include a few local symbols so the agent can choose the right part.
  return blocks.map(({id,path,start,lines}, i) => {
    const multi = start > 1 || blocks[i+1]?.path === path;
    const hints = multi ? lines.flatMap(s => s.match(/^\s*(?:export )?(?:async )?(?:function|class|const|interface|type) (\w+)/)?.[1] ?? []).slice(0,2) : [];
    return [id, start === 1 ? path : "+", ...hints].join(" ");
  }).join("\n");
}
