import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const name = "Upstream question badges and unchanged answer selections";

export async function run(t) {
  if (!existsSync(join(t.root, ".git"))) {
    const git = (...args) => execFileSync("git", args, { cwd: t.root, stdio: "pipe" });
    git("init", "-b", "main-fork");
    git("-c", "user.name=TSF", "-c", "user.email=tsf@example.test", "commit", "--allow-empty", "-m", "initial");
  }
  const page = await t.open();
  page.setDefaultTimeout(6000);
  const id = "upstream-sync-test";
  const path = "/v1/tickets/" + id;
  await t.api("POST", "/v1/tickets", { id, title: "Test upstream choices" });
  await t.send("Ask the test upstream questions");
  const cards = page.locator(".question-card");
  const choices = cards.first().locator(".option-btn");
  await choices.first().waitFor();
  assert.deepEqual(await choices.locator(".option-origin").allTextContents().then(texts => texts.map(s => s.trim())), ["Наше", "Из оригинала"]);
  assert.equal(await choices.locator(".option-origin svg").count(), 2);
  assert.equal(await choices.nth(1).locator(".option-origin").count(), 0);
  await choices.last().locator(".option-origin").click();
  await cards.last().locator(".custom-answer-input").fill("Сохранить масштаб");
  const { gate } = await t.api("GET", path);
  await t.api("PATCH", path + "/option-origins", {
    askedAt: gate.askedAt, origins: [{ questionId: "q2", optionId: "o1", origin: "fork" }],
  });
  await cards.last().getByText("Наше", { exact: true }).waitFor();
  assert.equal(await choices.last().getAttribute("aria-pressed"), "true");
  assert.equal(await cards.last().locator(".custom-answer-input").inputValue(), "Сохранить масштаб");
  await cards.last().locator(".option-btn").first().click();
  await page.getByRole("button", { name: "Send my answers" }).click();
  await page.locator(".qa-summary").waitFor();
  const result = await t.api("GET", path);
  assert.deepEqual(result.gate.answers, [
    { questionId: "q1", selected: ["o3"] },
    { questionId: "q2", selected: ["o1"], custom: "Сохранить масштаб" },
  ]);
  await t.api("DELETE", path);
  return [];
}
