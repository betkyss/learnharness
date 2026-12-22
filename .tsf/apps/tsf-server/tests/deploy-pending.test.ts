import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DEPLOY_PENDING_JOB_ID, type JobRunInfo } from "@tsf/shared";
import { deployDiagnostic, type DeployExecutor, type PendingDeployOutcome } from "../src/factory/deploy.ts";
import { boot, tempDir } from "./domain-boot.ts";

test("the deploy diagnostic keeps the compiler error even when stderr ends in a long warning", () => {
  const key = "synthetic-secret-0123";
  const detail = deployDiagnostic({
    stdout: `plugins/ui-showcase/src/controls.ts(1,25): error TS2305: Missing export. Token ${key}`,
    stderr: "\x1b[33mTurbopack build encountered 1 warning:\x1b[0m\n" + "warning ".repeat(600),
  }, { TEST_API_KEY: key });
  assert.match(detail, /controls\.ts\(1,25\): error TS2305/);
  assert.match(detail, /\[redacted\]/);
  assert.doesNotMatch(detail, /Turbopack|synthetic-secret|\x1b/);
});

test("the code-only job queues one repair after two failures across a restart and allows a manual retry", async () => {
  const head = "abba".repeat(10);
  let online = false;
  let broken = true;
  let builds = 0;
  const executor: DeployExecutor = {
    async probe() { return online; },
    async gitHead() { return head; },
    async merge() { throw new Error("Deploy retries never merge"); },
    async build(root) {
      builds++;
      if (broken) throw new Error("Build step failed: error TS2305");
      mkdirSync(join(root, "dist", "mac-arm64", "LearnHarness.app"), { recursive: true });
    },
    async deploy() { return { status: "ok", output: "Healthy" }; },
  };
  const options = { rootDir: tempDir(), jobsDir: join(import.meta.dirname, "../jobs"), deployExecutor: executor };
  const repairId = `deploy-repair-${head.slice(0, 32)}`;
  const run = async (factory: Awaited<ReturnType<typeof boot>>, status: PendingDeployOutcome["status"]) => {
    const result = await factory.api.call<JobRunInfo>("jobRun", {
      params: { id: DEPLOY_PENDING_JOB_ID },
      body: { waitMs: 2_000 },
    });
    assert.equal(result.status, "done", result.error);
    assert.equal((result.result as PendingDeployOutcome).status, status);
    assert.equal(result.cost, 0);
    assert.deepEqual(result.steps.map((step) => step.kind), ["code"]);
    return result;
  };

  const first = await boot(undefined, options);
  try {
    first.factory.tickets.create({ id: "waiting", title: "Merged upstream sync" });
    first.factory.tickets.markMergedPendingDeploy("waiting", head, "MacBook offline");
    await run(first, "offline");
    assert.equal(builds, 0);
    online = true;
    await run(first, "failed");
    assert.equal(first.factory.tickets.get(repairId), undefined);
  } finally {
    await first.close();
  }

  const resumed = await boot(first.data, options);
  try {
    await run(resumed, "failed");
    const repair = resumed.factory.tickets.get(repairId);
    assert.equal(repair?.status, "queue");
    assert.match(repair?.description ?? "", /error TS2305/);
    assert.match(repair?.description ?? "", /commit-pinned Approve/);
    assert.equal(resumed.factory.tickets.get("waiting")?.status, "pending_deploy");
    assert.match((await run(resumed, "noop")).summary ?? "", /retries are paused/);
    assert.equal(builds, 2);
    assert.equal(resumed.factory.tickets.list().length, 2);

    broken = false;
    const deployed = await resumed.api.call<PendingDeployOutcome>("deployRun", { body: {} });
    assert.deepEqual(deployed.deployedTicketIds, ["waiting"]);
    assert.equal(resumed.factory.tickets.get("waiting")?.deployedCommit, head);
    assert.equal(resumed.factory.tickets.get(repairId)?.status, "done");
    assert.equal(builds, 3);
  } finally {
    await resumed.close();
  }
});
