import { test } from "node:test";
import assert from "node:assert/strict";
import { learningWindow, rangeTitle } from "@tsf/shared";
import { defaults, DAY } from "../src/learning-friction/config.ts";
import { period, record } from "../src/learning-friction/periods.ts";
import { project } from "../src/learning-friction/history.ts";
import { remoteSnapshot } from "../src/learning-friction/source.ts";

const end = Date.parse("2026-03-01T05:00Z");
const get = (period?: unknown) => learningWindow({ period }, end);

test("permanent Moscow labels for scheduled, rolling, calendar, custom and full-history runs", () => {
  assert.deepEqual(get(), { source: "macbook", start: end - DAY, end, title: "28.02.2026 08:00 — 01.03.2026 08:00" });
  assert.equal(get("3w").start, end - 21 * DAY);
  assert.equal(get("previous-month").title, "01.02.2026 00:00 — 28.02.2026 23:59");
  assert.equal(get("all").start, 0);
  assert.equal(get("3h").title, "01.03.2026 05:00–08:00");
  assert.equal(get({ from: "2026-02-25T13:05", to: "2026-02-27T18:45" }).title, "25.02.2026 13:05 — 27.02.2026 18:45");
  const dates = get({ from: "2026-02-23", to: "2026-02-25" });
  assert.equal(dates.end - dates.start, 3 * DAY);
  assert.equal(dates.start + 1, Date.parse("2026-02-22T21:00Z"));
  assert.equal(rangeTitle(dates.start + 1, dates.end), "23.02.2026 00:00 — 25.02.2026 23:59");
  assert.equal(get({ from: "2026-03-01", to: "2026-03-01" }).end, end);
  for (const invalid of ["0d", "now", { from: "2026-02-30", to: "2026-03-01" },
    { from: "2026-03-01T07:59", to: "2026-03-01T07:00" }, { from: "2026-02-01", to: "2026-04-04" }])
    assert.throws(() => get(invalid));
  assert.throws(() => learningWindow({ source: "someone-else" }, end));
});

test("coverage is the union of real windows even if short windows end first", () => {
  const snapshot = (from: number, to: number) => record(to, [], [], defaults, false, from);
  const a = snapshot(end - 3 * DAY, end);
  const b = snapshot(end - 1.5 * DAY, end - DAY);
  assert.equal(period([a, b, a], end - 4 * DAY, end).covered, .75);
  const input = { id: "x", messages: [-2 * DAY, -DAY, 0].map((delta, i) => ({
    id: String(i), timestamp: end + delta, role: "user", content: "x",
  })) };
  const events = (t: number) => project(input, t).events.filter(e => e.active).map(e => e.message);
  assert.deepEqual(events(end - DAY), ["1"]);
  assert.deepEqual(events(end), ["2"]);
});

test("remote transfer must finish and never treats broken data as an empty period", async () => {
  async function* lines(...rows: unknown[]) { for (const r of rows) yield JSON.stringify(r); }
  const file = ["ok.json", JSON.stringify({ id: "ok", messages: [
    { id: "q", timestamp: end - 15 * DAY, role: "user", content: "Что?" },
  ] })];
  assert.equal((await remoteSnapshot(lines(file, 1), get("3w"))).lessons.length, 1);
  assert.equal((await remoteSnapshot(lines(file, 1), get())).lessons.length, 0);
  await assert.rejects(remoteSnapshot(lines(file), get()), /не полностью/);
  await assert.rejects(remoteSnapshot(lines(["a.json", null], 1), get()), /Ошибок/);
});
