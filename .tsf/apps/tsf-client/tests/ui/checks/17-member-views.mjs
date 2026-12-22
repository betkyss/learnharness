// Each member keeps its own arrangement: which panels show, the widths, what is open. The URL names the member in
// front and its open item, and a link opens it.
export const name = "member views and links";

const shape = (p) =>
  p.evaluate(() => ({
    chip: document.querySelector(".member-chip .member-role")?.textContent.trim(),
    agent: !document.querySelector(".main").classList.contains("no-agent"),
    url: location.search,
  }));

export async function run(t) {
  const fails = [];
  const page = await t.api("POST", "/v1/pages", { title: "Views check", html: "<p>check</p>" });
  const p = await t.open(undefined, "member-1");
  await t.api("POST", "/v1/ui", { action: "focus", id: page.id });
  await p.waitForTimeout(600);
  let s = await shape(p);
  if (!s.url.includes("m=member-1") || !s.url.includes(`open=${page.id}`)) fails.push(`the URL is "${s.url}" with ${page.id} open on member-1`);
  await p.keyboard.press("]");
  await p.waitForTimeout(400);
  if ((await shape(p)).agent) fails.push("] did not close the agent");
  await t.api("POST", "/v1/ui", { action: "member", id: "lead" });
  await p.waitForTimeout(900);
  s = await shape(p);
  if (s.chip !== "Lead" || !s.agent) fails.push(`the Lead does not keep its own panels (chip ${s.chip}, agent ${s.agent})`);
  if (!s.url.includes("m=lead") || s.url.includes("open=")) fails.push(`the Lead's URL is "${s.url}"`);
  await t.api("POST", "/v1/ui", { action: "member", id: "member-1" });
  await p.waitForTimeout(900);
  s = await shape(p);
  if (s.agent) fails.push("member-1 lost its arrangement: the agent shows again");
  if (!s.url.includes(`open=${page.id}`)) fails.push(`member-1 lost its open page: "${s.url}"`);
  // A link opens the member and the item.
  const q = await t.open(undefined, "lead");
  await q.goto(`${t.base}/?m=member-1&open=${page.id}`);
  await q.waitForSelector(".agent-head", { timeout: 15000 });
  await q.waitForTimeout(900);
  const linked = await q.evaluate(() => ({ chip: document.querySelector(".member-chip .member-role")?.textContent.trim(), title: document.querySelector(".page-head .title")?.textContent.trim() }));
  if (linked.chip !== "Member 1" || linked.title !== "Views check") fails.push(`a link opened ${JSON.stringify(linked)}`);
  return fails;
}
