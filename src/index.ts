import { DurableObject } from "cloudflare:workers";
import { Engine, blankRoom, type Room } from "./engine";
import { DATA } from "./roles";

interface Env { ASSETS: Fetcher; GAME: DurableObjectNamespace<GameRoom> }

const CODE = /^[A-Z]{4}$/;
const ROOM_TTL = 3 * 24 * 3600 * 1000;           // forget rooms idle for 3 days
const DATA_JSON = JSON.stringify(DATA);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/ws") {
      const code = (url.searchParams.get("room") || "").toUpperCase();
      if (!CODE.test(code)) return new Response("Room codes are four letters.", { status: 400 });
      return env.GAME.get(env.GAME.idFromName("room:" + code)).fetch(request);
    }
    if (url.pathname === "/api/data") {
      return new Response(DATA_JSON, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" } });
    }
    // Pretty room links like /ABCD serve the app.
    if (/^\/[A-Za-z]{4}\/?$/.test(url.pathname)) {
      return env.ASSETS.fetch(new Request(new URL("/", url), request));
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

interface Attachment { id: string; code: string }

export class GameRoom extends DurableObject<Env> {
  private room: Room | null = null;
  private ready: Promise<void>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keepalive pings are answered without waking the room.
    try { (ctx as any).setWebSocketAutoResponse(new (globalThis as any).WebSocketRequestResponsePair("ping", "pong")); } catch { /* older runtime */ }
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<Room>("room");
      this.room = saved && saved.v === 2 ? saved : null;
    });
  }

  async fetch(req: Request): Promise<Response> {
    await this.ready;
    if (req.headers.get("Upgrade") !== "websocket") return new Response("WebSocket required", { status: 426 });
    const code = (new URL(req.url).searchParams.get("room") || "").toUpperCase();
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ id: "", code } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private sockets() {
    return this.ctx.getWebSockets().map(ws => ({ ws, a: (ws.deserializeAttachment() || {}) as Attachment }));
  }
  private onlineIds() { return new Set(this.sockets().map(s => s.a.id).filter(Boolean)); }

  private engine(code: string) {
    if (!this.room) this.room = blankRoom(code, Date.now());
    const e = new Engine(this.room, Date.now());
    e.online = this.onlineIds();
    return e;
  }

  private send(ws: WebSocket, msg: unknown) { try { ws.send(JSON.stringify(msg)); } catch { /* socket gone */ } }

  private broadcast(e: Engine) {
    for (const { ws, a } of this.sockets()) {
      if (!a.id) continue;
      if (!this.room || !this.room.hostId) { this.send(ws, { t: "noroom" }); continue; }
      this.send(ws, e.view(a.id));
    }
  }

  private async commit(e: Engine) {
    for (const d of e.direct) for (const { ws, a } of this.sockets()) if (a.id === d.id) {
      this.send(ws, d.msg);
      if (d.msg?.t === "kicked") try { ws.close(4001, "Removed"); } catch { /* ignore */ }
    }
    e.direct = [];
    if (this.room) await this.ctx.storage.put("room", this.room);
    await this.schedule(e);
    this.broadcast(e);
  }

  private async schedule(e: Engine) {
    const next = e.nextAlarm();
    const cleanup = (this.room?.touched || Date.now()) + ROOM_TTL;
    const at = next ? Math.min(next, cleanup) : cleanup;
    await this.ctx.storage.setAlarm(at);
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    await this.ready;
    let m: any;
    try { m = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)); } catch { return; }
    if (!m || typeof m !== "object") return;
    const a = (ws.deserializeAttachment() || {}) as Attachment;
    const id = String(m.id || a.id || "");
    if (!id || id.length < 16 || id.length > 80) return this.send(ws, { t: "error", message: "Your session is invalid. Reload the page." });
    if (a.id !== id) ws.serializeAttachment({ id, code: a.code } satisfies Attachment);

    if (m.type === "ping") return this.send(ws, { t: "pong", now: Date.now() });

    const e = this.engine(a.code);
    if (m.type === "hello") {
      e.presence(id, true);
      if (!this.room?.hostId) { this.send(ws, { t: "noroom" }); if (e.dirty) await this.ctx.storage.put("room", this.room); return; }
      e.tick();
      if (e.dirty) { await this.commit(e); return; }
      this.broadcast(e); // presence changed: everyone sees who is online
      return;
    }
    e.tick();
    const err = e.act(id, m);
    if (err) this.send(ws, { t: "error", message: err, ref: m.type });
    else this.send(ws, { t: "ok", ref: m.type });
    if (e.dirty || e.direct.length) await this.commit(e);
  }

  async webSocketClose(ws: WebSocket) { await this.left(ws); }
  async webSocketError(ws: WebSocket) { await this.left(ws); }

  private async left(ws: WebSocket) {
    await this.ready;
    const a = (ws.deserializeAttachment() || {}) as Attachment;
    try { ws.close(1000, "bye"); } catch { /* already closed */ }
    if (!a.id || !this.room) return;
    const e = this.engine(a.code);
    e.online.delete(a.id);
    for (const s of this.sockets()) if (s.ws !== ws && s.a.id === a.id) e.online.add(a.id);
    e.presence(a.id, e.online.has(a.id));
    if (e.dirty) await this.ctx.storage.put("room", this.room);
    this.broadcast(e);
  }

  async alarm() {
    await this.ready;
    if (!this.room) return;
    const now = Date.now();
    if (now - this.room.touched >= ROOM_TTL && this.ctx.getWebSockets().length === 0) {
      this.room = null;
      await this.ctx.storage.deleteAll();
      return;
    }
    const e = this.engine(this.room.code);
    e.tick();
    await this.commit(e);
  }
}
