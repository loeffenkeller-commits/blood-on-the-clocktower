// Drives the real GameRoom Durable Object through mock sockets and checks every player sees every change.
import assert from "node:assert/strict";
globalThis.WebSocketRequestResponsePair = class {};
const { GameRoom } = await import("../src/index.ts");

function makeRoom() {
  const sockets = [], store = new Map();
  const ctx = {
    storage: { get: async (k) => store.get(k) && JSON.parse(store.get(k)), put: async (k, v) => { store.set(k, JSON.stringify(v)); }, deleteAll: async () => store.clear(), setAlarm: async (t) => { ctx.alarmAt = t; }, deleteAlarm: async () => {} },
    blockConcurrencyWhile: (f) => f(), acceptWebSocket: (w) => sockets.push(w), getWebSockets: () => sockets.filter((s) => !s.closed), setWebSocketAutoResponse() {},
  };
  return { obj: new GameRoom(ctx, {}), ctx, sockets };
}
function client(R, id) {
  const c = { id, inbox: [], closed: false, att: null };
  c.send = (s) => c.inbox.push(JSON.parse(s)); c.close = () => { c.closed = true; };
  c.serializeAttachment = (x) => { c.att = JSON.parse(JSON.stringify(x)); }; c.deserializeAttachment = () => c.att;
  R.sockets.push(c); c.serializeAttachment({ id: "", code: "GLUE" });
  c.say = async (type, extra = {}) => { await R.obj.webSocketMessage(c, JSON.stringify({ type, id, ...extra })); };
  c.last = () => [...c.inbox].reverse().find((m) => m.t === "state");
  return c;
}
const R = makeRoom();
const ids = Array.from({ length: 7 }, (_, i) => `glue-player-${i}-` + "q".repeat(12));
const cs = ids.map((id) => client(R, id));
await cs[0].say("create", { name: "Host" });
for (let i = 1; i < 7; i++) { await cs[i].say("hello"); await cs[i].say("join", { name: "P" + i }); }
assert.equal(cs[3].last().room.players.length, 7, "everyone sees all joins");
await cs[0].say("start");
assert.equal(cs[5].last().room.phase, "night");
// every player answers their prompt
for (const c of cs) {
  const me = c.last().me, ps = c.last().room.players, spec = me.prompt.spec;
  const others = ps.filter((p) => p.pid !== me.pid && (spec.target !== "dead" || !p.alive));
  if (me.prompt.kind === "decoy") await c.say("choose", { skip: true });
  else await c.say("choose", { targets: others.slice(0, spec.min).map((p) => p.pid), role: spec.char ? "Chef" : undefined });
}
assert.ok(R.ctx.alarmAt, "dawn is scheduled with an alarm");
const fire = async () => { await new Promise((r) => setTimeout(r, Math.max(0, R.ctx.alarmAt - Date.now()) + 20)); await R.obj.alarm(); };
await fire(); // the scheduled dawn
let v = cs[1].last();
if (v.room.phase === "night") { // ravenkeeper
  const rk = cs.find((c) => c.last().me.prompt?.kind === "raven");
  await rk.say("choose", { targets: [v.room.players[0].pid] }); await fire(); v = cs[1].last();
}
assert.equal(v.room.phase, "day", "dawn reached every phone");
// nomination must reach everyone (regression: nominate didn't broadcast)
const alive = v.room.players.filter((p) => p.alive);
const nominator = cs.find((c) => c.last().me.pid === alive[0].pid);
await nominator.say("nominate", { pid: alive[1].pid });
for (const c of cs) assert.equal(c.last().room.nomination?.to, alive[1].pid, "nomination broadcast to all");
await nominator.say("startVote");
for (const c of cs) assert.equal(c.last().room.nomination.state, "voting");
// private info stays private
for (const c of cs) { const st = c.last(); assert.equal(st.st, undefined); for (const p of st.room.players) assert.equal(p.role, undefined); }
console.log("glue tests passed");
