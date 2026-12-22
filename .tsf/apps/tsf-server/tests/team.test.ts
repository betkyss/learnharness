// Level 3 on the faux model: the team boots and closes, members share nothing they should not, team messages arrive
// once, the guards hold, the Lead reaches every member but does none of their work, and the Lead always knows the state.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  DEFAULT_STACK,
  type Conversation,
  type ConversationDetail,
  type FactoryState,
  type JobRunInfo,
  type Settings,
  type TeamMessage,
  type TeamState,
  type TracesPage,
  type TranscriptItem,
  TsfError,
} from "@tsf/shared";
import { boot as bootTeam, send, type BootOptions } from "./boot.ts";

/** Team tests check the template's team: every file starts at {}. */
const boot = (dir?: string, options: BootOptions = {}) => bootTeam(dir, { fresh: true, ...options });

/** Poll until `fn` returns something truthy, or fail after `ms`. */
async function until<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, ms = 10_000, what = "condition"): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value as T;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

type Booted = Awaited<ReturnType<typeof boot>>;
const transcript = async (f: Booted, id: string) => (await f.client(id).call<{ items: TranscriptItem[] }>("transcript")).items;
const teamInputs = async (f: Booted, id: string) => (await transcript(f, id)).filter((i) => i.kind === "user" && i.source?.type === "team");
const idle = (f: Booted, id: string) => f.team.member(id)!.agent().conversation.waitForIdle(f.team.member(id)!.durable.ctx);

test("the team boots four members, each with its own data dir, and closes cleanly", async () => {
  const f = await boot();
  try {
    const team = await f.root.call<TeamState>("teamGet");
    assert.deepEqual(team.members.map((m) => m.id), ["lead", "member-1", "member-2", "member-3"]);
    assert.equal(team.lead, "lead");
    assert.deepEqual(team.members.map((m) => m.role), ["Lead", "Member 1", "Member 2", "Member 3"]);
    for (const id of ["lead", "member-1", "member-2", "member-3"]) {
      assert.ok(existsSync(join(f.data, "members", id, "agent.sqlite")), `${id} has its own agent.sqlite`);
      assert.ok(existsSync(join(f.data, "members", id, "tsf.sqlite")), `${id} has its own tsf.sqlite`);
    }
    assert.ok(existsSync(join(f.data, "team.sqlite")));
    assert.equal(new Set(f.team.members().map((m) => m.agent().conversationId)).size >= 1, true);
  } finally {
    await f.close();
  }
  for (const id of ["lead", "member-1"]) assert.ok(!existsSync(join(f.data, "members", id, "agent.sqlite.lock")), `${id}'s lock is released`);
});

test("routes: /m/<id> reaches that member, unprefixed /v1 the Lead, /v1/team four cards", async () => {
  const f = await boot();
  try {
    const health = await f.root.call<{ name: string; members: string[] }>("health");
    assert.equal(health.name, "Tiny Software Factory", "unprefixed health names the team");
    assert.deepEqual(health.members, ["lead", "member-1", "member-2", "member-3"]);
    const leadAgent = (await f.root.call<FactoryState>("state")).settings.agent;
    assert.deepEqual([leadAgent.model, leadAgent.thinking], ["S+", "medium"], "the Lead runs on SOTA S+ at medium thinking");
    const m2 = (await f.client("member-2").call<FactoryState>("state")).settings;
    assert.equal(m2.agent.model, "A", "members run on Workhorse A");
    assert.equal(m2.agent.thinking, "high", "at high thinking");
    const leadBar = (await f.root.call<FactoryState>("state")).settings.navBars.pages.filter((n) => n.visible);
    assert.deepEqual(leadBar.map((n) => [n.id, n.width]), [["spacer", "small"], ["unselect", "small"], ["conversationFilter", "full"]], "the Lead's list bar: its filter after Unselect, full width");
    assert.equal((await f.client("member-2").call<FactoryState>("state")).member.id, "member-2");
    assert.equal((await f.root.call<FactoryState>("state")).member.id, "lead");
    assert.equal((await f.root.call<TeamState>("teamGet")).members.length, 4);
    await assert.rejects(f.client("nope").call("state"), (e: TsfError) => e.status === 404 && /No member nope/.test(e.message));
    assert.equal((await f.client("member-3").call<{ member: string }>("health")).member, "member-3", "health is open per member");
  } finally {
    await f.close();
  }
});

test("two teams in one process on separate dirs share no state", async () => {
  const a = await boot();
  const b = await boot();
  try {
    await send(a.api, "build me a dashboard page");
    await a.api.call("settingsPatch", { body: { agentName: "Alpha", theme: "midnight" } });
    a.team.service.send({ from: "member-1", to: ["member-2"], title: "Only in A", text: "Hello from team A.", requestId: "iso-1" });
    assert.deepEqual((await b.api.call<FactoryState>("state")).pages, [], "B's member-1 has no pages");
    const bs = await b.api.call<Settings>("settingsGet");
    assert.equal(bs.agentName, "");
    assert.notEqual(bs.theme, "midnight");
    assert.deepEqual(await b.root.call<Conversation[]>("conversationList"), []);
    // Each member's mission is its own section file, per factory.
    const lead = await a.root.call<{ sections: { key: string; origin: string }[] }>("promptGet");
    const m1 = await a.api.call<{ sections: { key: string; origin: string }[] }>("promptGet");
    assert.match(lead.sections.find((s) => s.key === "factory")!.origin, /members\/lead\/SYSTEM_PROMPT\.md$/);
    assert.match(m1.sections.find((s) => s.key === "factory")!.origin, /members\/member-1\/SYSTEM_PROMPT\.md$/);
  } finally {
    await a.close();
    await b.close();
  }
});

test("list providers: pages and conversations answer counts, preview and read", async () => {
  const f = await boot();
  try {
    await send(f.api, "build me a dashboard page");
    const pages = f.factory.list;
    assert.equal(pages.kind, "pages");
    assert.deepEqual(pages.counts(), { pages: 1 });
    assert.equal(pages.preview(4)[0].id, "hello");
    assert.match(pages.read("hello")?.body ?? "", /Files/);
    assert.equal(pages.read("nope"), undefined);
    f.team.service.send({ from: "member-1", to: ["member-2"], title: "Card form", text: "Can you check the numbers?", requestId: "lp-1" });
    const conversations = f.team.lead().list;
    assert.equal(conversations.kind, "conversations");
    assert.equal(conversations.label(), "Conversations");
    assert.deepEqual(conversations.counts(), { open: 1, waiting: 0, done: 0 });
    assert.equal(conversations.preview(4)[0].title, "Card form");
    assert.match(conversations.read("C-1")?.body ?? "", /Can you check the numbers/);
    const card = (await f.root.call<TeamState>("teamGet")).members.find((m) => m.id === "member-1")!;
    assert.equal(card.view.label, "Pages");
    assert.equal(card.view.preview[0].title, "Hello");
  } finally {
    await f.close();
  }
});

test("a team round trip on the faux model: the Lead asks two members, both answer, and the Lead closes it", async () => {
  const f = await boot();
  try {
    const asked = await send(f.root, "ask member-1 and member-2 to build a one-card page saying what they could specialize in");
    assert.match(asked.answer?.text ?? "", /Asked them/);
    const c = (await f.root.call<Conversation[]>("conversationList"))[0];
    assert.equal(c.kind, "group");
    assert.deepEqual([...c.participants].sort(), ["lead", "member-1", "member-2"]);
    await until(async () => (await f.root.call<ConversationDetail>("conversationGet", { params: { id: c.id } })).messages.length === 3, 15_000, "two answers");
    for (const id of ["member-1", "member-2"]) {
      const inputs = await teamInputs(f, id);
      assert.equal(inputs.length, 1, `${id} got the message once`);
      assert.equal(inputs[0].kind === "user" && inputs[0].source?.label, `Lead in ${c.id}`);
    }
    await until(async () => (await teamInputs(f, "lead")).length === 2, 10_000, "the Lead hears both answers");
    await idle(f, "lead");
    const closed = await send(f.root, `close ${c.id}`);
    assert.match(closed.answer?.text ?? "", /Closed/);
    const after = (await f.root.call<Conversation[]>("conversationList"))[0];
    assert.equal(after.status, "done");
    assert.match(after.summary ?? "", /Faux summary/);
    const traces = await f.client("member-1").call<TracesPage>("traces", { query: { source: "team" } });
    assert.equal(traces.runs.length, 1, "the team message is traced with source team");
    assert.equal(traces.runs[0].label, `Lead in ${c.id}`);
  } finally {
    await f.close();
  }
});

test("a team message reaches every recipient once, even when the same request id is sent twice", async () => {
  const f = await boot();
  try {
    const body = { to: ["member-1", "member-2"], title: "Hello team", text: "Say hi.", requestId: "dup-1" };
    const first = await f.root.call<{ message: { id: string }; duplicate: boolean }>("conversationCreate", { body });
    const second = await f.root.call<{ message: { id: string }; duplicate: boolean }>("conversationCreate", { body });
    assert.equal(first.message.id, second.message.id);
    assert.equal(second.duplicate, true);
    for (const id of ["member-1", "member-2"]) await until(async () => (await teamInputs(f, id)).length === 1, 5000, `${id} input`);
    await new Promise((r) => setTimeout(r, 200));
    for (const id of ["member-1", "member-2"]) assert.equal((await teamInputs(f, id)).length, 1, `${id} got it once`);
    assert.equal((await f.root.call<ConversationDetail>("conversationGet", { params: { id: "C-1" } })).messages.filter((m) => m.from === "engineer").length, 1);
  } finally {
    await f.close();
  }
});

test("a reply without recipients goes back to whoever wrote, not to everyone in the conversation", async () => {
  const f = await boot();
  try {
    const s = f.team.service;
    const ask = s.send({ from: "lead", to: ["member-1", "member-2"], title: "Two asks", text: "Each of you: one line.", requestId: "r-1" });
    const reply = s.send({ from: "member-1", conversationId: ask.conversation.id, text: "Mine is done.", requestId: "r-2" });
    assert.deepEqual(reply.delivered, ["lead"], "member-1 answers the Lead only");
    const engineer = await f.root.call<{ message: { to: string[] } }>("conversationPost", { params: { id: ask.conversation.id }, body: { text: "Thanks." } });
    assert.deepEqual([...engineer.message.to].sort(), ["lead", "member-1", "member-2"], "the engineer reaches everyone in it");
    await until(async () => (await teamInputs(f, "member-2")).length === 2, 5000, "member-2 to read both");
    await idle(f, "member-2");
    const after = s.send({ from: "member-2", conversationId: ask.conversation.id, text: "Noted, mine too.", requestId: "r-3" });
    assert.deepEqual(after.message.to, ["engineer"], "a member answers the engineer, and no agent wakes for it");
    // On the faux model: each member answers the message it is working on, whoever wrote last.
    await f.root.call("conversationPost", { params: { id: ask.conversation.id }, body: { text: "reply-default, both of you", to: ["member-1", "member-3"] } });
    s.send({ from: "lead", conversationId: ask.conversation.id, to: ["member-3"], text: "reply-default from the Lead", requestId: "r-4" });
    await until(() => s.read(ask.conversation.id).messages.filter((m) => m.text === "Faux default reply.").length === 3, 10_000, "three default replies");
    await new Promise((r) => setTimeout(r, 300));
    const replies = s.read(ask.conversation.id).messages.filter((m) => m.text === "Faux default reply.").map((m) => `${m.from}>${m.to.join(",")}`).sort();
    assert.deepEqual(replies, ["member-1>engineer", "member-3>engineer", "member-3>lead"]);
  } finally {
    await f.close();
  }
});

test("mentions: @handle and @all route a message; no mention leaves it to everyone in the conversation", async () => {
  const f = await boot();
  try {
    const s = f.team.service;
    const c = s.send({ from: "lead", to: ["member-1", "member-2", "member-3"], title: "Check-in", text: "Team check-in: one line each.", requestId: "m-1" });
    const one = await f.root.call<{ message: { to: string[] } }>("conversationPost", { params: { id: c.conversation.id }, body: { text: "@Member-2 how is the card going?" } });
    assert.deepEqual(one.message.to, ["member-2"], "a mention narrows the engineer's message to who it names");
    const all = await f.root.call<{ message: { to: string[] } }>("conversationPost", { params: { id: c.conversation.id }, body: { text: "@all status, please." } });
    assert.deepEqual([...all.message.to].sort(), ["lead", "member-1", "member-2", "member-3"]);
    const none = await f.root.call<{ message: { to: string[] } }>("conversationPost", { params: { id: c.conversation.id }, body: { text: "Team check-in, everyone." } });
    assert.deepEqual([...none.message.to].sort(), ["lead", "member-1", "member-2", "member-3"], "no mention: everyone in it decides");
    await f.client("member-3").call("settingsPatch", { body: { agentName: "Atlas" } });
    assert.deepEqual(s.send({ from: "member-1", conversationId: c.conversation.id, text: "@atlas can you check this?", requestId: "m-2" }).delivered, ["member-3"], "an agent name works too");
    const created = s.send({ from: "member-1", title: "New", text: "@Member-3 one question.", requestId: "m-3" });
    assert.deepEqual(created.delivered, ["member-3"], "a new conversation takes its recipients from mentions");
    // The wrapper tells each recipient whether it was asked.
    await until(async () => (await teamInputs(f, "member-2")).length >= 2, 5000);
    const wrapped = (await f.team.member("member-2")!.agent().conversation.viewState(f.team.member("member-2")!.durable.ctx));
    const texts = JSON.stringify(wrapped.value.entries);
    wrapped.dispose();
    assert.match(texts, /It mentions you \(@Member-2\): respond from your lane\./);
  } finally {
    await f.close();
  }
});

test("the conversation prompt is one file every member's prompt carries, editable from the team route and tsf_settings", async () => {
  const f = await boot();
  const file = join(import.meta.dirname, "../prompt_engineering/team/CONVERSATION_PROMPT.md");
  const original = readFileSync(file, "utf8");
  try {
    const got = await f.root.call<{ path: string; template: string }>("conversationPromptGet");
    assert.match(got.template, /Prefer short, concise messages unless detail is requested\. Do not overload your team with information\./);
    for (const id of ["lead", "member-1", "member-3"]) {
      const p = await f.client(id).call<{ sections: { key: string; kind: string; source: string; text: string }[] }>("promptGet");
      const section = p.sections.find((x) => x.key === "conversation");
      assert.equal(section?.source, "Conversation prompt", `${id} carries it`);
      assert.equal(section?.kind, "custom");
      assert.ok(section?.text.includes(`@${id === "lead" ? "Lead" : id === "member-1" ? "Member-1" : "Member-3"}`), `${id} sees its own handle`);
    }
    await assert.rejects(f.root.call("conversationPromptSet", { body: { template: "Hi {{nope}}" } }), (e: TsfError) => e.status === 400);
    await f.root.call("conversationPromptSet", { body: { template: `${original}\n- Always end with one next step.\n` } });
    const after = await f.client("member-2").call<{ rendered: string }>("promptGet");
    assert.match(after.rendered, /Always end with one next step/);
  } finally {
    writeFileSync(file, original);
    await f.close();
  }
});

test("archive: an archived conversation leaves the Lead's list, the Lead or the engineer archives, a new message brings it back", async () => {
  const f = await boot();
  try {
    const s = f.team.service;
    const c = s.send({ from: "lead", to: ["member-1"], title: "Old work", text: "Done?", requestId: "a-1" });
    s.send({ from: "lead", to: ["member-2"], title: "Live work", text: "Go.", requestId: "a-2" });
    await f.root.call("conversationUpdate", { params: { id: c.conversation.id }, body: { archived: true } });
    assert.deepEqual((await f.root.call<Conversation[]>("conversationList")).map((x) => x.id), ["C-2"], "archived ones leave the list");
    assert.deepEqual((await f.root.call<Conversation[]>("conversationList", { query: { archived: "only" } })).map((x) => x.id), ["C-1"]);
    assert.equal((await f.root.call<Conversation[]>("conversationList", { query: { archived: "include" } })).length, 2);
    assert.deepEqual(f.team.lead().list.counts(), { open: 1, waiting: 0, done: 0 }, "the Lead's list counts what shows");
    assert.equal((await f.root.call<TeamState>("teamGet")).archivedConversations, 1);
    assert.throws(() => s.archive("C-2", true, "member-2"), /Only the Lead or the engineer/);
    s.send({ from: "member-1", conversationId: "C-1", text: "One more thing.", requestId: "a-3" });
    assert.equal(s.get("C-1")?.archivedAt, undefined, "a new message brings it back");
    assert.ok(s.archive("C-1", true, "lead").archivedAt, "the Lead archives");
  } finally {
    await f.close();
  }
});

test("a done conversation takes no more agent messages until it is reopened, so late chatter never undoes a close", async () => {
  const f = await boot();
  try {
    const s = f.team.service;
    const c = s.send({ from: "member-1", to: ["member-2"], title: "Lanes", text: "Which lane do you take?", requestId: "d-1" }).conversation;
    s.close(c.id, "Settled: member-1 tests, member-2 docs.", "lead");
    await idle(f, "lead");
    const late = await send(f.root, `post in ${c.id}: Agreed, docs it is.`);
    assert.match(late.answer?.text ?? "", new RegExp(`${c.id} is done: "Settled.*reopen it first`));
    const kept = s.get(c.id)!;
    assert.equal(kept.status, "done", "still done");
    assert.equal(kept.summary, "Settled: member-1 tests, member-2 docs.", "the summary is kept");
    s.update(c.id, { status: "open" }, "lead");
    const reopened = await send(f.root, `post in ${c.id}: New work: member-2, add the API docs too.`);
    assert.match(reopened.answer?.text ?? "", /^Sent M-\d+/);
    await f.root.call("conversationUpdate", { params: { id: c.id }, body: { status: "done", summary: "Done again." } });
    await f.root.call("conversationPost", { params: { id: c.id }, body: { text: "One more thing." } });
    assert.equal(s.get(c.id)!.status, "open", "the engineer's message still reopens it");
  } finally {
    await f.close();
  }
});

test("decisions: the Lead asks with team_ask, the card holds the answer, the answer wakes the Lead, and each kind checks its answer", async () => {
  const f = await boot();
  try {
    const s = f.team.service;
    const c = s.send({ from: "lead", to: ["member-1"], title: "Slow images", text: "Check the slowdown.", requestId: "dc-0" }).conversation;
    await idle(f, "lead");
    const asked = await send(f.root, `decide yes-no in ${c.id}: Hand it to the Engineer?`);
    assert.match(asked.answer?.text ?? "", new RegExp(`Asked .* to decide in ${c.id}`));
    const [open] = await f.root.call<TeamMessage[]>("decisionList");
    assert.equal(open.decision?.kind, "yes-no");
    assert.deepEqual(open.to, ["engineer"], "a decision is for the engineer and wakes no agent");
    assert.equal(s.get(c.id)!.decisionsOpen, 1, "the list marks the conversation");

    await assert.rejects(f.root.call("conversationDecide", { params: { id: c.id, mid: open.id }, body: { value: "maybe" } }), (e: TsfError) => e.status === 400 && /Yes or No/.test(e.message));
    const decided = await f.root.call<{ message: TeamMessage; answer: TeamMessage }>("conversationDecide", { params: { id: c.id, mid: open.id }, body: { value: "yes" } });
    assert.equal(decided.message.decision?.answer?.value, "Yes");
    assert.equal(decided.message.decision?.answer?.messageId, decided.answer.id);
    assert.equal(decided.answer.from, "engineer");
    assert.deepEqual(decided.answer.to, ["lead"], "the answer goes back to whoever asked");
    assert.match(decided.answer.text, /^Decision on M-\d+, "Hand it to the Engineer\?": \*\*Yes\*\*$/);
    assert.equal(s.get(c.id)!.decisionsOpen, undefined);
    assert.deepEqual(await f.root.call<TeamMessage[]>("decisionList"), []);
    await assert.rejects(f.root.call("conversationDecide", { params: { id: c.id, mid: open.id }, body: { value: "no" } }), /decided already: Yes/);
    await until(async () => (await teamInputs(f, "lead")).some((i) => i.kind === "user" && /Decision on M-/.test(i.text)), 10_000, "the answer wakes the Lead");

    const ask = (n: number, decision: object) => s.send({ from: "lead", to: ["engineer"], conversationId: c.id, text: "Context.", requestId: `dc-${n}`, decision }).message.id;
    assert.throws(() => ask(1, { kind: "choice", question: "Which?", options: ["Only one"] }), /2 to 8/);
    assert.throws(() => s.send({ from: "engineer", conversationId: c.id, text: "x", requestId: "dc-2", decision: { kind: "yes-no", question: "?" } }), /agents ask them/);
    const choice = ask(3, { kind: "choice", question: "Which style first?", options: ["Watercolor", "Pixel", "3D"] });
    assert.equal(s.decide(choice, { value: "2" }).message.decision?.answer?.value, "Pixel", "an option by its number");
    const multi = ask(4, { kind: "multi", question: "Which presets?", options: ["Watercolor", "Pixel", "3D"] });
    assert.deepEqual(s.decide(multi, { value: "3d, watercolor" }).message.decision?.answer?.value, ["Watercolor", "3D"], "in the options' order");
    const amount = ask(5, { kind: "amount", question: "How much off?", min: 0, max: 50, step: 5, default: 20, unit: "%" });
    const off = s.decide(amount, { value: 42 });
    assert.equal(off.message.decision?.answer?.value, 40, "snapped to the step");
    assert.match(off.answer!.text, /\*\*40 %\*\*/);
    const other = ask(6, { kind: "yes-no", question: "Ship today?" });
    assert.match(s.decide(other, { value: "yes", other: "Tomorrow, after the review" }).answer!.text, /\*\*Other: Tomorrow, after the review\*\*/);

    // The X: an ignored card closes. Whoever asked hears it only when it was waiting on the answer.
    const waits = ask(7, { kind: "yes-no", question: "Refund it?" });
    const ignored = s.decide(waits, { ignored: true });
    assert.equal(ignored.message.decision?.answer?.ignored, true);
    assert.match(ignored.answer!.text, /ignored the decision on M-\d+, "Refund it\?"\. Do not wait for it/);
    const optional = ask(8, { kind: "yes-no", question: "Want a weekly digest?", blocking: false });
    const quiet = s.decide(optional, { ignored: true });
    assert.equal(quiet.answer, undefined, "a card that did not block tells nobody");
    assert.equal(quiet.message.decision?.answer?.ignored, true);
    assert.equal(s.get(c.id)!.decisionsOpen, undefined, "ignored cards leave the Decide count");

    // The asker takes a card back when it no longer matters, with its reasoning; nobody else can.
    const stale = ask(9, { kind: "yes-no", question: "Retry the provider?" });
    assert.throws(() => s.withdraw(stale, "member-1", "Not mine."), /Only the member that asked/);
    assert.throws(() => s.withdraw(stale, "lead", "  "), /Give the reasoning/);
    const withdrawn = s.withdraw(stale, "lead", "The retry already worked.");
    assert.deepEqual([withdrawn.decision?.answer?.withdrawn, withdrawn.decision?.answer?.reasoning], [true, "The retry already worked."]);
    assert.throws(() => s.decide(stale, { value: "yes" }), /decided already: Withdrawn/);
    assert.throws(() => s.withdraw(stale, "lead", "Again."), /withdrawn already/);
    assert.equal(s.get(c.id)!.decisionsOpen, undefined, "a withdrawn card leaves the Decide count");
  } finally {
    await f.close();
  }
});

test("the engineer: a name and two colors on the team, an @handle agents tag them with, and a tag that names them as a recipient", async () => {
  const f = await boot();
  try {
    const lead = await f.client("lead").call<{ rendered: string }>("promptGet");
    assert.match(lead.rendered, /`engineer` The engineer: the human who owns this team, not an agent/);
    assert.match(lead.rendered, /write to or about them as @engineer/);
    const tagged = f.team.service.send({ from: "member-1", to: ["member-2"], title: "Tag", text: "@engineer this needs you.", requestId: "tag-1" });
    assert.deepEqual([...tagged.message.to].sort(), ["engineer", "member-2"], "a tag names the engineer; it wakes no agent");

    const named = await f.root.call<TeamState>("teamPatch", { body: { engineerName: "  Sam  " } });
    assert.equal(named.settings.engineerName, "Sam");
    const member = await f.client("member-1").call<{ rendered: string }>("promptGet");
    assert.match(member.rendered, /write to or about them as @Sam/);
    assert.ok(f.team.service.send({ from: "member-1", to: ["member-2"], conversationId: tagged.conversation.id, text: "@Sam again.", requestId: "tag-2" }).message.to.includes("engineer"));
    await assert.rejects(f.root.call("teamPatch", { body: { engineerName: "@lead" } }), /cannot hold @/);

    assert.deepEqual(named.settings.engineerColors, { primary: "#e5357f", secondary: "#f59e0b" }, "the default colors");
    const colored = await f.root.call<TeamState>("teamPatch", { body: { engineerColors: { primary: "#112233" } } });
    assert.deepEqual(colored.settings.engineerColors, { primary: "#112233", secondary: "#f59e0b" });
    await assert.rejects(f.root.call("teamPatch", { body: { engineerColors: { secondary: "pink" } } }), /hex color/);
  } finally {
    await f.close();
  }
});

test("a delivery that fails shows on the message, and a restart delivers it once", async () => {
  const first = await boot();
  const agent = first.team.member("member-2")!.agent();
  const original = agent.sendTeam.bind(agent);
  agent.sendTeam = async () => {
    throw new Error("PromptError: factory/USER_PROMPT_team_message.md is missing variables: addressed");
  };
  first.team.service.send({ from: "member-1", to: ["member-2"], title: "Lost", text: "Can you see this?", requestId: "lost-1" });
  const shown = await until(() => first.team.service.read("C-1").messages[0].undelivered, 5000, "the failure to show");
  assert.equal(shown[0].member, "member-2");
  assert.match(shown[0].error, /missing variables/);
  agent.sendTeam = original;
  await first.close();
  const second = await boot(first.data);
  try {
    await until(async () => (await teamInputs(second, "member-2")).length === 1, 5000, "the retry to land");
    assert.equal(second.team.service.read("C-1").messages[0].undelivered, undefined, "delivered now");
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await teamInputs(second, "member-2")).length, 1, "once");
  } finally {
    await second.close();
  }
});

test("guards: the message cap and the open-conversation cap refuse with a clear error, and the engineer can still post", async () => {
  const f = await boot();
  try {
    await f.root.call("teamPatch", { body: { communication: { maxMessagesPerConversation: 4, maxOpenConversations: 2 } } });
    const s = f.team.service;
    const first = s.send({ from: "member-1", to: ["member-2"], title: "One", text: "1", requestId: "g-1" });
    for (let i = 2; i <= 4; i++) s.send({ from: "member-1", conversationId: first.conversation.id, to: ["member-2"], text: String(i), requestId: `g-${i}` });
    assert.throws(() => s.send({ from: "member-2", conversationId: first.conversation.id, to: ["member-1"], text: "5", requestId: "g-5" }), /limit of 4.*summarize.*close it/s);
    const engineer = await f.root.call<{ message: { id: string } }>("conversationPost", { params: { id: first.conversation.id }, body: { text: "Engineer here." } });
    assert.ok(engineer.message.id, "the engineer can always post");
    s.send({ from: "member-2", to: ["member-3"], title: "Two", text: "x", requestId: "g-6" });
    assert.throws(() => s.send({ from: "member-3", to: ["member-1"], title: "Three", text: "x", requestId: "g-7" }), /2 conversations open.*Close one/s);
    assert.throws(() => s.send({ from: "member-1", to: ["member-1"], title: "Me", text: "x", requestId: "g-8" }), /to yourself/);
    assert.throws(() => s.send({ from: "member-1", to: ["nobody"], title: "Who", text: "x", requestId: "g-9" }), /Unknown member nobody/);
    await assert.rejects(f.root.call("conversationUpdate", { params: { id: "C-2" }, body: { status: "done" } }), (e: TsfError) => e.status === 400 && /summary/.test(e.message));
    await f.root.call("conversationUpdate", { params: { id: "C-2" }, body: { status: "done", summary: "Settled." } });
    assert.ok(s.send({ from: "member-3", to: ["member-1"], title: "Three", text: "x", requestId: "g-7" }).message.id, "a closed conversation frees a slot");
  } finally {
    await f.close();
  }
});

test("team_settings changes a member's settings and tells that member what changed and why", async () => {
  const f = await boot();
  try {
    const answer = await send(f.root, "put member-2 on B");
    assert.match(answer.answer?.text ?? "", /Changed Member 2/);
    assert.equal((await f.client("member-2").call<Settings>("settingsGet")).agent.model, "B");
    const notice = (await f.root.call<Conversation[]>("conversationList")).find((c) => c.title === "Settings for Member 2")!;
    assert.ok(notice, "a settings conversation with the member");
    assert.deepEqual([...notice.participants].sort(), ["lead", "member-2"]);
    const b = DEFAULT_STACK.find((m) => m.grade === "B")!;
    const thinking = b.thinking === "high" ? "" : `; thinking from high to ${b.thinking}`;
    assert.equal(notice.last?.text, `The Lead changed model from Workhorse A to Workhorse B${thinking}, because the engineer wants it cheaper.`);
    await until(async () => (await teamInputs(f, "member-2")).length === 1, 5000, "the notice reaches member-2");
    await send(f.root, "put member-2 on C");
    assert.equal((await f.root.call<Conversation[]>("conversationList")).filter((c) => c.title === "Settings for Member 2").length, 1, "notices share one conversation");
  } finally {
    await f.close();
  }
});

test("the Lead holds no member work tool, its coding tools are on, and members have no Lead tools", async () => {
  const f = await boot();
  try {
    const lead = await f.root.call<FactoryState>("state");
    const work = /^(pages_|image_|tickets_|support_|query_analytics|kanban_|components_)/;
    assert.deepEqual(lead.tools.filter((t) => work.test(t.name)).map((t) => t.name), [], "no work tools on the Lead");
    for (const t of ["read", "write", "edit", "bash"]) assert.equal(lead.tools.find((x) => x.name === t)?.enabled, true, `${t} is on in the Empty Factory`);
    for (const t of ["team_read", "team_settings", "team_interrupt", "team_send", "team_members", "team_conversations", "team_status"]) assert.ok(lead.tools.some((x) => x.name === t), t);
    const member = await f.client("member-1").call<FactoryState>("state");
    for (const t of ["team_read", "team_settings", "team_interrupt"]) assert.ok(!member.tools.some((x) => x.name === t), `member-1 has no ${t}`);
    for (const t of ["team_send", "pages_create", "image_create"]) assert.ok(member.tools.some((x) => x.name === t), `member-1 has ${t}`);
    assert.equal(member.extensions.find((e) => e.name === "team")?.locked, true, "team is always on");
  } finally {
    await f.close();
  }
});

test("the look is the team's: a member's theme and hotkey change every member, and its own theme variant is its own", async () => {
  const f = await boot();
  try {
    await f.client("member-1").call("settingsPatch", { body: { theme: "midnight", hotkeys: { cron: "shift+c" } } });
    const m3 = await f.client("member-3").call<Settings>("settingsGet");
    assert.equal(m3.theme, "midnight");
    assert.deepEqual(m3.hotkeys, { cron: "shift+c" });
    const teamFile = JSON.parse(readFileSync(join(f.data, "settings.json"), "utf8")) as { look: { theme: string }; members: { id: string; theme: { accent: string; tint: number } }[] };
    assert.equal(teamFile.look.theme, "midnight");
    const memberFile = JSON.parse(readFileSync(f.settingsFile, "utf8")) as Record<string, unknown>;
    assert.ok(!("theme" in memberFile) && !("hotkeys" in memberFile) && !("memberTheme" in memberFile), "a member's file holds none of the look");
    await f.client("member-2").call("settingsPatch", { body: { memberTheme: { accent: "slot-4", tint: 0.08 } } });
    const after = JSON.parse(readFileSync(join(f.data, "settings.json"), "utf8")) as typeof teamFile;
    assert.deepEqual(after.members.find((m) => m.id === "member-2")!.theme, { accent: "slot-4", tint: 0.08 });
    await assert.rejects(f.client("member-2").call("settingsPatch", { body: { memberTheme: { tint: 0.5 } } }), (e: TsfError) => e.status === 400);
    const cards = (await f.root.call<TeamState>("teamGet")).members;
    assert.notEqual(cards[0].theme.vars.bg, cards[2].theme.vars.bg, "each member wears its own variant");
    assert.equal(cards[0].theme.vars.text, cards[2].theme.vars.text, "text never changes");
  } finally {
    await f.close();
  }
});

test("D5b: the Lead is in every conversation, a member-to-member message does not wake it, and status lines show on cards", async () => {
  const f = await boot();
  try {
    const sent = f.team.service.send({ from: "member-1", to: ["member-2"], title: "Direct", text: "Can you look at this?", requestId: "d5b-1" });
    assert.equal(sent.conversation.kind, "direct");
    assert.deepEqual([...sent.conversation.participants].sort(), ["lead", "member-1", "member-2"]);
    await until(async () => (await teamInputs(f, "member-2")).length === 1, 5000, "member-2 hears it");
    await idle(f, "member-2");
    assert.equal((await teamInputs(f, "lead")).length, 0, "the Lead was not woken");
    const visible = f.team.service.list({ viewer: "member-3" });
    assert.equal(visible.length, 0, "member-3 is not in it");
    assert.equal(f.team.service.list({ viewer: "lead" }).length, 1, "the Lead sees it");
    await send(f.client("member-3"), "status working Measuring the checkout funnel");
    const card = (await f.root.call<TeamState>("teamGet")).members.find((m) => m.id === "member-3")!;
    assert.equal(card.line?.state, "working");
    assert.equal(card.line?.text, "Measuring the checkout funnel");
  } finally {
    await f.close();
  }
});

test("team check-in: code reads each member's day for free, then the Lead asks every member in one conversation", async () => {
  const f = await boot(undefined, { jobs: "real" });
  try {
    const job = (await f.root.call<{ id: string; schedule?: string; error?: string }[]>("jobList")).find((j) => j.id === "team-check-in");
    assert.equal(job?.error, undefined);
    assert.equal(job?.schedule, "0 9 * * *", "a suggested schedule, off until someone turns it on");
    f.team.service.setStatus("member-1", { state: "working", text: "Mapping the server" });
    const run = await f.root.call<JobRunInfo>("jobRun", { params: { id: "team-check-in" }, body: { waitMs: 30_000 } });
    assert.equal(run.status, "done", run.error);
    assert.deepEqual(run.steps.map((s) => [s.key, s.kind]), [["read", "code"], ["ask", "agent"]]);
    assert.match(run.steps[0].note ?? "", /^3 members read, 1 with a status line/);
    const asked = (await transcript(f, "lead")).find((x) => x.kind === "user" && /## Each Member's Day/.test(x.text));
    assert.match(asked?.kind === "user" ? asked.text : "", /Member 1 \(`member-1`\): status working, "Mapping the server".*in Pages changed in the last 24 hours/);
  } finally {
    await f.close();
  }
});

test("D5b: team-catch-up is free when nothing is new, makes one agent step when something is, and moves its cursor", async () => {
  const f = await boot(undefined, { jobs: "real" });
  try {
    const lead = f.team.lead();
    const run = async () => {
      const r = await f.root.call<JobRunInfo>("jobRun", { params: { id: "team-catch-up" }, body: { waitMs: 15_000 } });
      assert.equal(r.status, "done", r.error);
      return r;
    };
    const leadRuns = async () => (await f.root.call<TracesPage>("traces")).runs.length;
    const before = await leadRuns();
    const quiet = await run();
    assert.ok(!quiet.steps.some((s) => s.kind === "agent"), "no model call");
    assert.equal(quiet.cost, 0);
    assert.equal(await leadRuns(), before, "the Lead did not run");
    f.team.service.send({ from: "member-1", to: ["member-2"], title: "Between members", text: "Numbers for the card step?", requestId: "cu-1" });
    f.team.service.setStatus("member-2", { state: "working", text: "Measuring the card step" });
    await until(async () => (await teamInputs(f, "member-2")).length === 1, 5000);
    await idle(f, "member-2");
    const busy = await run();
    const agentSteps = busy.steps.filter((s) => s.kind === "agent");
    assert.equal(agentSteps.length, 1, "one agent step");
    assert.match(busy.steps.find((s) => s.key === "read")?.note ?? "", /1 unseen messages, 1 status changes/);
    assert.deepEqual(f.team.service.cursor().message, 1, "the cursor moved past the message");
    const again = await run();
    assert.ok(!again.steps.some((s) => s.kind === "agent"), "the next run is quiet");
    assert.ok(lead.cron.list().some((c) => c.id === "team-catch-up" && c.enabled && c.schedule === "* * * * *"), "on every minute by default");
  } finally {
    await f.close();
  }
});

test("D5b: a catch-up tick is skipped while the Lead is busy", async () => {
  const f = await boot(undefined, { jobs: "real" });
  try {
    const lead = f.team.lead();
    void lead.agent().send({ content: "run sleep 1", requestId: "busy-1" });
    await until(() => lead.agent().info().status !== "idle", 5000, "the Lead to work");
    const cron = lead.cron as unknown as { cursor: number };
    cron.cursor = Date.now() - 61_000;
    await lead.cron.tick();
    const entry = lead.cron.list().find((c) => c.id === "team-catch-up");
    assert.equal(entry?.skipped?.reason, "The Lead is busy");
    assert.equal(lead.jobs.runs(5, "team-catch-up").length, 0, "no run started");
    await idle(f, "lead");
  } finally {
    await f.close();
  }
});
