// Proof tooling: screenshot step validation, external proof path resolution, duplicate-frame warnings.
import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { FactoryDeps } from "../src/factory/deps.ts";
import { duplicateProofWarning, validateSteps } from "../harness_engineering/kanban/tools/screenshot.ts";
import { resolveExternalProof } from "../harness_engineering/kanban/tools/tickets.ts";
import { tempDir } from "./domain-boot.ts";

test("validateSteps rejects incomplete steps and accepts valid ones", () => {
  assert.equal(validateSteps(undefined), undefined);
  assert.equal(
    validateSteps([
      { type: "click", selector: "text=Settings" },
      { type: "fill", selector: "#key", value: "abc" },
      { type: "press", value: "Escape" },
      { type: "wait_ms", ms: 200 },
    ]),
    undefined,
  );
  assert.match(validateSteps([{ type: "click" }]) ?? "", /step 1 \(click\) needs selector/);
  assert.match(validateSteps([{ type: "fill", selector: "#k" }]) ?? "", /needs value/);
  assert.match(validateSteps([{ type: "press" }]) ?? "", /needs value/);
  assert.match(validateSteps([{ type: "wait_ms", ms: 99_999 }]) ?? "", /needs ms/);
});

test("resolveExternalProof allows /tmp and .worktrees/<id>/ files and blocks everything else, including symlink escapes", () => {
  const root = tempDir("tsf-proof-root-");
  fs.mkdirSync(join(root, ".worktrees", "add-new-api"), { recursive: true });
  const wtFile = join(root, ".worktrees", "add-new-api", "shot.png");
  fs.writeFileSync(wtFile, "x");
  const outside = join(root, "secret.png");
  fs.writeFileSync(outside, "x");
  const tmpFile = join("/tmp", `tsf-proof-${process.pid}.png`);
  fs.writeFileSync(tmpFile, "x");
  const link = join(root, ".worktrees", "add-new-api", "link.png");
  fs.symlinkSync(outside, link);
  try {
    assert.ok(resolveExternalProof(wtFile, root).endsWith("shot.png"));
    assert.ok(resolveExternalProof(".worktrees/add-new-api/shot.png", root).endsWith("shot.png"));
    assert.ok(resolveExternalProof(tmpFile, root).endsWith(".png"));
    assert.throws(() => resolveExternalProof(outside, root), /must live under/);
    assert.throws(() => resolveExternalProof(link, root), /must live under/);
    assert.throws(() => resolveExternalProof(join(root, ".worktrees", "x.png"), root), /does not exist|must live under/);
    assert.throws(() => resolveExternalProof("/tmp/nope-does-not-exist.png", root), /does not exist/);
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});

test("duplicateProofWarning flags byte-identical frames only", () => {
  const dataDir = tempDir("tsf-proof-data-");
  fs.mkdirSync(join(dataDir, "images"), { recursive: true });
  const a = Buffer.from("frame-a");
  fs.writeFileSync(join(dataDir, "images", "proof-aaaa.png"), a);
  const deps = {
    config: { paths: { dataDir } },
    tickets: { get: () => ({ proofs: [{ id: "p1", file: "proof-aaaa.png", caption: "Settings dialog" }] }) },
  } as unknown as FactoryDeps;
  assert.match(duplicateProofWarning(deps, "t", a) ?? "", /byte-identical.*p1/);
  assert.equal(duplicateProofWarning(deps, "t", Buffer.from("frame-b")), undefined);
});
