// Esc closes the innermost thing: in the message box it only leaves the box; with nothing focused it closes the open
// page; with the model menu open it only closes the menu.
export const name = "escape";

export async function run(t) {
  const fails = [];
  const created = await t.api("POST", "/v1/pages", { title: "Escape check", html: "<h1>Escape</h1>" });
  const id = created.id ?? created.page?.id;
  const p = await t.open();
  const isOpen = () => p.evaluate(() => !!document.querySelector(".page-stage .page-frame, .page-stage iframe"));
  const open = async () => {
    await t.api("POST", "/v1/ui", { action: "focus", id });
    await p.waitForTimeout(600);
  };
  await open();
  if (!(await isOpen())) return ["the page did not open"];
  await p.locator("textarea[aria-label='Message the agent']").click();
  await p.keyboard.press("Escape");
  await p.waitForTimeout(300);
  if (!(await isOpen())) fails.push("Esc in the message box closed the page");
  if (await p.evaluate(() => document.activeElement?.tagName === "TEXTAREA")) fails.push("Esc did not leave the message box");
  await p.keyboard.press("Escape");
  await p.waitForTimeout(500);
  if (await isOpen()) fails.push("Esc with nothing focused left the page open");
  await open();
  const pick = p.locator(".model-pick").first();
  if (await pick.count()) {
    await pick.click();
    await p.waitForTimeout(300);
    if (!(await p.locator(".model-menu").count())) fails.push("the model menu did not open");
    await p.keyboard.press("Escape");
    await p.waitForTimeout(400);
    if (await p.locator(".model-menu").count()) fails.push("Esc left the model menu open");
    if (!(await isOpen())) fails.push("Esc on the model menu also closed the page");
  }
  return fails;
}
