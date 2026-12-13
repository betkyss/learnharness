import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const name = "LearnHarness manual run, report, summary, review ticket and disabled schedule";
export async function run(t) {
  const dir = join(t.root, "data/chats");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "lesson.json"), JSON.stringify({
    id: "lesson", messages: [{ id: "m", timestamp: Date.now() - 11 * 86400000, role: "user", content: "Почему?" }],
  }));
  const p = await t.open({ width: 1440, height: 950 });
  p.setDefaultTimeout(7500);
  const errors = [];
  p.on("pageerror", e => errors.push(e.message));
  await p.locator(".topbar").click({ position: { x: 5, y: 5 } });
  await p.keyboard.press("r");
  const card = p.locator(".card", { hasText: "analyze-learning-friction" });
  const button = card.getByRole("switch");
  if (await button.getAttribute("aria-checked") !== "false") errors.push("cron is on");
  await button.click();
  await p.getByText("Включить ежедневный анализ уроков?").waitFor();
  await p.keyboard.press("Escape");
  if (await button.getAttribute("aria-checked") !== "false") errors.push("dismissed cron was enabled");
  await card.getByRole("button", { name: "Runs", exact: true }).click();
  const form = p.locator(".learning-form").first();
  await form.locator("select").nth(0).selectOption("local");
  await form.locator("select").nth(1).selectOption("length");
  await form.getByText("Создать отчёт").click();
  if (await p.getByRole("button", { name: "Разрешить один раз" }).count()) errors.push("manual run asked twice");
  await p.getByRole("button", { name: "Открыть отчёт" }).first().click();
  const frame = p.frameLocator(".page-frame");
  await frame.getByText(/Уроков за период — 1/).waitFor();
  const title = await p.locator(".tree-row.learning.on .name").innerText();
  if (!/\d{2}\.\d{2}\.\d{4} \d\d:\d\d\s*— \d{2}\.\d{2}\.\d{4} \d\d:\d\d/.test(title)) errors.push("unexpected title " + title);
  await frame.getByText("К сводке и архиву").click();
  await frame.getByText("Что изменилось в уроках LearnHarness").waitFor();
  await frame.locator('[data-learning^="learning-friction-"]').first().click();
  await frame.getByText(/Уроков за период — 1/).waitFor();
  for (const [decision, outcome] of [["Отклонить", "Анализ отклонён. Диалоги не переданы."], ["Разрешить анализ", "Анализ разрешён."]]) {
    await t.send("Test an unsolicited suggestion");
    await p.locator(".topbar").click({ position: { x: 5, y: 5 } });
    await p.keyboard.press("r");
    await card.getByRole("button", { name: "Runs", exact: true }).click();
    await p.getByRole("button", { name: /Открыть тикет по запуску/ }).click();
    const ticket = p.locator(".learning-request");
    await ticket.getByText(/Этот компьютер.*Бюджет \$0/).waitFor();
    await p.getByText("Запрос к человеку", { exact: true }).first().waitFor();
    if (await p.locator(".ticket-detail").getByRole("button", { name: /Approve|Deploy/ }).count()) errors.push("analysis offers deployment");
    await ticket.getByRole("button", { name: decision, exact: true }).click();
    await p.getByText(outcome, { exact: true }).waitFor();
    if (await ticket.getByRole("button", { name: decision, exact: true }).count()) errors.push("ticket can be answered twice");
  }
  return errors;
}
