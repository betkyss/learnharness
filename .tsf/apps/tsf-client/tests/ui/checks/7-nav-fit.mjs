// Every nav item, at every item width, in every bar, at several window and panel widths: nothing crosses its bar's
// padding box, no bar scrolls or spills, and no bar takes over half the window.
export const name = "nav bars fit";

const LAYOUTS = [
  { vw: 1280, list: 200, agent: 360 },
  { vw: 1280, list: 264, agent: 460 },
  { vw: 1440, list: 480, agent: 700 },
  { vw: 1024, list: 220, agent: 380 },
];

const measure = (p) =>
  p.evaluate(() => {
    document.querySelectorAll(".context-figures strong").forEach((e) => (e.textContent = "999.9k"));
    const fails = [];
    for (const h of document.querySelectorAll(".topbar, .list-head, .page-head, .agent-head")) {
      const hr = h.getBoundingClientRect();
      if (hr.width < 50) continue;
      const hs = getComputedStyle(h);
      const bar = h.className.split(" ")[0];
      const L = hr.left + parseFloat(hs.paddingLeft) - 1;
      const R = hr.right - parseFloat(hs.paddingRight) + 1;
      for (const item of h.querySelectorAll(".bar-item")) {
        const ir = item.getBoundingClientRect();
        const id = [...item.classList].find((c) => c.startsWith("bar-") && c !== "bar-item");
        if (ir.left < L || ir.right > R) fails.push(`${bar} ${id}: outside the bar`);
        for (const el of item.querySelectorAll("*")) {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          let clipped = false;
          for (let a = el.parentElement; a && a !== item; a = a.parentElement) if (getComputedStyle(a).overflowX !== "visible") { clipped = true; break; }
          if (clipped) continue;
          if (r.left < ir.left - 1 || r.right > ir.right + 1) { fails.push(`${bar} ${id}: ${el.tagName.toLowerCase()} spills out of the item`); break; }
        }
      }
      if (h.scrollWidth > h.clientWidth + 1) fails.push(`${bar}: scrolls sideways`);
      if (hs.overflowY === "visible" && h.scrollHeight > h.clientHeight + 1) fails.push(`${bar}: rows spill below`);
      if (hr.height > innerHeight / 2 + 1) fails.push(`${bar}: over half the window tall`);
      const next = h.nextElementSibling;
      if (next && next.getBoundingClientRect().height && next.getBoundingClientRect().top < hr.bottom - 1) fails.push(`${bar}: overlaps what follows`);
    }
    return fails;
  });

export async function run(t) {
  const fails = [];
  const { navBars } = await t.api("GET", "/v1/settings");
  const all = [...new Set(Object.values(navBars).flat().map((i) => i.id).filter((id) => id !== "spacer"))];
  const page = await t.api("POST", "/v1/pages", { title: "A page with a fairly long title for the sweep", html: "<h1>Sweep</h1>" });
  const p = await t.open({ width: 1280, height: 800 });
  try {
    for (const bar of ["pages", "center", "agent", "global"]) {
      for (const width of ["small", "half", "full"]) {
        const bars = { global: [], pages: [], center: [], agent: [] };
        bars[bar] = all.map((id) => ({ id, width, visible: true }));
        await t.api("PATCH", "/v1/settings", { navBars: bars });
        for (const l of LAYOUTS) {
          await p.setViewportSize({ width: l.vw, height: 800 });
          await p.evaluate((l) => {
            localStorage.setItem("tsf.listWidth", String(l.list));
            localStorage.setItem("tsf.agentWidth", String(l.agent));
          }, l);
          await p.reload({ waitUntil: "load" });
          await p.waitForSelector(".list-head", { timeout: 15_000 });
          await t.api("POST", "/v1/ui", { action: "focus", id: page.id ?? page.page?.id });
          await p.waitForTimeout(450);
          for (const f of await measure(p)) fails.push(`${bar}/${width} at ${l.vw} (list ${l.list}, agent ${l.agent}): ${f}`);
        }
      }
    }
  } finally {
    await t.api("PATCH", "/v1/settings", { navBars });
  }
  return fails;
}
