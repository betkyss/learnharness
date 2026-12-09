// The context bar in the agent bar at every width: its markers clear the bar's bottom edge and nothing is clipped.
export const name = "context bar room";

export async function run(t) {
  const fails = [];
  const { navBars } = await t.api("GET", "/v1/settings");
  try {
    for (const width of ["full", "half", "small"]) {
      await t.api("PATCH", "/v1/settings", { navBars: { agent: [{ id: "spacer" }, { id: "compact" }, { id: "contextBar", width }] } });
      const p = await t.open({ width: 1280, height: 600 });
      await p.waitForSelector(".agent-head .context-bar");
      const m = await p.evaluate(() => {
        const head = document.querySelector(".agent-head");
        const bottoms = [...head.querySelectorAll(".context-bar, .marker")].map((e) => e.getBoundingClientRect().bottom);
        return { gap: Math.round(head.getBoundingClientRect().bottom - 1 - Math.max(...bottoms)), clipped: head.scrollHeight > head.clientHeight + 1 };
      });
      if (m.gap < 2) fails.push(`${width}: ${m.gap}px under the markers`);
      if (m.clipped) fails.push(`${width}: the agent bar clips its content`);
    }
  } finally {
    await t.api("PATCH", "/v1/settings", { navBars });
  }
  return fails;
}
