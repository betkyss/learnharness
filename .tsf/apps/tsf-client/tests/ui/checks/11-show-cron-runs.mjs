// Settings > Cron has the Show Cron Runs switch, off by default; it flips the setting both ways. (A skipped run's line
// needs a gate, which only a Running Factory has: the server test covers the count.)
export const name = "show cron runs switch";

export async function run(t) {
  const fails = [];
  const p = await t.open({ width: 1440, height: 900 });
  await p.locator(".page-stage").click({ position: { x: 5, y: 5 } }).catch(() => {});
  await p.keyboard.press("r");
  const sw = p.locator("button.switch[aria-label='Show Cron Runs']");
  await sw.waitFor({ timeout: 5000 });
  if ((await sw.getAttribute("aria-checked")) !== "false") fails.push("the switch does not start off");
  await sw.click();
  await p.waitForTimeout(500);
  if (!(await t.api("GET", "/v1/settings")).showCronRuns) fails.push("turning it on did not save");
  if ((await sw.getAttribute("aria-checked")) !== "true") fails.push("the switch does not show on");
  await sw.click();
  await p.waitForTimeout(500);
  if ((await t.api("GET", "/v1/settings")).showCronRuns) fails.push("turning it off did not save");
  return fails;
}
