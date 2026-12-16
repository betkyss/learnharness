import { LEARNING_SCHEDULE } from "@tsf/shared";
import { defineJob } from "#jobs";
import { analyze } from "../src/learning-friction/run.ts";

export default defineJob({
  name: "Качество обучения LearnHarness",
  description: "Разбор уроков с проверкой проблем по текущему коду и промптам LearnHarness. По умолчанию MacBook и последние 24 часа. Без уроков $0, бюджет $15 за запуск. Если анализ предлагает агент, решение принимаешь ты в тикете.",
  schedule: LEARNING_SCHEDULE,
  run: analyze,
});
