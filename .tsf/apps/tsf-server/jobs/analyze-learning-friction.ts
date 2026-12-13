import { LEARNING_SCHEDULE } from "@tsf/shared";
import { defineJob } from "#jobs";
import { analyze } from "../src/learning-friction/run.ts";

export default defineJob({
  name: "Качество обучения LearnHarness",
  description: "Разбор уроков за любой период. По умолчанию MacBook и последние 24 часа. Без уроков $0, бюджет $15 за запуск. Передача диалогов только с подтверждением.",
  schedule: LEARNING_SCHEDULE,
  run: analyze,
});
