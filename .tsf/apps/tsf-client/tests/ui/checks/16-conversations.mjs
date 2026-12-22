// The Lead's list is Conversations: its empty state, then a conversation the team started, opened in the center as a
// thread with each sender's role chip, and the engineer posting into it. A member's transcript shows the team message
// as a collapsed source row from the Lead.
export const name = "conversations";

export async function run(t) {
  const fails = [];
  const p = await t.open(undefined, "lead");
  const empty = await p.evaluate(() => document.querySelector(".page-stage .empty h2")?.textContent.trim());
  if (!/Ask your Lead to get the team working/.test(empty ?? "")) fails.push(`the Lead's empty center reads "${empty}"`);
  await t.at("lead").send("ask member-1 and member-2 to build a one-card page saying what they could specialize in");
  await p.waitForTimeout(1500);
  const rows = await p.$$eval(".conv-row .conv-title", (els) => els.map((e) => e.textContent.trim()));
  if (rows[0] !== "Faux task") return [...fails, `the list shows ${JSON.stringify(rows)}`];
  await p.keyboard.press("1");
  await p.waitForTimeout(800);
  const thread = await p.$$eval(".conv-msg .role-chip", (els) => els.map((e) => e.textContent.trim()));
  if (thread[0] !== "Lead" || thread.length < 3) fails.push(`the thread's senders are ${JSON.stringify(thread)}`);
  await p.fill(".conv-input textarea", "Engineer here.");
  await p.keyboard.press("Enter");
  await p.waitForTimeout(1200);
  const last = await p.$$eval(".conv-msg", (els) => els.at(-1)?.textContent ?? "");
  if (!/Engineer here\./.test(last)) fails.push("the engineer's post does not show in the thread");
  // @ opens the member picker; Enter picks; the post reaches only who it mentions, shown in that member's accent.
  await p.click(".conv-input textarea");
  await p.keyboard.type("@mem");
  await p.waitForTimeout(200);
  const options = await p.$$eval(".mention-option .mention-label", (els) => els.map((e) => e.textContent.trim()));
  if (options.join() !== "@Member-1,@Member-2,@Member-3") fails.push(`@mem offers ${JSON.stringify(options)}`);
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  await p.keyboard.type("how is the card going?");
  const typed = await p.inputValue(".conv-input textarea");
  if (typed !== "@Member-2 how is the card going?") fails.push(`the picker wrote "${typed}"`);
  const reaches = await p.$$eval(".conv-to .role-chip", (els) => els.map((e) => e.textContent.trim()));
  if (reaches.join() !== "Member 2") fails.push(`the post shows it reaches ${JSON.stringify(reaches)}`);
  await p.keyboard.press("Enter");
  await p.waitForTimeout(1200);
  const mention = await p.$$eval(".conv-msg .mention", (els) => els.map((e) => e.textContent.trim()));
  if (!mention.includes("@Member-2")) fails.push("the mention is not highlighted in the thread");
  const sent = await t.api("GET", "/v1/team/conversations/C-1");
  if (sent.messages.at(-1).to.join() !== "member-2") fails.push(`the mention reached ${sent.messages.at(-1).to.join(", ")}`);
  // The filter is a nav bar item in the list's bar, full width after Unselect.
  const filter = await p.evaluate(() => {
    const item = document.querySelector(".list-head .bar-conversationFilter");
    return item ? { full: item.classList.contains("w-full"), labels: [...item.querySelectorAll("button")].map((b) => b.textContent.trim()) } : null;
  });
  if (!filter?.full || filter.labels.length !== 4) fails.push(`the conversation filter nav item is ${JSON.stringify(filter)}`);
  // Archive takes it out of the list; Settings > Team > Conversations keeps it.
  await p.click('button[aria-label^="Archive"]');
  await p.waitForTimeout(800);
  if ((await p.$$(".conv-row")).length) fails.push("an archived conversation stays in the list");
  await p.keyboard.press("v");
  await p.waitForTimeout(700);
  const settings = await p.evaluate(() => ({
    tab: document.querySelector(".modal-body h3")?.textContent.trim(),
    rows: [...document.querySelectorAll(".lead-conv-row")].map((r) => r.textContent),
    lead: [...document.querySelectorAll(".nav-group")].map((g) => g.textContent.trim()),
  }));
  if (settings.tab !== "Conversations" || !settings.rows.some((r) => /archived/.test(r))) fails.push(`Settings > Team > Conversations shows ${JSON.stringify(settings)}`);
  await p.click(".lead-conv-row button:has-text('Unarchive')");
  await p.waitForTimeout(600);
  await p.keyboard.press("Escape");
  await p.waitForTimeout(400);
  if (!(await p.$$(".conv-row")).length) fails.push("Unarchive does not bring it back to the list");
  const m1 = await t.open(undefined, "member-1");
  const chip = await m1.evaluate(() => [...document.querySelectorAll(".msg .source .chip")].map((e) => e.textContent.trim()));
  if (!chip.some((c) => /^From Lead in C-1$/.test(c))) fails.push(`member-1's transcript shows ${JSON.stringify(chip)}`);
  return fails;
}
