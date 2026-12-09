// Nothing in the factory's own UI shows a calendar date: the main screen and every settings tab, after the agent has
// worked, a cron prompt ran and a subagent ran. Relative times and clock times only.
export const name = "no dates";

// A year this lesson could be watched in, a month and a day, or a numeric date. Limits like "2000 characters" are not years.
const DATE = /\b20[2-4]\d\b|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.? \d{1,2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/;
const TABS = ["s", "c", "m", "p", "t", "r", "j", "g", "l", "o", "e", "h", "a", "n", "?"];

export async function run(t) {
  const fails = [];
  await t.send("run echo hello");
  await t.api("POST", "/v1/subagents", { name: "Dateless", prompt: "Say hi.", model: "C", waitMs: 10_000 });
  const p = await t.open({ width: 1440, height: 1000 });
  await p.waitForTimeout(800);
  const main = await p.locator(".app").innerText();
  if (DATE.test(main)) fails.push(`the main screen shows "${main.match(DATE)[0]}"`);
  for (const key of TABS) {
    await p.keyboard.press("Escape");
    await p.keyboard.press("Escape");
    await p.keyboard.press(key);
    await p.waitForTimeout(350);
    const text = await p.locator(".modal-body").innerText().catch(() => "");
    if (!text.trim()) fails.push(`settings tab ${key} did not open`);
    const hit = text.match(DATE);
    if (hit) fails.push(`settings tab ${key} shows "${hit[0]}"`);
  }
  return fails;
}
