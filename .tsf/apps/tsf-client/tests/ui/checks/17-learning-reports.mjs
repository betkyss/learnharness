import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const name = "LearnHarness manual run, report, episode discussion, review ticket and disabled schedule";
export async function run(t) {
  const dir = join(t.root, "data/chats");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "lesson.json"), JSON.stringify({
    id: "lesson", title: "Агентская инженерия", messages: [{ id: "m", timestamp: Date.now() - 11 * 86400000, role: "user", content: "Почему? Тест Pages" }],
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
  await frame.getByText(/Уроков — 1/).waitFor();
  const title = await p.locator(".tree-row.learning.on .name").innerText();
  if (!/\d{2}\.\d{2}\.\d{4} \d\d:\d\d\s*— \d{2}\.\d{2}\.\d{4} \d\d:\d\d/.test(title)) errors.push("unexpected title " + title);
  await frame.getByText("Архив").click();
  await frame.getByText("Последние отчёты").waitFor();
  await frame.locator('[data-learning^="learning-friction-"]').first().click();
  await frame.getByText(/Уроков — 1/).waitFor();
  const action = frame.getByRole("button", { name: "Разобрать с агентом" });
  if (await frame.getByText("Подробнее").count()) errors.push("debug details on report");
  const expand = frame.locator(".problem > summary");
  await expand.getByText("Агентская инженерия").waitFor();
  await expand.getByText("Низкая").waitFor();
  await expand.click();
  await action.waitFor();
  await frame.getByText("Почему такая оценка").click();
  await frame.locator("blockquote").filter({ hasText: "Почему? Тест Pages" }).waitFor();
  await frame.getByText("К проблеме").click();
  await action.waitFor();
  const linked = async () => (await t.api("GET", "/v1/tickets")).filter(t => t.episodeKey);
  if ((await linked()).length) errors.push("automatic ticket");
  await frame.locator(".episode > details > summary").getByText("Агентская инженерия").click();
  await frame.locator("[data-facts]").getByText(/Смена темы/).waitFor();
  if (await frame.locator(".episode [data-discuss]").count()) errors.push("per-episode discussion");
  await frame.getByText("Контекст и цитаты").click();
  await frame.locator("blockquote").filter({ hasText: "Почему? Тест Pages" }).waitFor();
  await frame.getByText("К проблеме").click();
  await action.click();
  const discussion = p.locator(".conversation.ticket-section");
  await discussion.getByText("Выбрать", { exact: true }).first().click();
  if ((await linked())[0].status !== "discussion") errors.push("choosing solution started work");
  await discussion.locator("textarea").fill("Почему так?");
  await discussion.getByText("Спросить агента").click();
  await discussion.locator("article.agent").nth(1).waitFor();
  await discussion.getByText("Вернуться к проблеме").click();
  await frame.getByText("Обсуждение", { exact: true }).waitFor();
  await frame.getByText("Открыть тикет").click();
  await discussion.getByText("Отменить", { exact: true }).click();
  await discussion.getByText("Отменено").waitFor();
  await discussion.getByText("Вернуться к проблеме").click();
  await frame.getByText("Отменено").waitFor();
  const tickets = await linked();
  if (tickets.length !== 1) errors.push("duplicate ticket");
  await t.api("DELETE", "/v1/tickets/" + tickets[0].id);
  await frame.getByText("Тикет удалён").waitFor();
  await frame.getByText("К отчёту").click();
  await frame.getByText("Тикет удалён").waitFor();
  await p.locator(".topbar").click({ position: { x: 5, y: 5 } });
  await p.keyboard.press("r");
  await card.getByRole("button", { name: "Runs", exact: true }).click();
  await form.locator("select").nth(0).selectOption("local");
  await form.locator("select").nth(1).selectOption("all");
  await form.getByText(/пересекается с прошлым/).waitFor();
  await p.keyboard.press("Escape");
  // A second source episode can be queued independently. Keep the report open
  // when the board finishes the ticket to check live status delivery.
  writeFileSync(join(dir, "lesson.json"), JSON.stringify({
    id: "lesson", title: "Агентская инженерия", messages: [{ id: "new", timestamp: Date.now() - 500, role: "user", content: "Почему? Тест Pages" }],
  }));
  for (let n=1; n<=5; n++) {
    writeFileSync(join(dir, "more"+n+".json"), JSON.stringify({
      id: "more"+n, title: "Урок "+n, messages: [{ id: "u", timestamp: Date.now()-300, role: "user", content: "Почему? Тест Pages" + (n<5 ? " уточнение" : "") }],
    }));
  }
  // Simulate Pages' overflow template. The complete graded report stays at its
  // own endpoint and must be available on first open without another click.
  let compact = false;
  await p.route("**/v1/pages/learning-friction-*", async route => {
    const response = await route.fetch();
    const page = await response.json();
    if (page.title === "Разбор уроков за всё время") {
      compact = true;
      page.html = `<button data-learning="${page.id}">Открыть все эпизоды</button>`;
    }
    await route.fulfill({ response, json: page });
  });
  const second = await t.api("POST", "/v1/jobs/analyze-learning-friction/run", {
    input: { period: "all", source: "local", filter: false }, waitMs: 5000,
  });
  // The live event carries the full test page. Exercise a fresh client's page read.
  const loaded = p.waitForResponse(r => r.url().endsWith("/v1/pages/" + second.result.pageId));
  await p.reload();
  await loaded;
  await t.api("POST", "/v1/ui", { action: "focus", id: second.result.pageId });
  await p.locator(".page-head .title").filter({ hasText: "Разбор уроков за всё время" }).waitFor();
  await frame.locator("label").filter({hasText:"Понимание не проверили"}).click();
  await expand.getByText("4 из 6 эпизодов").waitFor();
  if (!compact) errors.push("missing compact page fixture");
  if (await frame.getByText("Открыть все эпизоды").count()) errors.push("large report did not load");
  await expand.getByText("Низкая").waitFor();
  await expand.click();
  if (await frame.locator(".episode:visible").count() !== 4) errors.push("filter");
  await frame.getByText("Показать ещё 2").click();
  if (await frame.locator(".episode:visible").count() !== 6) errors.push("expand");
  await frame.getByText("Все 6").click();
  await frame.locator("label").filter({hasText:"Понимание не проверили"}).click();
  await action.click();
  await discussion.getByText("Эпизоды и цитаты (6)").waitFor();
  await discussion.getByText("Выбрать", { exact: true }).last().click();
  await discussion.getByText("Передать в работу").click();
  await discussion.getByText("Queue", { exact: true }).waitFor();
  await discussion.getByText("Вернуться к проблеме").click();
  await frame.getByText("В очереди").waitFor();
  const [created] = await linked();
  const task = await t.api("GET", "/v1/tickets/" + created.id);
  if (!task.description.includes("Добавить проверку вопроса")) errors.push("lost selected change");
  await t.api("PATCH", "/v1/tickets/" + created.id, { status: "done" });
  await frame.getByText("Выполнено").waitFor();
  await frame.getByText("К отчёту").click();
  await frame.getByText("Выполнено").waitFor();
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
  const limited = await t.api("POST", "/v1/jobs/analyze-learning-friction/run", {
    input: { period: "all", source: "local", budget:0 }, waitMs:5000,
  });
  await t.api("POST", "/v1/ui", { action:"focus", id: limited.result.pageId });
  await frame.getByText("Частичный анализ").click();
  await p.locator(".quality").getByText(/Осталось обработать секций — 6/).waitFor();
  await p.getByRole("button", {name:"Продолжить анализ"}).waitFor();
  await p.keyboard.press("Escape");
  await p.evaluate(id => { location.hash = "run-" + id; }, second.id);
  await p.locator(".quality").getByText(/Критичность определена для 1 из 1/).waitFor();
  await p.locator(".quality").getByText(/Расход на оценку/).waitFor();
  return errors;
}
