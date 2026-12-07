export const name = "per-grade providers and full model names";

export async function run(t) {
  const saved = await t.api("GET", "/v1/settings");
  const fails = [];
  try {
    const p = await t.open({ width: 1440, height: 900 });
    await p.locator(".page-stage").click({ position: { x: 5, y: 5 } });
    await p.keyboard.press("m");
    const toggle = p.getByRole("switch", { name: "Full Model Names" });
    if (await toggle.getAttribute("aria-checked") !== "false") fails.push("Full Model Names should start off");
    if (await p.getByLabel("Provider for A", { exact: true }).count()) fails.push("provider editor shown with tiers on");
    await toggle.click();
    const model = p.getByLabel("Model for A", { exact: true });
    const provider = p.getByLabel("Provider for A", { exact: true });
    if (await model.inputValue() !== "gemini-4-hydrogen") fails.push("wrong default for A");
    await provider.selectOption("openrouter");
    await p.locator('input[aria-label="Model for A"]').waitFor();
    if (!(await model.inputValue()).includes("/")) fails.push("OpenRouter switch did not pick a vendor/model ID");
    for (const id of ["openai-codex", "antigravity"]) {
      const stack = saved.models.stack.map((row) => row.grade === "A" ? { ...row, provider: id, model: "custom-current" } : row);
      await t.api("PATCH", "/v1/settings", { models: { stack } });
      await p.waitForFunction((id) =>
        document.querySelector('select[aria-label="Provider for A"]')?.value === id &&
        document.querySelector('select[aria-label="Model for A"]')?.value === "custom-current", id);
      if (await model.locator("option").count() < 2) fails.push(id + " did not offer catalog models");
    }
    const headings = await p.locator(".cards .card h4").allTextContents();
    if (headings.at(-1) !== "Full Model Names") fails.push("Full Model Names must be the last card");
    return fails;
  } finally {
    await t.api("PATCH", "/v1/settings", { models: saved.models });
  }
}
