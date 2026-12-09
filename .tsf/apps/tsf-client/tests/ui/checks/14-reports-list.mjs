// A configured factory's list: settings pages.label and folders off turn pages into a feed (newest first, a tag chip and
// a headline per row, no New folder), the empty states drop the Empty Factory's label, and settings.brand puts the
// product's icon in the top bar and the browser tab.
export const name = "reports list";

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0071e3"/></svg>';

export async function run(t) {
  const fails = [];
  const before = await t.api("GET", "/v1/settings");
  await t.api("PATCH", "/v1/settings", { pages: { label: "Reports", folders: false }, brand: { icon: ICON, favicon: ICON } });
  const older = await t.api("POST", "/v1/pages", { title: "Daily report", html: "<p>older</p>", tag: "daily", headline: "Errors doubled over ten days" });
  await new Promise((r) => setTimeout(r, 20));
  const newer = await t.api("POST", "/v1/pages", { title: "Mobile upgrades", html: "<p>newer</p>", tag: "question", headline: "Phones stop at the card form" });
  try {
    const p = await t.open({ width: 1440, height: 1000 });
    const head = (await p.locator(".list-head .title").textContent())?.trim();
    if (head !== "Reports") fails.push(`the list head reads "${head}", not Reports`);
    const rows = p.locator(".tree-row.rich");
    await rows.first().waitFor({ timeout: 5000 }).catch(() => fails.push("no rich rows"));
    const first = (await rows.first().locator(".name").textContent())?.trim();
    if (first !== "Mobile upgrades") fails.push(`newest first: the first row is "${first}"`);
    if (!(await rows.first().innerText()).includes("Phones stop at the card form")) fails.push("the row has no headline");
    if ((await rows.first().locator(".chip").textContent())?.trim() !== "question") fails.push("the row has no tag chip");
    if (await p.locator('[aria-label="New folder"]').count()) fails.push("New folder shows with folders off");
    if ((await p.locator(".topbar img.brand-app").count()) !== 1) fails.push("the top bar has no product icon");
    const favicon = await p.evaluate(() => document.querySelector('link[rel="icon"]')?.getAttribute("href") ?? "");
    if (!favicon.includes(encodeURIComponent("#0071e3"))) fails.push("the tab icon is not the brand favicon");
    // The center fades from its first empty state to the configured one.
    await p.locator(".page-stage", { hasText: "No report open" }).waitFor({ timeout: 5000 }).catch(() => {});
    const center = await p.locator(".page-stage").innerText();
    if (/EMPTY FACTORY/.test(center)) fails.push("a configured factory's center still says EMPTY FACTORY");
    if (!/No report open/.test(center)) fails.push(`the center reads "${center.slice(0, 80)}"`);
  } finally {
    await t.api("DELETE", `/v1/pages/${older.id}`);
    await t.api("DELETE", `/v1/pages/${newer.id}`);
    await t.api("PATCH", "/v1/settings", { pages: before.pages, brand: before.brand });
  }
  return fails;
}
