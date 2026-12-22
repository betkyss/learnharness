// The in-loop agent operates every member through the CLI: each command family, with -m, against each member of a
// running team on the faux model. A member's factory keeps every Level 2 operation (Rule 2), and the team commands work
// from the same CLI.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { boot, TOKEN } from "./boot.ts";

const run = promisify(execFile);
const CLI = join(import.meta.dirname, "../../tsf-cli/src/main.ts");

test("cli: every command family reaches every member with -m, and the team commands work", async () => {
  const f = await boot(undefined, { cron: true, fresh: true });
  const env = { ...process.env, TSF_URL: f.url, TSF_TOKEN: TOKEN };
  const tsf = async (...args: string[]) => {
    try {
      return (await run(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], { env, timeout: 60_000 })).stdout;
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; message: string };
      throw new Error(`tsf ${args.join(" ")} failed: ${e.stderr || e.stdout || e.message}`);
    }
  };
  try {
    const members = ["lead", "member-1", "member-2", "member-3"];
    await Promise.all(
      members.map(async (id, i) => {
        const m = ["-m", id];
        assert.match(await tsf(...m, "status"), new RegExp(`^${["Lead", "Member 1", "Member 2", "Member 3"][i]}`), `${id} status`);
        assert.match(await tsf(...m, "auth", "status"), /openai-codex[\s\S]*antigravity/);
        assert.match(await tsf(...m, "send", `run echo parity-${id}`, "--wait", "30"), new RegExp(`parity-${id}`));
        assert.match(await tsf(...m, "transcript"), new RegExp(`echo parity-${id}`));
        await tsf(...m, "cron", "add", "--name", "Parity", "--schedule", "0 9 * * *", "--prompt", "Say hi.", "--off");
        await tsf(...m, "cron", "update", "parity", "--on");
        assert.match(await tsf(...m, "cron", "run", "parity", "--wait", "30"), /Cron run done/);
        await tsf(...m, "cron", "rm", "parity");
        await tsf(...m, "cron", "list");
        await tsf(...m, "jobs");
        await tsf(...m, "subagents");
        await tsf(...m, "prefs", "add", "--text", `short answers from ${id}`, "--weight", "2");
        assert.match(await tsf(...m, "prefs"), new RegExp(`short answers from ${id}`));
        await tsf(...m, "classify", "--state", '{"x":1}', "--question", "q:noul:Is it on?");
        await tsf(...m, "pages", "add", "--title", `Parity ${id}`, "--html", "<p>parity</p>");
        assert.match(await tsf(...m, "pages"), new RegExp(`parity-${id}`));
        await tsf(...m, "pages", "rm", `parity-${id}`);
        await tsf(...m, "folders", "add", "--title", "Parity folder");
        await tsf(...m, "components");
        await tsf(...m, "snippets", "add", "--title", "Parity", "--text", "Be brief.");
        await tsf(...m, "snippets", "rm", "parity");
        await tsf(...m, "themes");
        await tsf(...m, "settings", "set", `agent-name=Parity${i}`, "thinking=low");
        assert.match(await tsf(...m, "settings"), new RegExp(`"agentName": "Parity${i}"`));
        await tsf(...m, "tools", "off", "bash");
        assert.match(await tsf(...m, "tools"), /off\s+bash/);
        await tsf(...m, "tools", "on", "bash");
        await tsf(...m, "extensions");
        assert.match(await tsf(...m, "prompt"), new RegExp(`members/${id}/SYSTEM_PROMPT\\.md`));
        await tsf(...m, "prompt", "--rendered");
        assert.match(await tsf(...m, "traces"), /runs/);
        await tsf(...m, "ui", "toast", "parity");
        await tsf(...m, "compact");
        await tsf(...m, "abort");
      }),
    );
    // Each member kept its own: names, pages, preferences.
    for (const [i, id] of members.entries()) assert.equal(f.team.member(id)!.settings.get().agentName, `Parity${i}`);
    // The team, from the same CLI.
    assert.match(await tsf("team"), /lead\s+Lead \(Lead\)[\s\S]*member-3\s+Member 3/);
    assert.match(await tsf("team", "send", "member-1,member-2", "Compare notes.", "--title", "Parity talk"), /Posted M-\d+ in C-1 "Parity talk"/);
    assert.match(await tsf("conversations"), /C-1\s+open\s+direct/);
    assert.match(await tsf("conversations", "C-1"), /You to Member 1, Member 2/);
    assert.match(await tsf("conversations", "close", "C-1", "--summary", "Notes compared."), /done/);
    await tsf("ui", "member", "member-2");
    await tsf("-m", "member-2", "settings", "set", "member-theme.accent=slot-4", "member-theme.tint=0.06");
    assert.deepEqual(f.team.settings.member("member-2")!.theme, { accent: "slot-4", tint: 0.06 });
    const status = await tsf("status");
    for (const role of ["[Lead] lead", "[Member 1] member-1", "[Member 2] member-2", "[Member 3] member-3"]) assert.ok(status.includes(role), `status shows ${role}`);
    await assert.rejects(tsf("-m", "nope", "status"), /No member nope/);
  } finally {
    await f.close();
  }
});
