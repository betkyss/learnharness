// A page's data-rate thumbs stack to 2x and become a rating preference; data-ago and ago charts read as relative time,
// never a date; the Preferences tab (L) shows the rating.
export const name = "ratings and times";

const YEAR = /\b20[2-4]\d\b/;

export async function run(t) {
  const fails = [];
  const now = Date.now();
  const days = Array.from({ length: 7 }, (_, i) => now - (6 - i) * 86_400_000);
  const html = `<div class="stack">
    <div class="card" data-rate="Signups as a line chart"><h3>Signups</h3><div class="chart" data-chart='${JSON.stringify({ type: "line", ago: true, labels: days, values: [3, 5, 4, 8, 6, 9, 12] })}'></div></div>
    <p>Made <span id="made" data-ago="${now - 3 * 3600_000}"></span>, last run <span id="old" data-ago="${now - 86_400_000 * 1.2}"></span></p>
  </div>`;
  const page = await t.api("POST", "/v1/pages", { title: "Ratings", html });
  try {
    const p = await t.open({ width: 1440, height: 1000 });
    await p.locator(".tree-row", { hasText: "Ratings" }).click();
    const frame = p.frameLocator(".page-frame");
    const card = frame.locator(".card[data-rate]");
    await card.waitFor();
    const made = (await frame.locator("#made").textContent())?.trim();
    const old = (await frame.locator("#old").textContent())?.trim();
    // The page kit uses calendar days, including in the first three hours after midnight.
    const expected = await p.evaluate((at) => new Date(at).toDateString() === new Date().toDateString() ? "3h ago" : "yesterday", now - 3 * 3600_000);
    if (made !== expected) fails.push(`data-ago reads "${made}", expected "${expected}"`);
    if (!/^(yesterday|2 days ago)$/.test(old ?? "")) fails.push(`data-ago a day back reads "${old}"`);
    const labels = (await frame.locator(".chart svg text").allTextContents()).filter((s) => /ago|today/.test(s));
    if (!labels.includes("today") || !labels.some((l) => l === "6d ago")) fails.push(`ago chart labels: ${labels.join(", ")}`);
    const pageText = await frame.locator("body").innerText();
    if (YEAR.test(pageText)) fails.push(`the page shows a year: ${pageText.match(YEAR)[0]}`);
    await card.hover();
    const up = card.locator(".tsf-rate button.up");
    await up.click();
    await up.click();
    let weight;
    for (let i = 0; i < 40 && weight !== 2; i++) {
      await p.waitForTimeout(100);
      weight = (await t.api("GET", "/v1/preferences")).find((x) => x.source === "rating" && x.page?.id === page.id)?.weight;
    }
    if (weight !== 2) fails.push(`two thumbs up saved weight ${weight}, not 2`);
    const shown = (await up.textContent())?.trim();
    if (shown !== "2x") fails.push(`the thumb shows "${shown}", not 2x`);
    await p.locator(".page-stage").click({ position: { x: 5, y: 5 } }).catch(() => {});
    await p.keyboard.press("l");
    const row = p.locator(".pref-row", { hasText: "Signups as a line chart" });
    await row.waitFor({ timeout: 5000 }).catch(() => fails.push("the Preferences tab does not list the rating"));
    if ((await row.count()) && !(await row.innerText()).includes("+2x")) fails.push("the Preferences tab does not show +2x");
  } finally {
    for (const pref of await t.api("GET", "/v1/preferences")) await t.api("DELETE", `/v1/preferences/${pref.id}`);
    await t.api("DELETE", `/v1/pages/${page.id}`);
  }
  return fails;
}
