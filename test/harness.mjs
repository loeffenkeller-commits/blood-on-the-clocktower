import { Engine, blankRoom } from "../src/engine.ts";
import { ROLES, COUNTS } from "../src/roles.ts";
export { ROLES, COUNTS };

export class World {
  constructor(code = "TEST") { this.room = blankRoom(code, 1_000_000); this.clock = 1_000_000; this.ids = []; }
  eng() { const e = new Engine(this.room, this.clock); e.online = new Set(this.ids); return e; }
  act(id, msg, expectOk = true) {
    const e = this.eng(); e.tick(); const err = e.act(id, msg);
    if (err && expectOk) throw new Error(`${msg.type} by ${this.nameOf(id)} failed: ${err}`);
    return err;
  }
  advance(ms) { this.clock += ms; const e = this.eng(); e.tick(); }
  nameOf(id) { return this.room.players.find(p => p.id === id)?.name || id.slice(0, 6); }
  setup(n, mode = "auto") {
    const host = "host-" + "x".repeat(20); this.ids.push(host); this.host = host;
    this.act(host, { type: "create", name: "Host" });
    if (mode === "storyteller") this.act(host, { type: "setMode", mode });
    const need = mode === "auto" ? n - 1 : n;
    for (let i = 0; i < need; i++) { const id = `player-${i}-` + "y".repeat(16); this.ids.push(id); this.act(id, { type: "join", name: "P" + i }); }
    return this;
  }
  get players() { return this.room.players; }
  p(name) { return this.room.players.find(p => p.name === name); }
  byRole(role) { return this.room.players.find(p => p.role === role); }
  /** Force a specific set of roles (in seat order) after dealing. */
  force(roles) {
    const e = this.eng();
    this.room.players.forEach((p, i) => { p.role = roles[i]; p.believed = undefined; p.evil = ["minion", "demon"].includes(ROLES[roles[i]].team); p.info = []; });
    const drunk = this.room.players.find(p => p.role === "Drunk"); if (drunk) drunk.believed = "Chef";
    this.room.game.redHerring = this.room.players.find(p => !p.evil).pid;
    this.room.game.poison = null;
    e.assignPrompts();
  }
  choose(p, targets, extra = {}) { return this.act(p.id, { type: "choose", targets: targets.map(t => t.pid ?? t), ...extra }); }
  /** Everyone who hasn't chosen picks something harmless (decoys skip). */
  chooseRest(pickFn) {
    for (const p of this.room.players) {
      if (!p.alive || !p.prompt || p.choice) continue;
      if (p.prompt.kind === "decoy") { this.act(p.id, { type: "choose", skip: true }); continue; }
      const s = p.prompt.spec;
      const t = pickFn ? pickFn(p) : this.room.players.filter(x => x !== p && x.alive).slice(0, Math.max(1, s.min));
      if (t) this.choose(p, t.slice(0, Math.max(s.min, 1)));
    }
  }
  dawn() { this.advance(3000); }
  vote(nominator, nominee, yesVoters) {
    this.act(nominator.id, { type: "nominate", pid: nominee.pid });
    if (this.room.phase !== "day") return null;
    const nom = this.room.game.nominations.find(n => n.state === "pending"); if (!nom) return null;
    this.act(this.host, { type: "startVote" });
    for (const v of yesVoters) this.act(v.id, { type: "hand", up: true });
    const vote = this.room.game.nominations.find(n => n.id === nom.id).vote;
    this.clock = vote.endAt + 10; this.eng().tick();
    return this.room.game.nominations.find(n => n.id === nom.id).result;
  }
  endDay() { this.act(this.host, { type: "endDay" }); }
  infoText(p) { return p.info.map(i => i.text).join("\n"); }
}
