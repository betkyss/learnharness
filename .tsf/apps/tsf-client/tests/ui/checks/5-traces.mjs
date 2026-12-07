// Settings > Traces: pages of 20, 50 or 100 runs, and a failed tool call that stays on one line in Calls by tool.
export const name = "traces pager";

export async function run(t) {
  const fails = [];
  // A failed tool call (the faux model asks for a theme that does not exist), then enough runs for two pages.
  await t.send("Switch to theme neon");
  for (let i = 0; i < 21; i++) await t.send(`ping ${i}`);
  const p = await t.open({ width: 1440, height: 1000 });
  await p.locator(".page-stage").click({ position: { x: 5, y: 5 } }).catch(() => {});
  await p.keyboard.press("o");
  await p.waitForSelector(".pager");
  await p.locator(".segmented button", { hasText: /^All$/ }).first().click();
  await p.waitForTimeout(800);
  const label = async () => (await p.locator(".pager > .faint").textContent()).trim();
  const total = Number((await label()).match(/of (\d+) runs/)?.[1] ?? 0);
  if (total < 22) return [`only ${total} runs listed`];
  if ((await label()) !== `1 to 20 of ${total} runs`) fails.push(`first page reads "${await label()}"`);
  if ((await p.locator("table.runs > tbody > tr.run").count()) !== 20) fails.push("the first page does not show 20 runs");
  await p.locator(".pager button", { hasText: "Next" }).click();
  await p.waitForTimeout(600);
  if ((await label()) !== `21 to ${Math.min(40, total)} of ${total} runs`) fails.push(`second page reads "${await label()}"`);
  await p.locator(".pager .segmented button", { hasText: "50" }).click();
  await p.waitForTimeout(600);
  if ((await label()) !== `1 to ${Math.min(50, total)} of ${total} runs`) fails.push(`50 per page reads "${await label()}"`);
  const failedRow = p.locator(".breakdown .brow .n", { hasText: "failed" }).first();
  if (!(await failedRow.count())) fails.push("Calls by tool shows no failed call");
  else if (await failedRow.evaluate((e) => e.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(e).lineHeight))) fails.push(`"${(await failedRow.textContent()).trim()}" wraps`);
  return fails;
}
