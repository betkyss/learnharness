// The center with no pages, and with no page open: LEARNHARNESS FACTORY above the text, inside the panel, suggestions
// shortest first in both. A fresh browser opens nothing. Gone once a page is open.
export const name = "empty state";

const measure = (p) =>
  p.evaluate(() => {
    const label = document.querySelector(".page-stage .empty-label");
    if (!label) return { shown: false };
    const box = label.getBoundingClientRect();
    const stage = document.querySelector(".page-stage").getBoundingClientRect();
    const h2 = document.querySelector(".page-stage .empty h2").getBoundingClientRect();
    return {
      shown: true,
      text: label.textContent.trim(),
      inside: box.left >= stage.left - 1 && box.right <= stage.right + 1,
      above: box.bottom <= h2.top,
      lines: Math.round(box.height / parseFloat(getComputedStyle(label).lineHeight)),
      suggestions: [...document.querySelectorAll(".page-stage .suggestion")].map((b) => b.textContent.trim()),
    };
  });

export async function run(t) {
  const fails = [];
  for (const [width, height, oneLine] of [[1440, 900, true], [900, 700, false]]) {
    const p = await t.open({ width, height });
    const m = await measure(p);
    if (!m.shown) { fails.push(`${width}: no LEARNHARNESS FACTORY with no pages`); continue; }
    if (m.text !== "LEARNHARNESS FACTORY") fails.push(`${width}: the label reads "${m.text}"`);
    if (!m.inside) fails.push(`${width}: the label crosses the center panel's edge`);
    if (!m.above) fails.push(`${width}: the label is not above the heading`);
    if (oneLine && m.lines !== 1) fails.push(`${width}: the label takes ${m.lines} lines`);
    const lengths = m.suggestions.map((s) => s.length);
    if (lengths.length !== 3 || lengths.some((n, i) => i && n < lengths[i - 1])) fails.push(`${width}: suggestions are not shortest first (${lengths.join(", ")})`);
  }
  const created = await t.api("POST", "/v1/pages", { title: "Empty state check", html: "<h1>Check</h1>" });
  const id = created.id ?? created.page?.id;
  const p = await t.open();
  // A fresh browser opens nothing: the center starts on its empty state, with the same first requests.
  const start = await measure(p);
  if (!start.shown) fails.push("a fresh browser opened a page instead of the empty center");
  else if (start.suggestions.length !== 3) fails.push(`no page open shows ${start.suggestions.length} suggestions, not 3`);
  await t.api("POST", "/v1/ui", { action: "focus", id });
  await p.waitForTimeout(600);
  if ((await measure(p)).shown) fails.push("LEARNHARNESS FACTORY still shows with a page open");
  await t.api("POST", "/v1/ui", { action: "unfocus" });
  await p.waitForTimeout(600);
  if (!(await measure(p)).shown) fails.push("no LEARNHARNESS FACTORY with pages but none open");
  return fails;
}
