// A cron run's kick-off shows in the agent panel as one collapsed row (the job and its first line); a click opens the
// full prompt and a second click closes it.
export const name = "cron kick-off entry";

export async function run(t) {
  const fails = [];
  const prompt = ["## Purpose", "", "Say that the check ran.", "", "## Workflow", "", "1. Reply in one sentence."].join("\n");
  const job = await t.api("POST", "/v1/cron", { name: "Kick-off check", schedule: "0 9 * * *", prompt, enabled: false });
  try {
    await t.api("POST", `/v1/cron/${job.id}/run`, { waitMs: 30_000 });
    const p = await t.open({ width: 1440, height: 900 });
    const entry = p.locator(".msg.user.from-source", { hasText: "Kick-off check" }).last();
    await entry.waitFor({ timeout: 10_000 });
    const row = entry.locator(".cron-entry");
    if (!(await row.count())) return ["the cron run shows no collapsed entry"];
    if ((await row.textContent()).trim() !== "Say that the check ran.") fails.push(`the collapsed row reads "${(await row.textContent()).trim()}"`);
    if (await entry.locator(".cron-text").count()) fails.push("the full prompt shows before a click");
    await row.click();
    await p.waitForTimeout(200);
    if (!(await entry.locator(".cron-text").count())) fails.push("a click does not open the full prompt");
    else if (!(await entry.locator(".cron-text").textContent()).includes("Reply in one sentence")) fails.push("the opened prompt is not the job's");
    await row.click();
    await p.waitForTimeout(200);
    if (await entry.locator(".cron-text").count()) fails.push("a second click does not close it");
  } finally {
    await t.api("DELETE", `/v1/cron/${job.id}`);
  }
  return fails;
}
