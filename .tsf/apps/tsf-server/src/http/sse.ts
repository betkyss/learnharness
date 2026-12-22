// GET /v1/stream: one Server-Sent Events stream per client. hello, then agent.snapshot and agent.batch for the factory
// agent, then page and ui frames from the bus, and a state frame whenever the factory changes (coalesced). Pings every
// 15 s. A client that falls far behind is cut off and reconnects to a fresh snapshot. Streams only watch: closing one
// never stops the agent.
import type { Request, Response } from "express";
import { watchEvents } from "@earendil-works/pi-durable";
import { API_VERSION, type Frame, type TeamFrame } from "@tsf/shared";
import type { Factory } from "../factory/factory.ts";
import type { Team } from "../team/team.ts";

const MAX_BUFFER = 2_000_000;
const MAX_BEHIND_MS = 30_000;
const HARD_BUFFER = 32_000_000;

/** A JSON copy for the stream with each image block's base64 replaced by its size. */
export function wire<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, v) =>
      v && typeof v === "object" && v.type === "image" && typeof v.data === "string" && v.data.length > 0
        ? { type: "image", mimeType: v.mimeType, data: "", bytes: Math.floor((v.data.length * 3) / 4) }
        : v,
    ),
  );
}

export class StreamHub {
  private readonly open = new Set<() => void>();
  closing = false;

  get size(): number {
    return this.open.size;
  }

  async serve(factory: Factory, req: Request, res: Response): Promise<void> {
    res.status(200).set({
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.flushHeaders();
    res.socket?.setNoDelay(true);
    let closed = false;
    let behindSince: number | undefined;
    const cleanups: (() => void)[] = [];
    const close = () => {
      if (closed) return;
      closed = true;
      this.open.delete(end);
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch {}
      }
    };
    const end = () => {
      res.end();
      close();
    };
    this.open.add(end);
    req.on("close", close);
    res.on("close", close);

    const send = (frame: Frame) => {
      if (closed) return;
      const behind = res.writableLength > MAX_BUFFER;
      if (!behind) behindSince = undefined;
      else behindSince ??= Date.now();
      if (res.writableLength > HARD_BUFFER || (behindSince !== undefined && Date.now() - behindSince > MAX_BEHIND_MS)) return end();
      res.write(`event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`);
    };
    const ping = setInterval(() => !closed && res.write(": ping\n\n"), 15_000);
    cleanups.push(() => clearInterval(ping));

    const agent = factory.agent();
    const { harness, ctx } = factory.durable;
    send({ type: "hello", apiVersion: API_VERSION, serverTime: Date.now(), conversationId: agent.conversationId });

    let lastState = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sendState = () => {
      timer = undefined;
      if (closed) return;
      try {
        const frame: Frame = { type: "state", state: factory.state() };
        const json = JSON.stringify(frame);
        if (json === lastState) return;
        lastState = json;
        send(frame);
      } catch (error) {
        factory.log.warn("stream.state_failed", { error: String(error) });
      }
    };
    const changed = () => {
      timer ??= setTimeout(sendState, 150);
    };
    cleanups.push(() => timer && clearTimeout(timer));
    sendState();

    const events = await watchEvents(harness, agent.conversation.id, ctx);
    if (closed) {
      await events.stop();
      return;
    }
    send({ type: "agent.snapshot", conversationId: agent.conversationId, snapshot: wire(events.snapshot) as never });
    events.start(async (batch) => {
      send({ type: "agent.batch", conversationId: agent.conversationId, events: wire(batch) as never });
    });
    cleanups.push(() => void events.stop());
    cleanups.push(factory.bus.onFrame(send));
    cleanups.push(factory.bus.onChange(changed));
    // Cron "next run" times and relative clocks move without a commit; refresh state once a minute.
    const minute = setInterval(changed, 60_000);
    cleanups.push(() => clearInterval(minute));
  }

  /** GET /v1/team/stream: every member's card in one coalesced team frame, and each conversation as it changes. */
  async serveTeam(team: Team, req: Request, res: Response): Promise<void> {
    res.status(200).set({
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.flushHeaders();
    res.socket?.setNoDelay(true);
    let closed = false;
    const cleanups: (() => void)[] = [];
    const close = () => {
      if (closed) return;
      closed = true;
      this.open.delete(end);
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch {}
      }
    };
    const end = () => {
      res.end();
      close();
    };
    this.open.add(end);
    req.on("close", close);
    res.on("close", close);
    const send = (frame: TeamFrame) => {
      if (closed) return;
      if (res.writableLength > HARD_BUFFER) return end();
      res.write(`event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`);
    };
    const ping = setInterval(() => !closed && res.write(": ping\n\n"), 15_000);
    cleanups.push(() => clearInterval(ping));
    send({ type: "hello", serverTime: Date.now() });

    let last = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sendTeam = () => {
      timer = undefined;
      if (closed) return;
      try {
        const frame: TeamFrame = { type: "team", team: team.state() };
        const json = JSON.stringify(frame);
        if (json === last) return;
        last = json;
        send(frame);
      } catch (error) {
        team.log.warn("stream.team_failed", { error: String(error) });
      }
    };
    // Cards move with every member's agent events: coalesce harder than one member's state.
    const changed = () => {
      timer ??= setTimeout(sendTeam, 250);
    };
    cleanups.push(() => timer && clearTimeout(timer));
    sendTeam();
    cleanups.push(team.onFrame(send));
    cleanups.push(team.onChange(changed));
    const minute = setInterval(changed, 60_000);
    cleanups.push(() => clearInterval(minute));
  }

  closeAll(): void {
    this.closing = true;
    for (const end of [...this.open]) end();
  }
}
