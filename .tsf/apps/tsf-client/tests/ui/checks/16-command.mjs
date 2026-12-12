import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";

export const name = "One-time ticket commands";

export async function run(t) {
  const git = (...args) => execFileSync("git", args, { cwd: t.root, stdio: "pipe" });
  git("init", "-b", "main-fork");
  git("-c", "user.name=TSF", "-c", "user.email=tsf@example.test", "commit", "--allow-empty", "-m", "initial");
  const page = await t.open();
  page.setDefaultTimeout(6000);
  const id = "command-test";
  await t.api("POST", "/v1/tickets", { id, title: "Command test" });
  const fails = [];
  for (const [decision, outcome] of [["Отклонить", "Команда отклонена"], ["Выполнить один раз", "Команда выполнена"]]) {
    await t.send("Request the test ticket command");
    const card = page.locator(".command-card");
    await card.getByText("Выполнить команду?", { exact: true }).waitFor();
    const text = await card.innerText();
    for (const detail of ["Проверить рабочий каталог", "Показать путь без изменения файлов.", realpathSync(t.root), "main-fork", "printf 'Проверка\\n'\npwd"]) {
      if (!text.includes(detail)) fails.push("Missing command detail " + detail);
    }
    if (await page.getByRole("button", { name: /Approve/ }).count()) fails.push("Command offers merge approval");
    await card.getByRole("button", { name: decision, exact: true }).click();
    await card.getByText(outcome, { exact: true }).waitFor();
    if (await card.getByRole("button").count()) fails.push("A command can be answered twice");
  }
  const result = await t.api("GET", "/v1/tickets/" + id);
  if (!result.gate.note?.includes("Код выхода 0\nПроверка\n" + realpathSync(t.root))) fails.push("Unexpected output");
  await t.api("DELETE", "/v1/tickets/" + id);
  return fails;
}
