import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

export const name = "LearnHarness manual run, report, direct Queue ticket, human requests and disabled schedule";
export async function run(t) {
  mkdirSync(join(t.root,"src/agent"), { recursive:true });
  writeFileSync(join(t.root,"src/agent/system-prompt.md"), "Сразу переходи к новой теме.");
  execFileSync("git", ["init","-q"], {cwd:t.root});
  execFileSync("git", ["add","src/agent/system-prompt.md"], {cwd:t.root});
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
  await frame.getByText("Все 1", {exact:true}).waitFor();
  const title = await p.locator(".tree-row.learning.on .name").innerText();
  if (!/\d{2}\.\d{2}\.\d{4} \d\d:\d\d\s*— \d{2}\.\d{2}\.\d{4} \d\d:\d\d/.test(title)) errors.push("unexpected title " + title);
  await frame.getByText("Архив отчётов").click();
  await frame.getByText("Последние отчёты").waitFor();
  await frame.locator('[data-learning^="learning-friction-"]').first().click();
  await frame.getByText("Все 1", {exact:true}).waitFor();
  const action = frame.getByRole("button", { name: "Создать тикет" });
  if (await frame.getByText("Подробнее").count()) errors.push("debug details on report");
  const expand = frame.locator(".problem > summary");
  await expand.locator('[data-status="none"]').filter({ hasText:"Без тикета" }).waitFor();
  await expand.getByText("Агентская инженерия").waitFor();
  await expand.getByText("Низкая").waitFor();
  await expand.click();
  await action.waitFor();
  await frame.getByText("src/agent/system-prompt.md:1").click();
  await frame.getByText("Промпт требует смены темы.").waitFor();
  await frame.getByText("Сразу переходи к новой теме.").waitFor();
  const linked = async () => (await t.api("GET", "/v1/tickets")).filter(t => t.episodeKey);
  if ((await linked()).length) errors.push("automatic ticket");
  if (await frame.locator(".episode [data-create-ticket]").count()) errors.push("per-episode ticket");
  const episode = frame.locator(".episode");
  await episode.locator(".tsf-rate .up").click();
  await episode.locator(".tsf-rate .up.on").waitFor();
  if (await frame.locator('.card[data-rate^="Проблема"] > .tsf-rate .up.on').count()) errors.push("ratings are not independent");
  await episode.locator(".episode-link").click();
  await frame.locator("blockquote").filter({ hasText: "Почему? Тест Pages" }).waitFor();
  await frame.getByText("К проблеме").click();
  await episode.locator(".tsf-rate .up.on").waitFor();
  await action.click();
  await p.getByText("Тикет добавлен в очередь", { exact:true }).waitFor();
  await expand.getByText("В очереди").waitFor();
  if (await action.count() || await frame.getByText("Открыть тикет").count()) errors.push("extra ticket action");
  if (await p.getByText("Обсуждение", { exact:true }).count()) errors.push("discussion still visible");
  const tickets = await linked();
  if (tickets.length !== 1 || tickets[0].status !== "queue") errors.push("expected one queued ticket");
  const id = tickets[0].id;
  await t.api("POST", "/v1/ui", { action: "focus", id });
  await t.api("PATCH", "/v1/tickets/" + id, { status: "in_progress" });
  await expand.locator('[data-status="in_progress"]').filter({ hasText:"В работе" }).waitFor();
  await t.api("PATCH", "/v1/tickets/" + id, { status: "review" });
  await expand.getByText("Запрос к человеку").waitFor();
  await frame.getByRole("button", { name: "В архив", exact: true }).click();
  await frame.getByText("Все группы в архиве").waitFor();
  if (await expand.count() || await frame.getByText("Все 1").count()) errors.push("archived group still counted");
  await frame.getByText("Архив групп (1)").click();
  await expand.getByText("Запрос к человеку").waitFor();
  await expand.click();
  await episode.locator(".tsf-rate .up.on").waitFor();
  await frame.getByRole("button", { name: "Восстановить" }).click();
  await frame.getByText("Архив групп пуст").waitFor();
  await frame.getByText("К отчёту").click();
  await expand.getByText("Запрос к человеку").waitFor();
  await frame.getByText("Все 1", {exact:true}).waitFor();
  await t.api("DELETE", "/v1/tickets/" + id);
  await expand.getByText("Тикет удалён").waitFor();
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
  await expand.getByText("В очереди").waitFor();
  await expand.getByText("4 из 6 эпизодов").waitFor();
  if (await frame.locator(".episode:visible").count() !== 4) errors.push("lost filter or expansion on create");
  const [created] = await linked();
  await expand.getByRole("link", { name: /Перейти к тикету/ }).click();
  await p.locator(".member-role", { hasText: "Developer" }).waitFor();
  await p.locator('.spec-body a[href*="-g-"]').first().click();
  await p.locator(".member-role", { hasText: "Analyst" }).waitFor();
  await expand.getByText("В очереди").waitFor();
  await p.waitForURL(/open=learning-friction-\d+-g-[a-f0-9]{20}/);
  const oldLink = new URL(p.url()).searchParams.get("open");
  await p.reload();
  await expand.getByText("В очереди").waitFor();
  await p.goto(t.base + "/#" + oldLink);
  await expand.getByText("В очереди").waitFor();
  await p.waitForURL(/open=learning-friction-\d+-g-[a-f0-9]{20}/);
  if ((await linked()).length !== 1) errors.push("navigation duplicated the ticket");
  const task = await t.api("GET", "/v1/tickets/" + created.id);
  if (!task.description.includes("Запросе к человеку") || task.status !== "queue") errors.push("missing fix request");
  await t.api("PATCH", "/v1/tickets/" + created.id, { status: "done" });
  await expand.getByText("Выполнено").waitFor();
  if (!task.description.includes("Основные эпизоды (6)") || task.description.match(/-e-[a-f0-9]{20}/g)?.length !== 6)
    errors.push("lost filtered episodes");
  for (const [decision, outcome] of [["Отклонить", "Анализ отклонён. Диалоги не переданы."], ["Разрешить анализ", "Анализ разрешён."]]) {
    await t.api("POST","/v1/ui",{action:"member",id:"analyst"});
    await p.locator(".member-role", {hasText:"Analyst"}).waitFor();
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
  await t.api("POST","/v1/ui",{action:"member",id:"analyst"});
  await p.locator(".member-role", {hasText:"Analyst"}).waitFor();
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
  await p.locator(".quality").getByText(/По исходникам подтверждено — 1/).waitFor();
  await p.locator(".quality").getByText(/Расход на оценку/).waitFor();
  return errors;
}
