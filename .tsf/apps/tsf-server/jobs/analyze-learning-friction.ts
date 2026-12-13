import { defineJob } from "#jobs";
import { analyze } from "../src/learning-friction/run.ts";

export default defineJob({
  name: "Качество обучения LearnHarness",
  description: "История за 24 часа, вручную с согласия на передачу данных. Без активности $0. Классификатор, до $5 за исследование и обобщение. Бюджет по умолчанию $15.",
  run: analyze,
});
