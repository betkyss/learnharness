// Run from the old apps/tsf-server directory, with all storage redirected to a disposable fake instance.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";

const root = mkdtempSync(join(tmpdir(), "tsf2-drain-"));
const data = join(root, "data");
const probe = createServer();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const port = String(probe.address().port);
await new Promise(resolve => probe.close(resolve));
const env = {
  HOME:root, PATH:process.env.PATH, TSF_PROVIDER:"faux", TSF_ENV_FILE:"none", PI_OFFLINE:"1",
  TSF_ROOT:root, TSF_DATA_DIR:data, TSF_SETTINGS:join(root,"settings.json"),
  TSF_HOST:"127.0.0.1", TSF_PORT:port, TSF_TOKEN:randomUUID(),
};
const request = (path, method = "GET") => fetch("http://127.0.0.1:" + port + "/v1/" + path,
  { method, headers: { authorization: "Bearer " + env.TSF_TOKEN }, signal: AbortSignal.timeout(2000) });
try {
  for (const restart of [false, true]) {
    const child = spawn(process.execPath, [join(import.meta.dirname,"tsf2-drain.mjs")], {env, stdio:"ignore"});
    const finished = once(child, "exit");
    try {
      let health;
      for (let i=0; i<200 && child.exitCode === null; i++) {
        health = await request("health").catch(() => undefined);
        if (health?.status === (restart ? 503 : 200)) break;
        await delay(50);
      }
      assert.equal(health?.status, restart ? 503 : 200);
      const lock = join(data,"agent.sqlite.lock");
      if (restart) {
        assert.equal(existsSync(lock), false);
      } else {
        assert.equal(existsSync(lock), true);
        const before = await (await request("cron")).json();
        writeFileSync(join(data,"pause-for-migration"), "");
        assert.equal((await request("tickets","POST")).status,503);
        assert.equal((await request("state")).headers.get("x-tsf-migration"),"paused");
        assert.deepEqual(await (await request("cron")).json(),before);
      }
    } finally {
      child.kill("SIGTERM");
      const timeout = setTimeout(() => child.kill("SIGKILL"),5000);
      await finished;
      clearTimeout(timeout);
    }
  }
  console.log("TSF-2 pause, retained schedule, blocked writes and paused restart passed");
} finally { rmSync(root,{recursive:true,force:true}); }
