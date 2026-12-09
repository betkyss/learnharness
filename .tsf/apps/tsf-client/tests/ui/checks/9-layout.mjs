// The panels you close stay closed after a reload, and so does a closed page.
export const name = "layout survives a reload";

const shown = (p) =>
  p.evaluate(() => {
    const main = document.querySelector(".main");
    return { list: !main.classList.contains("no-list"), page: !main.classList.contains("no-page"), agent: !main.classList.contains("no-agent") };
  });

export async function run(t) {
  const fails = [];
  const p = await t.open();
  await p.locator(".page-stage").click({ position: { x: 5, y: 5 } }).catch(() => {});
  await p.keyboard.press("[");
  await p.waitForTimeout(400);
  const before = await shown(p);
  if (before.list) return ["[ did not close the list"];
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector(".agent-head");
  await p.waitForTimeout(500);
  const after = await shown(p);
  if (after.list) fails.push("the list opened again after a reload");
  if (!after.page || !after.agent) fails.push(`the other panels changed: ${JSON.stringify(after)}`);
  await p.keyboard.press("[");
  await p.waitForTimeout(300);
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector(".agent-head");
  await p.waitForTimeout(500);
  if (!(await shown(p)).list) fails.push("the list did not stay open after opening it again");
  return fails;
}
