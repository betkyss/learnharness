// The SAT switcher: the hotkey opens a 3D stack of the team's cards with the member in front on top; → sends the front
// card to the back, ← brings it back; Enter switches the shell to the front member (its list and its theme); Esc closes;
// a click on a card behind brings it forward; the member chip opens it too.
export const name = "SAT switcher";

const state = (p) =>
  p.evaluate(() => ({
    open: !!document.querySelector(".switcher"),
    front: document.querySelector(".sat-card.front .sat-role")?.textContent.trim(),
    cards: [...document.querySelectorAll(".sat-card")].length,
    chip: document.querySelector(".member-chip .member-role")?.textContent.trim(),
    list: document.querySelector(".list-head .title")?.textContent.trim(),
    accent: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
  }));

export async function run(t) {
  const fails = [];
  const p = await t.open(undefined, "lead");
  let s = await state(p);
  if (s.chip !== "Lead" || s.list !== "Conversations") fails.push(`the Lead opens with its chip and Conversations (chip ${s.chip}, list ${s.list})`);
  const leadAccent = s.accent;
  await p.keyboard.press("Backquote");
  await p.waitForTimeout(450);
  s = await state(p);
  if (!s.open) return [...fails, "Backquote does not open the switcher"];
  if (s.cards !== 4) fails.push(`${s.cards} cards, not 4`);
  if (s.front !== "Lead") fails.push(`the front card is ${s.front}, not the member in front`);
  await p.keyboard.press("ArrowRight");
  await p.waitForTimeout(450);
  if ((await state(p)).front !== "Member 1") fails.push("→ does not bring Member 1 forward");
  await p.keyboard.press("ArrowLeft");
  await p.waitForTimeout(450);
  if ((await state(p)).front !== "Lead") fails.push("← does not bring the Lead back");
  await p.keyboard.press("Backquote");
  await p.waitForTimeout(450);
  if ((await state(p)).front !== "Member 1") fails.push("Backquote again does not move to the next card");
  await p.keyboard.press("Enter");
  await p.waitForTimeout(900);
  s = await state(p);
  if (s.open) fails.push("Enter leaves the switcher open");
  if (s.chip !== "Member 1" || s.list !== "Pages") fails.push(`Enter does not switch to Member 1 (chip ${s.chip}, list ${s.list})`);
  if (s.accent === leadAccent) fails.push("Member 1 wears the Lead's accent");
  await p.click(".member-chip");
  await p.waitForTimeout(450);
  if (!(await state(p)).open) fails.push("the member chip does not open the switcher");
  // A card behind: click its header strip, which shows above the card in front.
  const back = await p.$(".sat-card:not(.front)");
  const box = await back.boundingBox();
  await p.mouse.click(box.x + box.width / 2, box.y + 14);
  await p.waitForTimeout(450);
  const role = await back.evaluate((e) => e.querySelector(".sat-role").textContent.trim());
  if ((await state(p)).front !== role) fails.push(`a click on ${role} behind does not bring it forward`);
  await p.keyboard.press("Escape");
  await p.waitForTimeout(400);
  if ((await state(p)).open) fails.push("Esc does not close the switcher");
  await t.api("POST", "/v1/ui", { action: "member", id: "member-3" });
  await p.waitForTimeout(900);
  if ((await state(p)).chip !== "Member 3") fails.push("tsf_ui member does not bring Member 3 to the front");
  // Member keys inside the switcher: 1 is the Lead, 3 the second member after it.
  await p.keyboard.press("Backquote");
  await p.waitForTimeout(450);
  await p.keyboard.press("3");
  await p.waitForTimeout(900);
  s = await state(p);
  if (s.open || s.chip !== "Member 2") fails.push(`3 in the switcher does not open Member 2 (chip ${s.chip})`);
  await p.keyboard.press("1");
  await p.waitForTimeout(400);
  if ((await state(p)).chip !== "Member 2") fails.push("1 outside the switcher changed the member");
  // The stack sits in the middle of the window, at any size.
  for (const [width, height] of [[1440, 900], [1920, 1080]]) {
    await p.setViewportSize({ width, height });
    await p.keyboard.press("Backquote");
    await p.waitForTimeout(500);
    const box = await p.evaluate(() => {
      const r = [...document.querySelectorAll(".switcher-head, .sat-card")].map((e) => e.getBoundingClientRect());
      const left = Math.min(...r.map((b) => b.left)), right = Math.max(...r.map((b) => b.right));
      const top = Math.min(...r.map((b) => b.top)), bottom = Math.max(...r.map((b) => b.bottom));
      return { dx: (left + right) / 2 - innerWidth / 2, dy: (top + bottom) / 2 - innerHeight / 2, w: right - left };
    });
    if (Math.abs(box.dx) > 40 || Math.abs(box.dy) > 40) fails.push(`${width}x${height}: the stack is off center by ${Math.round(box.dx)}, ${Math.round(box.dy)}`);
    await p.keyboard.press("Escape");
    await p.waitForTimeout(350);
  }
  return fails;
}
