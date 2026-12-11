import { defineJob } from "#jobs";

export default defineJob({
  name: "Deploy pending to MacBook",
  description: "Deploys merged LearnHarness tickets when MacBook is reachable. Costs $0 per run. After two failed attempts for the same commit, queues one repair ticket for the board agent.",
  async run(job) {
    const outcome = await job.step("deploy", () => job.factory.deploy.deployPending({ automatic: true }));
    return { summary: outcome.message, ...outcome };
  },
});
