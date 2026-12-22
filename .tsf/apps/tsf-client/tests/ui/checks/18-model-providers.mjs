export const name = "per-grade providers and full model names";

export async function run(t) {
  const saved = await t.api("GET", "/v1/settings");
  const fails = [];
  try {
    // Start with subscriptions only. OpenRouter stays visible while any grade uses it.
    const subscriptions = [
      { grade: "S", provider: "openai-codex", model: "gpt-6.2-astra", thinking: "xhigh" },
      { grade: "A", provider: "antigravity", model: "gemini-4-hydrogen", thinking: "high" },
    ];
    await t.api("PATCH", "/v1/settings", { models: { stack: subscriptions } });
    const p = await t.open({ width: 1440, height: 900 });
    await p.locator(".page-stage").click({ position: { x: 5, y: 5 } });
    await p.keyboard.press("m");
    const toggle = p.getByRole("switch", { name: "Full Model Names" });
    if ((await toggle.getAttribute("aria-checked")) !== "false") fails.push("Full Model Names should start off");
    if (await p.getByLabel("Provider for A", { exact: true }).count()) fails.push("provider editor shown with tiers on");
    const providersText = await p.locator(".provider-list").textContent();
    if (!providersText?.includes("OpenAI Codex") || !providersText?.includes("Google Antigravity")) fails.push("Providers card missing Codex or Antigravity");
    if (/[|·]/.test(providersText ?? "")) fails.push("Providers card uses forbidden separator | or ·");
    const codex = p.locator(".provider-item", { hasText: "OpenAI Codex" });
    await codex.getByRole("button", { name: /models/ }).click();
    if ((await codex.locator(".provider-model-chip").first().textContent()) !== "GPT-6.3 Astra")
      fails.push("GPT-6.3 Astra should appear first in the Codex subscription list");
    const openrouterRow = p.locator(".provider-row", { hasText: "OpenRouter" });
    if (await openrouterRow.count()) fails.push("Disconnected OpenRouter should not appear in Providers list");

    // Add OpenRouter on demand via Add provider, verify no Refresh button, then remove its key so it hides again.
    await p.getByRole("button", { name: "Add provider" }).click();
    await p.getByRole("tab", { name: "OpenRouter" }).click();
    await p.getByLabel("OpenRouter API key", { exact: true }).fill("sk-or-ui-test-1234");
    await p.locator(".provider-form button[type='submit']").click();
    await openrouterRow.waitFor();
    if (await openrouterRow.getByRole("button", { name: "Refresh models" }).count())
      fails.push("OpenRouter row must not show a Refresh button");
    await openrouterRow.getByRole("button", { name: "Actions for OpenRouter" }).click();
    await openrouterRow.getByRole("menuitem", { name: "Remove key" }).click();
    await p.waitForFunction(() => !document.querySelector(".provider-list")?.textContent?.includes("OpenRouter"));

    // Add, edit, key-manage and delete a relay provider through the UI without ever leaking the secret.
    const secretToken = "sk-ui-relay-secret-9999";
    await p.getByRole("button", { name: "Add provider" }).click();
    await p.getByLabel("Provider name", { exact: true }).fill("My Test Relay");
    if ((await p.getByLabel("Provider ID", { exact: true }).inputValue()) !== "my-test-relay")
      fails.push("Provider ID did not auto-derive from Name");
    await p.getByLabel("Provider ID", { exact: true }).fill("my-relay");
    const protoCount = await p.getByLabel("Protocol", { exact: true }).locator("option").count();
    if (protoCount !== 4) fails.push(`Expected 4 protocols, found ${protoCount}`);
    await p.getByLabel("Protocol", { exact: true }).selectOption("anthropic-messages");
    await p.getByLabel("Base URL", { exact: true }).fill("https://my-relay.example");
    await p.getByLabel("API key or env variable", { exact: true }).fill(secretToken);
    await p.locator(".provider-form button[type='submit']").click();
    const relayRow = p.locator(".provider-row", { hasText: "My Test Relay" });
    await relayRow.waitFor();
    const relayText = (await relayRow.textContent()) ?? "";
    if (!relayText.includes("Key saved")) fails.push("Saved relay row did not show 'Key saved' indicator");
    if (relayText.includes(secretToken)) fails.push("Secret token leaked into the UI");
    const afterAddSettings = await t.api("GET", "/v1/settings");
    if (JSON.stringify(afterAddSettings).includes(secretToken)) fails.push("Secret token leaked into settings.json");

    // Remove stored key, then edit to use an env variable, then delete the relay.
    await relayRow.getByRole("button", { name: "Actions for My Test Relay" }).click();
    await relayRow.getByRole("menuitem", { name: "Remove key" }).click();
    await p.waitForFunction(() => !document.querySelector(".provider-list")?.textContent?.includes("Key saved"));
    await relayRow.getByRole("button", { name: "Actions for My Test Relay" }).click();
    await relayRow.getByRole("menuitem", { name: "Edit My Test Relay" }).click();
    await p.getByLabel("Provider name", { exact: true }).fill("Renamed Relay");
    await p.getByLabel("API key or env variable", { exact: true }).fill("MY_RELAY_KEY");
    await p.locator(".provider-form button[type='submit']").click();
    const renamedRow = p.locator(".provider-row", { hasText: "Renamed Relay" });
    await renamedRow.waitFor();
    if (!((await renamedRow.textContent()) ?? "").includes("MY_RELAY_KEY")) fails.push("Edited relay did not show env variable");
    await renamedRow.getByRole("button", { name: "Actions for Renamed Relay" }).click();
    await renamedRow.getByRole("menuitem", { name: "Delete Renamed Relay" }).click();
    await p.waitForFunction(() => !document.querySelector(".provider-list")?.textContent?.includes("Renamed Relay"));
    await toggle.click();
    const codexModel = p.getByLabel("Model for S", { exact: true });
    await codexModel.selectOption({ label: "GPT-6.3 Astra" });
    await p.locator(".stack-row .real", { hasText: "openai-codex:gpt-6.3-astra" }).waitFor();
    if (!(await codexModel.locator('option[value="gpt-6.2-astra"]').count())) fails.push("Previous Astra model missing");
    const model = p.getByLabel("Model for A", { exact: true });
    const provider = p.getByLabel("Provider for A", { exact: true });
    if ((await model.inputValue()) !== "gemini-4-hydrogen") fails.push("wrong default for A");
    await provider.selectOption("openrouter");
    await p.locator('input[aria-label="Model for A"]').waitFor();
    if (!(await model.inputValue()).includes("/")) fails.push("OpenRouter switch did not pick a vendor/model ID");
    for (const id of ["openai-codex", "antigravity"]) {
      const stack = saved.models.stack.map((row) => (row.grade === "A" ? { ...row, provider: id, model: "custom-current" } : row));
      await t.api("PATCH", "/v1/settings", { models: { stack } });
      await p.waitForFunction(
        (id) =>
          document.querySelector('select[aria-label="Provider for A"]')?.value === id &&
          document.querySelector('select[aria-label="Model for A"]')?.value === "custom-current",
        id,
      );
      if ((await model.locator("option").count()) < 2) fails.push(id + " did not offer catalog models");
    }
    const headings = await p.locator(".cards .card h4").allTextContents();
    if (headings.at(-1) !== "Full Model Names") fails.push("Full Model Names must be the last card");
    // A member switch must discard an unsaved provider form, even when both members have a cached view.
    await p.getByRole("button", { name: "Add provider" }).click();
    await p.getByLabel("API key or env variable", { exact: true }).fill(secretToken);
    await t.api("POST", "/v1/ui", { action: "member", id: "lead" });
    await p.waitForFunction(() => document.querySelector(".member-role")?.textContent.trim() === "Lead");
    await p.waitForTimeout(500);
    if (await p.locator(".provider-form").count()) fails.push("Provider form followed the member switch");
    const lead = await t.at("lead").api("GET", "/v1/auth");
    if (lead.providers.some((provider) => provider.hasStoredKey || provider.isRelay)) fails.push("Member provider reached the Lead");
    return fails;
  } finally {
    await t.api("PATCH", "/v1/settings", { models: saved.models, providers: saved.providers });
  }
}
