// Settings > Cron: cron prompts and cron jobs sit in their own sections; View all opens a long prompt and Show less
// closes it; New cron prompt offers Every minute.
export const name = "cron cards";

export async function run(t) {
  const fails = [];
  const prompt = ["## Purpose", "", "A long prompt to fold.", "", "## Workflow", "", ...Array.from({ length: 30 }, (_, i) => `${i + 1}. Step ${i + 1} of the job.`)].join("\n");
  const job = await t.api("POST", "/v1/cron", { name: "Long prompt", schedule: "0 9 * * *", prompt, enabled: false });
  try {
    const p = await t.open({ width: 1440, height: 1000 });
    await p.locator(".page-stage").click({ position: { x: 5, y: 5 } }).catch(() => {});
    await p.keyboard.press("r");
    const card = p.locator(".card", { hasText: "Long prompt" });
    await card.waitFor();
    await p.waitForTimeout(700); // the card's enter transition
    const height = () => card.locator(".cron-prompt").evaluate((e) => Math.round(e.getBoundingClientRect().height));
    const folded = await height();
    const labels = (await card.locator(".actions button").allTextContents()).map((s) => s.trim());
    if (labels.join(",") !== "Run now,View all,Edit,Delete") fails.push(`card buttons: ${labels.join(", ")}`);
    await card.locator("button", { hasText: "View all" }).click();
    await p.waitForTimeout(300);
    const open = await height();
    if (open <= folded) fails.push(`View all does not grow the prompt (${folded}px to ${open}px)`);
    await card.locator("button", { hasText: "Show less" }).click();
    await p.waitForTimeout(300);
    const back = await height();
    if (Math.abs(back - folded) > 2) fails.push(`Show less does not fold the prompt back (${folded}px, then ${open}px, then ${back}px)`);
    const sections = (await p.locator(".cron-section .section-head h4").allTextContents()).map((s) => s.trim());
    if (sections.join(",") !== "Cron Prompts,Cron Jobs") fails.push(`cron sections: ${sections.join(", ")}`);
    if (!(await p.locator(".cron-section", { hasText: "Cron Prompts" }).locator(".card", { hasText: "Long prompt" }).count())) fails.push("the cron prompt is not in Cron Prompts");
    await p.locator("button", { hasText: "New cron prompt" }).click();
    await p.waitForTimeout(300);
    if (!(await p.locator("button", { hasText: "Every minute" }).count())) fails.push("New cron prompt has no Every minute preset");
  } finally {
    await t.api("DELETE", `/v1/cron/${job.id}`);
  }
  return fails;
}
