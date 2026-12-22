import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { LEARNING_JOB, type JobRunInfo, type Ticket, type TeamState } from "@tsf/shared";
import { silentLogger } from "#durable";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/factory/db.ts";
import { migrate } from "../src/migrate.ts";
import { openTeam } from "../src/team/team.ts";
import { boot, send, tempDir, TOKEN } from "./boot.ts";

test("LearnHarness keeps a single board, a separate analyst and legacy routes", async () => {
  const f = await boot(undefined, { fresh: false, member: "developer", jobs: "real" });
  try {
    const { team, root } = f;
    const developer = team.member("developer")!, analyst = team.member("analyst")!;
    assert.equal(analyst.tickets,developer.tickets);
    assert.equal(analyst.telegram,developer.telegram);
    assert.equal(analyst.deploy,developer.deploy);
    assert.notEqual(analyst.traces,developer.traces);
    assert.equal(team.lead().cron.list().some(c => c.enabled),false);
    assert.deepEqual(analyst.jobs.list().map(j => j.id),[LEARNING_JOB]);
    assert.ok(!developer.jobs.get(LEARNING_JOB));
    for (const member of [team.lead(),analyst]) {
      const tools = member.state().tools.map(t => t.name);
      for (const name of ["bash","write","edit","kanban_tickets","tsf_cron","subagents_run"])
        assert.ok(!tools.includes(name), name);
      await assert.rejects(f.client(member.member.id).call("ticketCreate",{body:{title:"no"}}));
      await assert.rejects(f.client(member.member.id).call("subagentRun",{body:{name:"No",prompt:"no",extensions:["coding-tools"]}}));
    }
    await send(root,"put analyst on B");
    assert.equal(analyst.settings.get().agent.model,"S");
    const ticket = await root.call<Ticket>("ticketCreate",{body:{title:"Fixture"}});
    assert.equal(developer.list.read(ticket.id)?.status,"queue");
    assert.equal(developer.list.search("fixture")[0].id,ticket.id);
    assert.equal(developer.list.read(ticket.id)?.body,undefined);
    assert.deepEqual(await root.call("ticketList"),await f.api.call("ticketList"));
    const busy = send(f.api,"run sleep 2");
    for (let i=0;i<60 && developer.agent().info().status === "idle";i++) await delay(20);
    const history = await root.call<JobRunInfo>("jobRun",{params:{id:LEARNING_JOB},body:{input:{mode:"history"},waitMs:5000}});
    assert.equal(history.status,"done");
    await send(f.client("analyst"), "What is in this saved history?");
    assert.notEqual(team.handle.member("developer").card().agent.status,"idle");
    await busy;
    assert.equal(analyst.jobs.getRun(history.id)?.id,history.id);
    assert.equal(developer.jobs.getRun(history.id),undefined);
    await assert.rejects(f.api.call("jobRunStop",{params:{id:String(history.id)}}));
    assert.deepEqual(await root.call("jobRunGet",{params:{id:String(history.id)}}),history);
    assert.equal(team.handle.member("analyst").jobRuns().length,1);
    const msg = { from:"lead",to:["analyst"],title:"Request",text:"Проанализируй уроки TSF_TEST_REQUEST_ANALYSIS",requestId:"same-message" };
    team.service.send(msg);
    team.service.send(msg);
    for (let i=0;i<100 && !developer.tickets.list().some(t=>t.learningRunId);i++) await delay(50);
    const pending = developer.tickets.list().filter(t=>t.learningRunId);
    assert.equal(pending.length,1);
    const runId = pending[0].learningRunId!;
    assert.equal(analyst.jobs.getRun(runId)?.status,"running");
    assert.ok(!analyst.jobs.getRun(runId)?.steps.some(step => step.key === "collect"));
    await root.call("learningDecision",{params:{id:pending[0].id},body:{runId,approved:false}});
    await assert.rejects(root.call("learningDecision",{params:{id:pending[0].id},body:{runId,approved:true}}));
    await analyst.jobs.wait(runId,5000);
    assert.ok(!analyst.jobs.getRun(runId)?.steps.some(step => step.key === "collect"));
    const cards = (await root.call<TeamState>("teamGet")).members;
    assert.deepEqual(cards.map(m=>m.id),["lead","developer","analyst"]);
    assert.equal(cards[1].view.total,developer.tickets.list().length);
    const schedule = analyst.cron.update(LEARNING_JOB, { enabled: true }, true);
    assert.ok(analyst.cron.learningAllowed(schedule));
    const stack = analyst.settings.get().models.stack.map(row => row.grade === "S" ? { ...row, model:"fixture/alternate" } : row);
    analyst.settings.patch({ models:{ stack } });
    assert.equal(analyst.cron.learningAllowed(schedule),false);
    assert.throws(() => analyst.cron.update(LEARNING_JOB, { enabled:true }), /подтверди/);
    analyst.cron.update(LEARNING_JOB, { enabled:true }, true);
    assert.ok(analyst.cron.learningAllowed(schedule));
  } finally { await f.close(); }
});

test("TSF-2 snapshot, split, paused restart, rollback after a human decision and profile rotation", async () => {
  const tmp = tempDir(), old = join(tmp,"old/.tsf/apps/tsf-server/.data");
  const source = join(tmp,"backup"), target = join(tmp,"import"), data = join(target,"data");
  mkdirSync(old,{recursive:true});
  writeFileSync(join(tmp,"old/.tsf/settings.json"),"{}");
  writeFileSync(join(old,"auth.json"),"{}");
  const db = openDb(join(old,"tsf.sqlite"));
  const seed = await boot();
  await send(seed.api,"Preserve this private conversation");
  await seed.close();
  copyFileSync(join(seed.data,"members/member-1/agent.sqlite"),join(old,"agent.sqlite"));
  db.prepare("INSERT INTO job_runs(id,job_id,job_name,trigger,status,started_at,input) VALUES(80,?,?,'user','running',1,?)")
    .run(LEARNING_JOB,"History",JSON.stringify({mode:"history"}));
  db.exec("INSERT INTO preferences(id,text,weight,load,condition,source,created_at,updated_at) VALUES('keep','example',1,'eager','','user',1,1)");
  await migrate("snapshot",join(tmp,"old"),join(tmp,"online"));
  assert.ok(!existsSync(join(tmp,"online/auth.json")));
  db.close();
  await migrate("offline-snapshot",join(tmp,"old"),source);
  await migrate("import",source,target);
  await assert.rejects(migrate("import",source,target),/EEXIST/);
  const config = () => loadConfig({TSF_DATA_DIR:data,TSF_ROOT:tmp,TSF_SETTINGS:join(target,"settings.json"),TSF_ENV_FILE:"none",TSF_PROVIDER:"faux",TSF_TOKEN:TOKEN});
  const pause = join(data,"migration-mode");
  renameSync(pause, pause + ".test");
  assert.throws(config, /Missing migration-mode/);
  renameSync(pause + ".test", pause);
  const manifest = join(data,"migration.json");
  const imported = JSON.parse(readFileSync(manifest,"utf8"));
  writeFileSync(pause,"active");
  writeFileSync(manifest, JSON.stringify({ ...imported, offline:false }));
  assert.throws(config, /cannot be activated/);
  writeFileSync(manifest, JSON.stringify({ ...imported, offline:undefined }));
  assert.throws(config, /Incomplete LearnHarness/);
  writeFileSync(manifest, JSON.stringify(imported));
  writeFileSync(pause,"verify");
  for (let i=0;i<2;i++) {
    const team = await openTeam(config(),silentLogger);
    try {
      assert.equal(team.config.mode,"verify");
      const analyst = team.member("analyst")!;
      assert.equal(analyst.jobs.getRun(80)?.traceMember,"developer");
      assert.equal(analyst.jobs.getRun(80)?.status,"running");
      assert.equal(analyst.preferences.list().length,0);
      assert.equal(team.member("developer")!.preferences.list().length,1);
    } finally { await team.close(); }
  }
  await migrate("compare",source,target);
  await migrate("rollback-copy",target,join(tmp,"before"));
  writeFileSync(join(data,"migration-mode"),"active");
  const live = await openTeam(config(),silentLogger,{cron:false});
  try {
    const dev = live.member("developer")!, analyst = live.member("analyst")!;
    assert.equal((await analyst.jobs.wait(80,3000))?.status,"done");
    const next = analyst.jobs.run(LEARNING_JOB,{trigger:"user",input:{mode:"history"}});
    assert.equal(next.id,81);
    assert.equal(next.traceMember,"analyst");
    await analyst.jobs.wait(next.id,3000);
    const ticket = dev.tickets.create({id:"check",title:"Check"});
    dev.tickets.askGate(ticket.id,{question:"Ready?",commit:"aaaa11112222"});
    dev.tickets.answerGate(ticket.id,"needs_work","More tests");
  } finally { await live.close(); }
  for(const id of ["developer","analyst","lead"])
    writeFileSync(join(data,"members",id,"auth.json"),JSON.stringify({fixture:id}));
  const restored = join(tmp,"after");
  await migrate("rollback-copy",target,restored);
  assert.equal(JSON.parse(readFileSync(join(restored,"auth.json"),"utf8")).fixture,"developer");
  const copy = openDb(join(restored,"tsf.sqlite"));
  try {
    assert.equal(copy.prepare("SELECT json_extract(gate,'$.status') s FROM tickets WHERE id='check'").get()?.s,"needs_work");
    assert.equal(copy.prepare("SELECT count(*) n FROM job_runs WHERE status='done'").get()?.n,2);
  } finally { copy.close(); }
});
