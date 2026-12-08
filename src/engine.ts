// Blood on the Clocktower — rules engine.
// Pure game logic: no Cloudflare APIs, so it can be tested in Node.
// Text sent to players may contain {p:<pid>} player chips, {r:<Role>} character chips and **bold**.

import { ROLES, SCRIPTS, COUNTS, isEvilTeam, type ActSpec, type ScriptId, type Team } from "./roles";

export type Phase = "lobby" | "night" | "day" | "over";
export type Mode = "auto" | "storyteller";

export interface Info { id: string; when: string; text: string; kind: "info" | "setup" | "action" | "grim" | "st"; ts: number }
export interface Prompt { id: string; kind: "ability" | "decoy" | "raven" | "request"; role?: string; spec: ActSpec }
export interface Choice { targets: string[]; role?: string; skipped?: boolean; ts: number }

export interface Player {
  id: string; pid: string; name: string;
  alive: boolean; ghost: boolean;
  role?: string; believed?: string; evil: boolean;
  info: Info[];
  poisonedMark?: boolean; drunkMark?: boolean;
  tokens: string[];
  used: string[];
  prompt?: Prompt | null; choice?: Choice | null;
  lastTargets?: string[];
  slayerShot?: boolean;
  deathCause?: string; deathDay?: number;
  joinedAt: number;
}

export interface Settings {
  script: ScriptId;
  dayTimer: number;          // minutes, 0 = off
  nightTimer: number;        // seconds, 0 = off (app Storyteller only)
  voteSpeed: "fast" | "normal" | "slow";
  revealOnDeath: boolean;
  bag: string[];             // Storyteller's chosen characters, empty = random
}

export interface Vote { order: string[]; startAt: number; stepMs: number; endAt: number; hands: Record<string, boolean>; eligible: string[] }
export interface Nomination {
  id: string; by: string; to: string; state: "pending" | "voting" | "done";
  vote?: Vote;
  result?: { yes: string[]; count: number; needed: number; outcome: "block" | "tie" | "short" | "beaten"; void?: string[] };
}
export interface Decision { id: string; kind: string; title: string; text: string; options: { id: string; label: string; tone?: string }[]; def: string; ctx: any }
export interface GameEvent { id: string; ts: number; type: string; title: string; text?: string; pids?: string[]; tone?: string }
export interface Story { n: number; phase: string; text: string; pid?: string }

export interface Step {
  key: string; role: string; pid?: string; title: string; text: string;
  deliver: boolean; kind: "info" | "action" | "grim" | "note" | "wait"; editable?: boolean; remind?: string;
}
export interface Plan {
  night: number; steps: Step[]; deaths: string[]; noTransfer: string[];
  becomes: { pid: string; role: string; text: string }[];
  poison: { pid: string; by: string } | null; masters: Record<string, string>;
  cursed: string | null; notes: string[]; story: string[];
}

export interface Game {
  id: string; script: ScriptId; seed: number;
  bluffs: string[]; redHerring?: string; grandchild?: string; twin?: [string, string];
  poison: { pid: string; by: string } | null;
  masters: Record<string, string>;
  cursed: string | null;
  nominations: Nomination[];
  block: string | null; highVotes: number;
  executedToday: string | null;
  dayRecord: { by: string; to: string; yes: string[] }[];
  lastNightDeaths: string[];
  rk: { pid: string; state: "pending" | "done" } | null;
  overrides: Record<string, { text?: string; skip?: boolean }>;
  deathPicks: string[] | null;
  decisions: Decision[];
  winner: "good" | "evil" | null; winReason: string;
  timerEnd: number | null; timerLeft: number | null;
  resolveAt: number | null;
  story: Story[];
  suspicions: Record<string, number>;
  inbox: { id: string; pid: string; text: string; ts: number }[];
  juggle?: { pid: string; guesses: { pid: string; role: string }[]; day: number } | null;
  pukka?: string | null;
}

export interface LogLine { ts: number; n: number; phase: string; text: string; tone?: string }

export interface Room {
  v: number; code: string; created: number; touched: number;
  hostId: string | null; hostName: string; hostGoneAt: number | null;
  mode: Mode; settings: Settings;
  players: Player[]; spectators: { id: string; pid: string; name: string }[];
  phase: Phase; day: number;
  game: Game | null;
  log: LogLine[]; events: GameEvent[];
  kicked: Record<string, number>;
}

export const DEFAULT_SETTINGS: Settings = { script: "tb", dayTimer: 0, nightTimer: 0, voteSpeed: "normal", revealOnDeath: false, bag: [] };
const VOTE_STEP = { fast: 650, normal: 1000, slow: 1600 };
const VOTE_COUNTDOWN = 3500;

/* ───────── small utilities ───────── */
const uid = (n = 8) => {
  const a = "abcdefghijkmnpqrstuvwxyz23456789"; let s = "";
  for (let i = 0; i < n; i++) s += a[Math.floor(Math.random() * a.length)];
  return s;
};
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash(s: string) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
type Rng = () => number;
const pick = <T,>(rng: Rng, a: T[]): T | undefined => a.length ? a[Math.floor(rng() * a.length)] : undefined;
const shuffle = <T,>(rng: Rng, a: T[]): T[] => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
export const cleanName = (x: unknown) => String(x ?? "").replace(/[<>{}\[\]*]/g, "").replace(/\s+/g, " ").trim().slice(0, 20);
const P = (pid: string) => `{p:${pid}}`;
const Rr = (role: string) => `{r:${role}}`;
const team = (role?: string): Team | undefined => role ? ROLES[role]?.team : undefined;
const isGoodRole = (role: string) => !isEvilTeam(ROLES[role].team);

export function blankRoom(code: string, now: number): Room {
  return {
    v: 2, code, created: now, touched: now, hostId: null, hostName: "", hostGoneAt: null,
    mode: "auto", settings: { ...DEFAULT_SETTINGS }, players: [], spectators: [],
    phase: "lobby", day: 0, game: null, log: [], events: [], kicked: {},
  };
}

/* ───────── simulation context used to plan a night ───────── */
interface Sim {
  alive: Record<string, boolean>; role: Record<string, string>;
  poison: { pid: string; by: string } | null; protect: string | null;
  masters: Record<string, string>; cursed: string | null;
  plan: Plan; rk: string | null;
}

export class Engine {
  r: Room; now: number;
  online: Set<string> = new Set();
  dirty = false;
  direct: { id: string; msg: any }[] = [];

  constructor(room: Room, now: number) { this.r = room; this.now = now; }

  /* ───────── lookups ───────── */
  get g(): Game { return this.r.game as Game; }
  byId(id: string) { return this.r.players.find(p => p.id === id); }
  byPid(pid: string) { return this.r.players.find(p => p.pid === pid); }
  name(pid: string) { return this.byPid(pid)?.name ?? "someone"; }
  alive() { return this.r.players.filter(p => p.alive); }
  isHost(id: string) { return !!id && id === this.r.hostId; }
  isST(id: string) { return this.r.mode === "storyteller" && this.isHost(id); }
  believed(p: Player) { return p.believed || p.role || ""; }
  script() { return SCRIPTS[this.r.game?.script ?? this.r.settings.script]; }
  inPlay(role: string) { return this.r.players.some(p => p.role === role); }
  seatIndex(pid: string) { return this.r.players.findIndex(p => p.pid === pid); }

  /** Is this player's ability malfunctioning right now (drunk or poisoned)? */
  broken(p: Player, sim?: Sim): boolean {
    if (p.role === "Drunk" || p.role === "Lunatic") return true;
    if (p.drunkMark || p.poisonedMark) return true;
    const poison = sim ? sim.poison : this.r.game?.poison;
    if (poison && poison.pid === p.pid) {
      const by = this.byPid(poison.by);
      const byAlive = sim ? sim.alive[poison.by] : by?.alive;
      if (by && byAlive) return true;
    }
    return false;
  }

  /* ───────── log, events, info ───────── */
  touch() { this.dirty = true; this.r.touched = this.now; }
  log(text: string, tone?: string) {
    this.r.log.push({ ts: this.now, n: this.r.day, phase: this.r.phase, text, tone });
    if (this.r.log.length > 250) this.r.log = this.r.log.slice(-250);
  }
  event(type: string, title: string, text = "", pids: string[] = [], tone = "") {
    this.r.events.push({ id: uid(10), ts: this.now, type, title, text, pids, tone });
    if (this.r.events.length > 24) this.r.events = this.r.events.slice(-24);
  }
  story(text: string, pid?: string) {
    if (!this.r.game) return;
    this.g.story.push({ n: this.r.day, phase: this.r.phase, text, pid });
  }
  when() { return this.r.phase === "night" ? `Night ${this.r.day}` : this.r.phase === "day" ? `Day ${this.r.day}` : "Setup"; }
  tell(p: Player, text: string, kind: Info["kind"] = "info", when = this.when()) {
    p.info.push({ id: uid(), when, text, kind, ts: this.now });
    if (kind !== "action") this.story(`${P(p.pid)} learned: ${text}`, p.pid);
  }

  /* ───────── entry point ───────── */
  /** Apply one player intent. Returns an error message, or nothing on success (state is then saved and broadcast). */
  act(id: string, m: any): string | void {
    const err = this.handle(id, m);
    if (!err) this.touch();
    return err;
  }

  private handle(id: string, m: any): string | void {
    const type = String(m?.type || "");
    const r = this.r;
    const me = this.byId(id);
    const host = this.isHost(id);
    const st = this.isST(id);
    const g = r.game;
    const needHost = () => host ? null : "Only the host can do that.";
    const needST = () => st ? null : "Only the Storyteller can do that.";
    const inLobby = () => r.phase === "lobby" ? null : "That can only be changed in the lobby.";

    switch (type) {
      /* ── room & lobby ── */
      case "create": {
        const name = cleanName(m.name);
        if (!name) return "Enter your name first.";
        if (r.hostId && r.hostId !== id && (r.players.length || r.touched > this.now - 6 * 3600e3)) return "That room code is already in use.";
        const fresh = blankRoom(r.code, this.now);
        Object.assign(r, fresh);
        r.hostId = id; r.hostName = name;
        r.players.push(this.newPlayer(id, name));
        this.log(`${name} opened the room.`);
        this.touch(); return;
      }
      case "join": {
        const name = cleanName(m.name);
        if (!name) return "Enter your name first.";
        if (!r.hostId) return "This room hasn't been opened yet. Check the code.";
        if ((r.kicked[id] || 0) > this.now) return "The host removed you from this room.";
        if (me) { me.name = name; this.touch(); return; }
        if (host && r.mode === "storyteller") { r.hostName = name; this.touch(); return; }
        const taken = r.players.some(p => p.name.toLowerCase() === name.toLowerCase());
        if (r.phase !== "lobby" || m.spectate) {
          const s = r.spectators.find(x => x.id === id);
          if (s) s.name = name; else r.spectators.push({ id, pid: "s" + uid(6), name });
          this.touch(); return;
        }
        if (taken) return `Someone here is already called ${name}. Add an initial.`;
        if (r.players.length >= 15) return "The town is full (15 players).";
        r.players.push(this.newPlayer(id, name));
        r.spectators = r.spectators.filter(x => x.id !== id);
        this.log(`${name} joined.`);
        this.touch(); return;
      }
      case "leave": {
        if (host) return "Hand the host role to someone before leaving.";
        if (r.phase !== "lobby" && me) return "You can't leave a game in progress. Ask the host to end it.";
        r.players = r.players.filter(p => p.id !== id);
        r.spectators = r.spectators.filter(x => x.id !== id);
        if (me) this.log(`${me.name} left.`);
        this.touch(); return;
      }
      case "setMode": {
        const e = needHost() || inLobby(); if (e) return e;
        const mode: Mode = m.mode === "storyteller" ? "storyteller" : "auto";
        r.mode = mode;
        if (mode === "storyteller") {
          const hp = this.byId(id); if (hp) { r.hostName = hp.name; r.players = r.players.filter(p => p.id !== id); }
        } else {
          if (!this.byId(id)) {
            if (r.players.length >= 15) return "The town is full, so the host can't join as a player.";
            r.players.unshift(this.newPlayer(id, r.hostName || "Host"));
          }
          if (r.settings.script !== "tb") r.settings.script = "tb";
          r.settings.bag = [];
        }
        this.touch(); return;
      }
      case "settings": {
        const e = needHost() || inLobby(); if (e) return e;
        const s = m.settings || {};
        const next: Settings = { ...r.settings };
        if (s.script in SCRIPTS) { if (s.script !== next.script) next.bag = []; next.script = s.script; }
        if (r.mode === "auto") next.script = "tb";
        if (s.dayTimer !== undefined) next.dayTimer = Math.max(0, Math.min(30, Math.round(Number(s.dayTimer) || 0)));
        if (s.nightTimer !== undefined) next.nightTimer = Math.max(0, Math.min(600, Math.round(Number(s.nightTimer) || 0)));
        if (s.voteSpeed in VOTE_STEP) next.voteSpeed = s.voteSpeed;
        if (s.revealOnDeath !== undefined) next.revealOnDeath = !!s.revealOnDeath;
        if (Array.isArray(s.bag)) next.bag = [...new Set<string>(s.bag.map(String))].filter((x: string) => SCRIPTS[next.script].roles.includes(x)).slice(0, 15);
        r.settings = next;
        this.touch(); return;
      }
      case "swap": {
        const e = needHost() || inLobby(); if (e) return e;
        const a = this.seatIndex(String(m.a)), b = this.seatIndex(String(m.b));
        if (a < 0 || b < 0) return "Pick two players to swap.";
        [r.players[a], r.players[b]] = [r.players[b], r.players[a]];
        this.touch(); return;
      }
      case "shuffleSeats": {
        const e = needHost() || inLobby(); if (e) return e;
        r.players = shuffle(Math.random, r.players);
        this.touch(); return;
      }
      case "kick": {
        const e = needHost(); if (e) return e;
        const pid = String(m.pid);
        const sp = r.spectators.find(x => x.pid === pid);
        if (sp) { r.spectators = r.spectators.filter(x => x !== sp); this.direct.push({ id: sp.id, msg: { t: "kicked" } }); this.touch(); return; }
        if (r.phase !== "lobby") return "Players can only be removed in the lobby.";
        const p = this.byPid(pid); if (!p) return "Player not found.";
        if (p.id === id) return "You can't remove yourself.";
        r.players = r.players.filter(x => x !== p);
        r.kicked[p.id] = this.now + 60_000;
        this.direct.push({ id: p.id, msg: { t: "kicked" } });
        this.log(`${p.name} was removed by the host.`);
        this.touch(); return;
      }
      case "makeHost": {
        const e = needHost() || inLobby(); if (e) return e;
        const p = this.byPid(String(m.pid)); if (!p) return "Player not found.";
        if (r.mode === "storyteller") {
          // The old Storyteller joins the town; the new host becomes Storyteller.
          r.players = r.players.filter(x => x !== p);
          if (r.players.length < 15) r.players.push(this.newPlayer(id, r.hostName || "Player"));
          r.hostId = p.id; r.hostName = p.name;
        } else { r.hostId = p.id; r.hostName = p.name; }
        this.log(`${p.name} is now the host.`);
        this.touch(); return;
      }
      case "claimHost": {
        if (!me && !r.spectators.some(s => s.id === id)) return "Join the room first.";
        if (r.hostId && this.online.has(r.hostId)) return "The host is still connected.";
        if (r.hostGoneAt && this.now - r.hostGoneAt < 45_000) return "The host only just dropped out. Give them a moment to reconnect.";
        if (r.mode === "storyteller" && r.phase !== "lobby") return "Only the Storyteller can run this game. Ask them to reconnect.";
        r.hostId = id; r.hostName = me?.name || "Host"; r.hostGoneAt = null;
        this.log(`${r.hostName} took over as host.`);
        this.touch(); return;
      }
      case "start": {
        const e = needHost(); if (e) return e;
        if (r.phase !== "lobby") return "A game is already running.";
        const err = this.startGame(); if (err) return err;
        this.touch(); return;
      }
      case "lobby": case "abort": {
        const e = needHost(); if (e) return e;
        if (type === "abort" && !g) return;
        this.toLobby(type === "abort" ? "The host ended the game." : "Back to the lobby.");
        this.touch(); return;
      }

      /* ── night ── */
      case "choose": return this.choose(me, m);

      /* ── day ── */
      case "nominate": return this.nominate(me, String(m.pid));
      case "startVote": {
        if (!g || r.phase !== "day") return "There's no nomination to vote on.";
        const nom = g.nominations.find(n => n.state === "pending");
        if (!nom) return "There's no nomination waiting for a vote.";
        if (!host && me?.pid !== nom.by) return "The nominator or the host starts the vote.";
        if (g.decisions.some(d => d.kind === "virgin")) return "The Storyteller is still resolving this nomination.";
        this.openVote(nom); this.touch(); return;
      }
      case "cancelNom": {
        if (!host) return "Only the host can cancel a nomination.";
        if (!g) return;
        const nom = g.nominations.find(n => n.state !== "done"); if (!nom) return "No nomination to cancel.";
        g.nominations = g.nominations.filter(n => n !== nom);
        this.log(`The nomination of ${this.name(nom.to)} was withdrawn.`);
        this.touch(); return;
      }
      case "hand": return this.hand(me, !!m.up);
      case "slayer": return this.slayer(me, String(m.pid));
      case "juggle": return this.juggle(me, m.guesses);
      case "askST": {
        if (!g || r.mode !== "storyteller") return "There's no Storyteller to message in this game.";
        if (!me) return "Only players can message the Storyteller.";
        const text = String(m.text || "").trim().slice(0, 400); if (!text) return "Write a message first.";
        g.inbox.push({ id: uid(), pid: me.pid, text, ts: this.now });
        me.info.push({ id: uid(), when: this.when(), text: `You asked the Storyteller: “${text}”`, kind: "action", ts: this.now });
        this.touch(); return;
      }
      case "endDay": {
        if (!host) return "Only the host can end the day.";
        if (!g || r.phase !== "day") return "It isn't day.";
        if (g.nominations.some(n => n.state === "voting")) return "Wait for the vote to finish.";
        if (g.decisions.some(d => d.kind !== "note")) return "Resolve the Storyteller decisions first.";
        this.endDay(); this.touch(); return;
      }
      case "forceDawn": {
        if (!host) return "Only the host can do that.";
        if (!g || r.phase !== "night") return "It isn't night.";
        if (r.mode === "storyteller") return this.stDawn();
        this.fillMissing(); this.finalizeNight(); this.touch(); return;
      }
      case "timer": {
        if (!host || !g) return "Only the host controls the timer.";
        const op = String(m.op);
        if (op === "pause" && g.timerEnd) { g.timerLeft = Math.max(0, g.timerEnd - this.now); g.timerEnd = null; }
        else if (op === "resume" && g.timerLeft != null) { g.timerEnd = this.now + g.timerLeft; g.timerLeft = null; }
        else if (op === "add") { if (g.timerEnd) g.timerEnd = Math.max(g.timerEnd, this.now) + 60_000; else if (g.timerLeft != null) g.timerLeft += 60_000; else g.timerEnd = this.now + 60_000; }
        else if (op === "clear") { g.timerEnd = null; g.timerLeft = null; }
        this.touch(); return;
      }

      /* ── Storyteller ── */
      default: {
        if (!type.startsWith("st")) return "Unknown action.";
        const e = needST(); if (e) return e;
        if (!g) return "Start a game first.";
        const out = this.stAct(type, m);
        if (typeof out === "string") return out;
        this.touch(); return;
      }
    }
  }

  newPlayer(id: string, name: string): Player {
    return { id, pid: uid(6), name, alive: true, ghost: true, evil: false, info: [], tokens: [], used: [], joinedAt: this.now };
  }

  /* ───────── setup ───────── */
  startGame(): string | void {
    const r = this.r, n = r.players.length, s = r.settings;
    if (n < 5) return `You need at least 5 players to start. ${n} ${n === 1 ? "has" : "have"} joined.`;
    if (n > 15) return "The town holds at most 15 players.";
    if (r.mode === "auto" && s.script !== "tb") return "The app can only run Trouble Brewing on its own. Switch to a human Storyteller for other scripts.";
    const script = SCRIPTS[s.script];
    const rng = Math.random;
    let bag: string[];
    if (s.bag.length) {
      if (s.bag.length !== n) return `Choose exactly ${n} characters for ${n} players. ${s.bag.length} selected.`;
      if (!s.bag.some(x => ROLES[x].team === "demon")) return "Your character selection needs a Demon.";
      bag = s.bag.slice();
    } else {
      bag = this.randomBag(s.script, n, rng);
    }
    const seed = Math.floor(Math.random() * 2 ** 31);
    r.game = {
      id: uid(10), script: s.script, seed, bluffs: [], poison: null, masters: {}, cursed: null,
      nominations: [], block: null, highVotes: 0, executedToday: null, dayRecord: [], lastNightDeaths: [],
      rk: null, overrides: {}, deathPicks: null, decisions: [], winner: null, winReason: "",
      timerEnd: null, timerLeft: null, resolveAt: null, story: [], suspicions: {}, inbox: [], juggle: null, pukka: null,
    };
    const g = r.game;
    const dealt = shuffle(rng, bag);
    r.players.forEach((p, i) => {
      p.role = dealt[i]; p.believed = undefined; p.evil = isEvilTeam(ROLES[p.role].team);
      p.alive = true; p.ghost = true; p.info = []; p.tokens = []; p.used = []; p.prompt = null; p.choice = null;
      p.lastTargets = undefined; p.slayerShot = false; p.deathCause = undefined; p.deathDay = undefined;
      p.poisonedMark = false; p.drunkMark = false;
    });
    const notIn = (t: Team[]) => script.roles.filter(x => t.includes(ROLES[x].team) && !bag.includes(x));
    for (const p of r.players) {
      if (p.role === "Drunk") p.believed = pick(rng, notIn(["townsfolk"])) || "Chef";
      if (p.role === "Lunatic") p.believed = pick(rng, script.roles.filter(x => ROLES[x].team === "demon" && !bag.includes(x))) || pick(rng, script.roles.filter(x => ROLES[x].team === "demon"));
    }
    const fake = new Set(r.players.map(p => p.believed).filter(Boolean));
    g.bluffs = shuffle(rng, notIn(["townsfolk"]).filter(x => !fake.has(x))).slice(0, 2)
      .concat(shuffle(rng, notIn(["townsfolk", "outsider"]).filter(x => !fake.has(x)))).filter((x, i, a) => a.indexOf(x) === i).slice(0, 3);
    const good = r.players.filter(p => !p.evil);
    if (r.players.some(p => this.believed(p) === "Fortune Teller")) g.redHerring = pick(rng, good)?.pid;
    const gm = r.players.find(p => p.role === "Grandmother");
    if (gm) g.grandchild = pick(rng, good.filter(p => p !== gm))?.pid;
    const twin = r.players.find(p => p.role === "Evil Twin");
    if (twin) { const t2 = pick(rng, good); if (t2) g.twin = [twin.pid, t2.pid]; }

    r.phase = "night"; r.day = 1;
    this.log(`A game of ${script.name} begins with ${n} players.`, "night");
    this.story(`The town gathered: ${r.players.map(p => `${P(p.pid)} as ${Rr(p.role!)}${p.believed ? ` (believes ${Rr(p.believed)})` : ""}`).join(", ")}.`);
    if (g.bluffs.length) this.story(`Demon bluffs: ${g.bluffs.map(Rr).join(", ")}.`);
    if (g.redHerring) this.story(`The Fortune Teller's red herring is ${P(g.redHerring)}.`);
    this.deliverEvilInfo();
    this.beginNight(true);
  }

  randomBag(sid: ScriptId, n: number, rng: Rng): string[] {
    const sc = SCRIPTS[sid];
    const of = (t: Team) => sc.roles.filter(x => ROLES[x].team === t);
    let [tf, os, mn, dm] = COUNTS[n];
    const demon = pick(rng, of("demon"))!;
    const minions = shuffle(rng, of("minion")).slice(0, mn);
    if (minions.includes("Baron")) os += 2;
    if (minions.includes("Godfather")) os += rng() < 0.5 ? 1 : -1;
    if (demon === "Fang Gu") os += 1;
    if (demon === "Vigormortis") os -= 1;
    os = Math.max(0, Math.min(of("outsider").length, os));
    tf = n - os - mn - dm;
    return [demon, ...minions, ...shuffle(rng, of("outsider")).slice(0, os), ...shuffle(rng, of("townsfolk")).slice(0, tf)];
  }

  deliverEvilInfo() {
    const r = this.r, g = this.g;
    if (r.players.length < 7) {
      for (const p of r.players.filter(p => p.evil)) this.tell(p, "With fewer than 7 players, the evil team does not learn each other.", "setup", "Setup");
      return;
    }
    const demons = r.players.filter(p => team(p.role) === "demon");
    const minions = r.players.filter(p => team(p.role) === "minion");
    for (const m of minions) {
      const others = minions.filter(x => x !== m);
      this.tell(m, `Your Demon is ${demons.map(d => P(d.pid)).join(" and ")}.` + (others.length ? ` Your fellow Minion${others.length > 1 ? "s are" : " is"} ${others.map(x => P(x.pid)).join(", ")}.` : ""), "setup", "Setup");
    }
    for (const d of demons) {
      this.tell(d, `Your Minion${minions.length > 1 ? "s are" : " is"} ${minions.map(x => P(x.pid)).join(", ")}.`, "setup", "Setup");
      if (g.bluffs.length) this.tell(d, `These characters are not in play. Bluff as ${g.bluffs.map(Rr).join(", ")}.`, "setup", "Setup");
    }
    const lun = r.players.find(p => p.role === "Lunatic");
    if (lun && r.mode === "storyteller") {
      g.decisions.push({ id: uid(), kind: "note", title: "Lunatic setup", text: `${lun.name} is the Lunatic and believes they are the ${lun.believed}. Send them fake Minions and bluffs, and tell the real Demon who the Lunatic is.`, options: [{ id: "ok", label: "Got it" }], def: "ok", ctx: {} });
    }
    if (g.twin) {
      const [e, gd] = g.twin.map(x => this.byPid(x)!);
      this.tell(e, `Your twin is ${P(gd.pid)}, the ${Rr(gd.role!)}.`, "setup", "Setup");
      this.tell(gd, `Your twin is ${P(e.pid)}, the ${Rr("Evil Twin")}.`, "setup", "Setup");
    }
  }

  toLobby(msg: string) {
    const r = this.r;
    for (const p of r.players) {
      p.role = undefined; p.believed = undefined; p.evil = false; p.alive = true; p.ghost = true;
      p.info = []; p.tokens = []; p.used = []; p.prompt = null; p.choice = null; p.slayerShot = false;
      p.deathCause = undefined; p.deathDay = undefined; p.poisonedMark = false; p.drunkMark = false;
    }
    // Spectators who joined mid-game take a seat for the next game.
    for (const s of r.spectators) if (r.players.length < 15 && !this.byId(s.id) && s.id !== r.hostId) r.players.push(this.newPlayer(s.id, s.name));
    r.spectators = r.spectators.filter(s => !this.byId(s.id) && s.id !== r.hostId);
    r.game = null; r.phase = "lobby"; r.day = 0; r.log = []; r.events = [];
    this.log(msg);
  }

  /* ───────── night ───────── */
  beginNight(first = false) {
    const r = this.r, g = this.g;
    if (!first) r.day += 1;
    r.phase = "night";
    g.nominations = []; g.block = null; g.highVotes = 0;
    g.poison = null; g.masters = {}; g.cursed = null;
    g.overrides = {}; g.deathPicks = null; g.rk = null; g.resolveAt = null;
    g.decisions = g.decisions.filter(d => d.kind === "note" || d.kind === "win");
    g.timerEnd = null; g.timerLeft = null;
    if (r.mode === "auto" && r.settings.nightTimer > 0) g.timerEnd = this.now + r.settings.nightTimer * 1000;
    for (const p of r.players) { p.choice = null; p.prompt = null; }
    this.assignPrompts();
    this.log(`Night ${r.day} falls.`, "night");
    this.event("dusk", `Night ${r.day}`, first ? "Everyone close your eyes. Check your phone privately." : "The town sleeps.", [], "night");
  }

  assignPrompts() {
    const night = this.r.day;
    for (const p of this.r.players) {
      p.choice = null; p.prompt = null;
      if (!p.alive) continue;
      const b = this.believed(p), spec = ROLES[b]?.act;
      const fits = spec && b !== "Ravenkeeper" && (spec.when === "both" || (spec.when === "first") === (night === 1)) && !(spec.once && p.used.includes(b));
      p.prompt = fits
        ? { id: uid(), kind: "ability", role: b, spec: spec! }
        : { id: uid(), kind: "decoy", spec: { min: 1, max: 1, when: "both", self: false, target: "alive", optional: true, prompt: "Who do you suspect most right now?" } };
    }
  }

  choose(me: Player | undefined, m: any): string | void {
    const r = this.r, g = r.game;
    if (!me || !g) return "You're not playing in this game.";
    const pr = me.prompt;
    if (!pr) return "There's nothing to choose right now.";
    if (pr.kind !== "request" && r.phase !== "night") return "Night choices are closed.";
    if (r.phase === "night" && g.resolveAt && this.now >= g.resolveAt - 300) return "Dawn is breaking. Your choice is locked in.";
    const spec = pr.spec;
    if (m.skip) {
      if (!spec.optional) return "You must make a choice tonight.";
      me.choice = { targets: [], skipped: true, ts: this.now };
    } else {
      const targets: string[] = Array.isArray(m.targets) ? [...new Set<string>(m.targets.map(String))] : [];
      if (targets.length < spec.min || targets.length > spec.max) return spec.min === spec.max ? `Choose ${spec.min} player${spec.min === 1 ? "" : "s"}.` : `Choose between ${spec.min} and ${spec.max} players.`;
      for (const t of targets) {
        const tp = this.byPid(t);
        if (!tp) return "That player isn't in the game.";
        if (t === me.pid && !spec.self) return "You can't choose yourself.";
        if (spec.target === "alive" && !tp.alive) return `${tp.name} is dead. Choose a living player.`;
        if (spec.target === "dead" && tp.alive) return `${tp.name} is alive. Choose a dead player.`;
      }
      let role: string | undefined;
      if (spec.char) {
        role = String(m.role || "");
        const sc = this.script().roles;
        if (!sc.includes(role)) return "Choose a character from this script.";
        if (spec.char === "good" && !isGoodRole(role)) return "Choose a good character.";
      }
      me.choice = { targets, role, ts: this.now };
    }
    if (pr.kind === "raven" && g.rk) g.rk.state = "done";
    if (pr.kind === "request") {
      this.story(`${P(me.pid)} answered the Storyteller: ${me.choice.skipped ? "no choice" : [...me.choice.targets.map(P), me.choice.role ? Rr(me.choice.role) : ""].filter(Boolean).join(" ")}.`);
    }
    if (r.mode === "auto" && r.phase === "night" && this.allReady()) g.resolveAt = this.now + (pr.kind === "raven" ? 1200 : 2600);
    this.touch();
  }

  allReady() {
    return this.r.players.every(p => !p.alive || !p.prompt || p.prompt.kind === "request" || !!p.choice) && (!this.g.rk || this.g.rk.state === "done");
  }

  fillMissing() {
    const rng = Math.random;
    for (const p of this.r.players) {
      if (!p.prompt || p.choice) continue;
      const s = p.prompt.spec;
      if (p.prompt.kind === "decoy" || s.optional) { p.choice = { targets: [], skipped: true, ts: this.now }; continue; }
      const pool = this.r.players.filter(x => (s.self || x !== p) && (s.target === "alive" ? x.alive : s.target === "dead" ? !x.alive : true) && (p.prompt!.kind !== "ability" || this.believed(p) !== "Imp" || x !== p));
      p.choice = { targets: shuffle(rng, pool).slice(0, s.min).map(x => x.pid), role: s.char ? pick(rng, this.script().roles) : undefined, ts: this.now };
      this.story(`${P(p.pid)} didn't choose in time, so a random choice was made.`);
    }
    if (this.g.rk && this.g.rk.state === "pending") this.g.rk.state = "done";
  }

  /** Resolve the night. Returns false if we are waiting on the Ravenkeeper. */
  finalizeNight(): boolean {
    const r = this.r, g = this.g;
    const plan = this.computePlan();
    const deaths = (r.mode === "storyteller" && g.deathPicks) ? g.deathPicks.slice() : plan.deaths.slice();
    // Ravenkeeper wakes when killed at night.
    const rkp = deaths.map(d => this.byPid(d)).find(p => p && p.alive && this.believed(p) === "Ravenkeeper");
    if (rkp && (!g.rk || g.rk.pid !== rkp.pid)) {
      g.rk = { pid: rkp.pid, state: "pending" };
      rkp.prompt = { id: uid(), kind: "raven", role: "Ravenkeeper", spec: ROLES.Ravenkeeper.act! };
      rkp.choice = null;
      g.resolveAt = null;
      if (r.mode === "auto" && r.settings.nightTimer > 0) g.timerEnd = this.now + 45_000;
      return false;
    }
    if (g.rk && g.rk.state === "pending") return false;
    // Apply everything.
    const final = this.computePlan();
    for (const s of final.steps) {
      const o = g.overrides[s.key];
      const p = s.pid ? this.byPid(s.pid) : undefined;
      if (!p || o?.skip) continue;
      const text = (o?.text ?? s.text).trim();
      if (!text) continue;
      if (s.deliver || o?.text) this.tell(p, text, s.kind === "grim" ? "grim" : s.kind === "action" ? "action" : "info");
    }
    for (const line of final.story) this.story(line);
    for (const b of final.becomes) {
      const p = this.byPid(b.pid); if (!p) continue;
      p.role = b.role; p.believed = undefined; p.evil = true;
    }
    for (const p of r.players) {
      const c = p.choice, pr = p.prompt;
      if (pr?.kind === "ability" && c && !c.skipped && pr.spec.once) p.used.push(pr.role!);
      if (pr?.kind === "ability" && c) p.lastTargets = c.targets;
    }
    g.poison = final.poison; g.masters = final.masters; g.cursed = final.cursed;
    const pk = r.players.find(p => p.role === "Pukka" && p.choice && !p.choice.skipped && p.prompt?.kind === "ability");
    if (pk) g.pukka = pk.choice!.targets[0] || null;
    for (const p of r.players) if (p.prompt?.kind === "decoy" && p.choice && !p.choice.skipped) { const t = p.choice.targets[0]; if (t) g.suspicions[t] = (g.suspicions[t] || 0) + 1; }
    const died: string[] = [];
    for (const pid of deaths) {
      const p = this.byPid(pid);
      if (p && p.alive) { this.die(p, "night", !final.noTransfer.includes(pid)); died.push(pid); }
    }
    g.lastNightDeaths = died;
    g.executedToday = null; g.dayRecord = []; g.rk = null; g.resolveAt = null;
    g.overrides = {}; g.deathPicks = null;
    g.decisions = g.decisions.filter(d => d.kind === "note" || d.kind === "win");
    for (const p of r.players) { p.prompt = null; p.choice = null; }
    if (r.phase === "over") return true;
    r.phase = "day";
    g.timerEnd = r.settings.dayTimer > 0 ? this.now + r.settings.dayTimer * 60_000 : null; g.timerLeft = null;
    const names = died.map(d => this.name(d));
    const text = died.length === 0 ? "Nobody died in the night." : died.length === 1 ? `${names[0]} was found dead.` : `${names.slice(0, -1).join(", ")} and ${names.at(-1)} were found dead.`;
    this.log(`Day ${r.day} dawns. ${text}`, "day");
    this.event("dawn", `Day ${r.day}`, text, died, died.length ? "death" : "day");
    return true;
  }

  /* ───────── planning (what happens tonight) ───────── */
  computePlan(): Plan {
    const r = this.r, g = this.g, night = r.day;
    const sim: Sim = {
      alive: Object.fromEntries(r.players.map(p => [p.pid, p.alive])),
      role: Object.fromEntries(r.players.map(p => [p.pid, p.role || ""])),
      poison: null, protect: null, masters: {}, cursed: null, rk: null,
      plan: { night, steps: [], deaths: [], noTransfer: [], becomes: [], poison: null, masters: {}, cursed: null, notes: [], story: [] },
    };
    const order = night === 1 ? this.script().first : this.script().other;
    if (g.script === "tb") this.planTB(sim, order);
    else this.planGeneric(sim, order);
    sim.plan.poison = sim.poison && sim.alive[sim.poison.by] ? sim.poison : null;
    sim.plan.masters = sim.masters; sim.plan.cursed = sim.cursed;
    return sim.plan;
  }

  rngFor(key: string) { return mulberry32(hash(`${this.g.seed}:${this.r.day}:${key}`)); }

  /** How a player registers to an ability (Spy & Recluse can misregister). */
  reg(sim: Sim, pid: string, key: string): { evil: boolean; team: Team; role: string } {
    const role = sim.role[pid]; const t = ROLES[role].team; const p = this.byPid(pid)!;
    const rng = this.rngFor(`reg:${key}:${pid}`);
    const sc = this.script();
    if (role === "Recluse" && !this.broken(p, sim) && rng() < 0.35) {
      if (rng() < 0.7) return { evil: true, team: "minion", role: pick(rng, sc.roles.filter(x => ROLES[x].team === "minion"))! };
      return { evil: true, team: "demon", role: sc.roles.find(x => ROLES[x].team === "demon")! };
    }
    if (role === "Spy" && !this.broken(p, sim) && rng() < 0.4) {
      const tt: Team = rng() < 0.75 ? "townsfolk" : "outsider";
      return { evil: false, team: tt, role: pick(rng, sc.roles.filter(x => ROLES[x].team === tt && !this.inPlay(x)))! };
    }
    return { evil: isEvilTeam(t) || p.evil, team: t, role };
  }

  holders(sim: Sim, role: string, opts: { aliveNow?: boolean } = {}) {
    return this.r.players.filter(p => this.believed(p) === role && (!opts.aliveNow || sim.alive[p.pid]));
  }
  choiceOf(p: Player) { return p.choice && !p.choice.skipped ? p.choice : null; }
  step(sim: Sim, s: Omit<Step, "key"> & { key?: string }) {
    const key = s.key || `${s.role}:${s.pid || ""}`;
    sim.plan.steps.push({ editable: true, ...s, key });
  }
  kill(sim: Sim, pid: string, why: string) {
    if (!sim.alive[pid]) return;
    sim.alive[pid] = false;
    if (!sim.plan.deaths.includes(pid)) sim.plan.deaths.push(pid);
    sim.plan.story.push(why);
  }
  livingNeighbours(sim: Sim, pid: string): Player[] {
    const ps = this.r.players, i = ps.findIndex(p => p.pid === pid), out: Player[] = [];
    for (const dir of [-1, 1]) for (let k = 1; k < ps.length; k++) {
      const q = ps[(i + dir * k + ps.length * 2) % ps.length];
      if (q.pid === pid) break;
      if (sim.alive[q.pid]) { if (!out.includes(q)) out.push(q); break; }
    }
    return out;
  }
  otherPlayers(p: Player) { return this.r.players.filter(x => x !== p); }

  planTB(sim: Sim, order: string[]) {
    const r = this.r, g = this.g, night = r.day, sc = this.script();
    const name = (pid: string) => this.name(pid);
    for (const role of order) {
      if (role === "_minion" || role === "_demon") continue;
      const holders = this.holders(sim, role);
      for (const p of holders) {
        const rng = this.rngFor(`${role}:${p.pid}`);
        const c = this.choiceOf(p);
        const live = sim.alive[p.pid];
        const real = p.role === role;
        const bad = !real || this.broken(p, sim);
        const base = { role, pid: p.pid };
        switch (role) {
          case "Poisoner": {
            if (!live || !c) break;
            const t = c.targets[0];
            if (!bad) sim.poison = { pid: t, by: p.pid };
            this.step(sim, { ...base, title: `Poisoner ${p.name} poisons ${name(t)}`, text: `You poisoned ${P(t)}.`, deliver: true, kind: "action", editable: false });
            sim.plan.story.push(`${P(p.pid)} poisoned ${P(t)}.`);
            break;
          }
          case "Monk": {
            if (!live || !c) break;
            const t = c.targets[0];
            if (!bad) sim.protect = t;
            this.step(sim, { ...base, title: `Monk ${p.name} protects ${name(t)}${bad ? " (no effect)" : ""}`, text: `You protected ${P(t)} tonight.`, deliver: true, kind: "action", editable: false });
            sim.plan.story.push(`${P(p.pid)} protected ${P(t)}${bad ? ", but their ability was not working" : ""}.`);
            break;
          }
          case "Imp": {
            if (!live || !c || !real) break;
            const t = c.targets[0], tp = this.byPid(t)!;
            this.step(sim, { ...base, title: `Imp ${p.name} attacks ${name(t)}`, text: `You attacked ${P(t)}.`, deliver: true, kind: "action", editable: false });
            if (this.broken(p, sim)) { sim.plan.story.push(`${P(p.pid)} attacked ${P(t)}, but was poisoned. Nobody died.`); break; }
            if (t === p.pid) {
              const before = Object.values(sim.alive).filter(Boolean).length;
              this.kill(sim, p.pid, `${P(p.pid)} killed themselves.`);
              sim.plan.noTransfer.push(p.pid);
              const minions = r.players.filter(x => sim.alive[x.pid] && ROLES[sim.role[x.pid]]?.team === "minion");
              const sw = minions.find(x => sim.role[x.pid] === "Scarlet Woman" && !this.broken(x, sim) && before >= 5);
              const heir = sw || pick(rng, minions);
              if (heir) {
                sim.role[heir.pid] = "Imp";
                sim.plan.becomes.push({ pid: heir.pid, role: "Imp", text: "" });
                this.step(sim, { key: `starpass:${heir.pid}`, role: "Imp", pid: heir.pid, title: `${heir.name} becomes the Imp`, text: `The Imp chose to die. **You are now the Imp.** Kill each night from now on.`, deliver: true, kind: "info" });
                sim.plan.story.push(`${P(heir.pid)} became the Imp.`);
              }
              break;
            }
            if (!sim.alive[t]) { sim.plan.story.push(`${P(p.pid)} attacked ${P(t)}, who was already dead.`); break; }
            if (sim.protect === t) { sim.plan.story.push(`${P(p.pid)} attacked ${P(t)}, but the Monk protected them.`); break; }
            if (sim.role[t] === "Soldier" && !this.broken(tp, sim)) { sim.plan.story.push(`${P(p.pid)} attacked ${P(t)}, but the Soldier can't be killed by the Demon.`); break; }
            if (sim.role[t] === "Mayor" && !this.broken(tp, sim) && rng() < 0.5) {
              const pool = r.players.filter(x => sim.alive[x.pid] && x.pid !== t && x.pid !== p.pid);
              const sub = pick(rng, pool);
              if (!sub || sim.protect === sub.pid || (sim.role[sub.pid] === "Soldier" && !this.broken(sub, sim))) { sim.plan.story.push(`${P(p.pid)} attacked the Mayor ${P(t)}. The death bounced, and nobody died.`); break; }
              this.kill(sim, sub.pid, `${P(p.pid)} attacked the Mayor ${P(t)}. The death bounced to ${P(sub.pid)}.`);
              break;
            }
            this.kill(sim, t, `${P(p.pid)} killed ${P(t)}.`);
            break;
          }
          case "Ravenkeeper": {
            const dying = this.r.mode === "storyteller" && g.deathPicks ? g.deathPicks.includes(p.pid) : sim.plan.deaths.includes(p.pid);
            if (!dying) break;
            const ch = p.prompt?.kind === "raven" ? this.choiceOf(p) : null;
            if (!ch) { sim.rk = p.pid; this.step(sim, { ...base, title: `Ravenkeeper ${p.name} dies and must choose`, text: "", deliver: false, kind: "wait", editable: false }); break; }
            const t = ch.targets[0];
            let shown = this.reg(sim, t, `rk`).role;
            if (bad) shown = pick(rng, sc.roles.filter(x => x !== shown && x !== sim.role[t]))!;
            this.step(sim, { ...base, title: `Ravenkeeper ${p.name} learns ${name(t)}${bad ? " (false info)" : ""}`, text: `${P(t)} is the ${Rr(shown)}.`, deliver: true, kind: "info" });
            break;
          }
          case "Washerwoman": case "Librarian": case "Investigator": {
            if (night !== 1) break;
            const want: Team = role === "Washerwoman" ? "townsfolk" : role === "Librarian" ? "outsider" : "minion";
            const others = this.otherPlayers(p);
            let text = "";
            if (!bad) {
              const cands = others.map(x => ({ x, reg: this.reg(sim, x.pid, role + p.pid) })).filter(o => o.reg.team === want);
              const hit = pick(rng, cands);
              if (!hit) text = want === "outsider" ? "There are **no Outsiders** in play." : `You learn nothing. (No ${want} could be shown.)`;
              else {
                const decoy = pick(rng, others.filter(x => x !== hit.x))!;
                const pair = shuffle(rng, [hit.x.pid, decoy.pid]);
                text = `One of ${P(pair[0])} or ${P(pair[1])} is the ${Rr(hit.reg.role)}.`;
              }
            } else {
              const roleOpts = sc.roles.filter(x => ROLES[x].team === want && x !== this.believed(p));
              if (want === "outsider" && rng() < 0.3 && r.players.some(x => team(x.role) === "outsider")) text = "There are **no Outsiders** in play.";
              else {
                const fr = pick(rng, roleOpts)!;
                const pool = shuffle(rng, others.filter(x => x.role !== fr));
                text = `One of ${P(pool[0].pid)} or ${P(pool[1].pid)} is the ${Rr(fr)}.`;
              }
            }
            this.step(sim, { ...base, title: `${role} ${p.name}${bad ? " (false info)" : ""}`, text, deliver: true, kind: "info" });
            break;
          }
          case "Chef": {
            if (night !== 1) break;
            const ps = r.players; let n = 0;
            const ev = ps.map(x => this.reg(sim, x.pid, "chef").evil);
            for (let i = 0; i < ps.length; i++) if (ev[i] && ev[(i + 1) % ps.length]) n++;
            if (bad) n = pick(rng, [0, 1, 2, 3].filter(x => x !== n))!;
            this.step(sim, { ...base, title: `Chef ${p.name}${bad ? " (false info)" : ""}`, text: `There ${n === 1 ? "is **1** pair" : `are **${n}** pairs`} of evil players sitting next to each other.`, deliver: true, kind: "info" });
            break;
          }
          case "Empath": {
            if (!sim.alive[p.pid]) break;
            const ns = this.livingNeighbours(sim, p.pid);
            let n = ns.filter(x => this.reg(sim, x.pid, "emp" + p.pid).evil).length;
            if (bad) n = pick(rng, [0, 1, 2].filter(x => x !== n))!;
            this.step(sim, { ...base, title: `Empath ${p.name}${bad ? " (false info)" : ""}`, text: `**${n}** of your living neighbours ${n === 1 ? "is" : "are"} evil.`, deliver: true, kind: "info" });
            break;
          }
          case "Fortune Teller": {
            if (!sim.alive[p.pid] || !c) break;
            const [a, b] = c.targets;
            let yes = [a, b].some(t => t === g.redHerring || this.reg(sim, t, "ft" + p.pid).team === "demon");
            if (bad) yes = rng() < 0.7 ? !yes : rng() < 0.5;
            this.step(sim, { ...base, title: `Fortune Teller ${p.name} reads ${name(a)} & ${name(b)}${bad ? " (false info)" : ""}`, text: yes ? `**Yes.** One of ${P(a)} or ${P(b)} is the Demon.` : `**No.** Neither ${P(a)} nor ${P(b)} is the Demon.`, deliver: true, kind: "info" });
            break;
          }
          case "Undertaker": {
            if (night === 1 || !sim.alive[p.pid] || !g.executedToday) break;
            const ex = g.executedToday;
            let shown = this.reg(sim, ex, "ut").role;
            if (bad) shown = pick(rng, sc.roles.filter(x => x !== shown && x !== sim.role[ex]))!;
            this.step(sim, { ...base, title: `Undertaker ${p.name}${bad ? " (false info)" : ""}`, text: `${P(ex)}, executed today, was the ${Rr(shown)}.`, deliver: true, kind: "info" });
            break;
          }
          case "Butler": {
            if (!sim.alive[p.pid] || !c) break;
            sim.masters[p.pid] = c.targets[0];
            this.step(sim, { ...base, title: `Butler ${p.name} serves ${name(c.targets[0])}`, text: `Your master is ${P(c.targets[0])}. Tomorrow you may only vote if they vote too.`, deliver: true, kind: "action", editable: false });
            break;
          }
          case "Spy": {
            if (!sim.alive[p.pid] || !real) break;
            const lines = r.players.map(x => {
              const flags: string[] = [];
              if (!sim.alive[x.pid]) flags.push("dead");
              if (sim.poison?.pid === x.pid) flags.push("poisoned");
              if (sim.protect === x.pid) flags.push("protected");
              if (x.role === "Drunk") flags.push(`believes ${Rr(x.believed!)}`);
              if (g.redHerring === x.pid) flags.push("red herring");
              return `${P(x.pid)} ${Rr(sim.role[x.pid])}${flags.length ? " (" + flags.join(", ") + ")" : ""}`;
            });
            this.step(sim, { ...base, title: `Spy ${p.name} sees the Grimoire`, text: "**The Grimoire:**\n" + lines.join("\n"), deliver: true, kind: "grim", editable: false });
            break;
          }
        }
      }
    }
  }

  /** Storyteller assistant for scripts the app can't fully automate. */
  planGeneric(sim: Sim, order: string[]) {
    const r = this.r, g = this.g, night = r.day, sc = this.script();
    const vortox = r.players.some(p => p.role === "Vortox" && p.alive);
    const protectedPids = new Set<string>();
    const chosen = (p: Player) => this.choiceOf(p);
    const fmt = (c: Choice | null) => !c ? "No choice yet" : [c.targets.map(t => this.name(t)).join(" & "), c.role].filter(Boolean).join(" as ") || "Chose no one";
    // Protections first, so kill suggestions can respect them.
    for (const p of r.players) {
      const b = this.believed(p), c = chosen(p);
      if (!p.alive || p.role !== b || this.broken(p, sim) || !c) continue;
      if (b === "Innkeeper") c.targets.forEach(t => protectedPids.add(t));
    }
    for (const p of r.players) if (p.role === "Sailor" && p.alive && !this.broken(p, sim)) protectedPids.add(p.pid);
    for (const p of r.players) if (p.role === "Fool" && !p.used.includes("Fool")) protectedPids.add(p.pid);
    const exorcised = r.players.some(p => this.believed(p) === "Exorcist" && p.role === "Exorcist" && !this.broken(p, sim) && chosen(p) && team(this.byPid(chosen(p)!.targets[0])?.role) === "demon");
    for (const role of order) {
      if (role === "_minion" || role === "_demon") continue;
      for (const p of this.holders(sim, role)) {
        const rng = this.rngFor(`${role}:${p.pid}`);
        const c = chosen(p), def = ROLES[role], base = { role, pid: p.pid };
        const bad = p.role !== role || this.broken(p, sim) || (vortox && def.team === "townsfolk");
        const remind = (night === 1 ? def.first : def.other) || "";
        let text = "", deliver = false, title = `${role} ${p.name}`;
        const prompted = p.prompt?.kind === "ability" || p.prompt?.kind === "raven";
        if (!p.alive && !["Sage", "Ravenkeeper"].includes(role)) continue;
        switch (role) {
          case "Grandmother": if (night === 1 && g.grandchild) { const gc = this.byPid(g.grandchild)!; text = `${P(gc.pid)} is your grandchild, the ${Rr(bad ? pick(rng, sc.roles.filter(x => x !== gc.role && isGoodRole(x)))! : gc.role!)}.`; deliver = true; } break;
          case "Chambermaid": if (c) { const n = c.targets.filter(t => { const q = this.byPid(t)!; const d = ROLES[q.role!]; return q.alive && !!(night === 1 ? d.first : d.other) && d.team !== "outsider"; }).length; const v = bad ? pick(rng, [0, 1, 2].filter(x => x !== n))! : n; text = `**${v}** of ${P(c.targets[0])} and ${P(c.targets[1])} woke tonight because of their ability.`; deliver = true; } break;
          case "Godfather": if (night === 1) { const os = r.players.filter(x => team(x.role) === "outsider").map(x => x.role!); text = os.length ? `The Outsiders in play are ${os.map(Rr).join(", ")}.` : "There are **no Outsiders** in play."; deliver = true; } else if (c && p.role === role && !this.broken(p, sim)) this.kill(sim, c.targets[0], `${P(p.pid)} (Godfather) killed ${P(c.targets[0])}.`); break;
          case "Clockmaker": if (night === 1) { const ps = r.players, d = ps.findIndex(x => team(x.role) === "demon"); let best = ps.length; ps.forEach((x, i) => { if (team(x.role) === "minion") { const k = Math.abs(i - d); best = Math.min(best, k, ps.length - k); } }); const v = bad ? pick(rng, [1, 2, 3, 4].filter(x => x !== best))! : best; text = `The Demon is **${v}** step${v === 1 ? "" : "s"} from its nearest Minion.`; deliver = true; } break;
          case "Dreamer": if (c) { const t = this.byPid(c.targets[0])!; const real = t.role!; const goodT = isGoodRole(real); const other = pick(rng, sc.roles.filter(x => isGoodRole(x) !== goodT))!; let pair = [real, other]; if (bad) pair = [pick(rng, sc.roles.filter(x => isGoodRole(x) && x !== real))!, pick(rng, sc.roles.filter(x => !isGoodRole(x) && x !== real))!]; pair = shuffle(rng, pair); text = `${P(t.pid)} is either the ${Rr(pair[0])} or the ${Rr(pair[1])}.`; deliver = true; } break;
          case "Oracle": if (night > 1) { const n = r.players.filter(x => !x.alive && x.evil).length; const v = bad ? pick(rng, [0, 1, 2, 3].filter(x => x !== n))! : n; text = `**${v}** dead player${v === 1 ? " is" : "s are"} evil.`; deliver = true; } break;
          case "Flowergirl": if (night > 1) { const dem = r.players.filter(x => team(x.role) === "demon").map(x => x.pid); let yes = g.dayRecord.some(v => v.yes.some(y => dem.includes(y))); if (bad) yes = !yes; text = yes ? "**Yes.** A Demon voted today." : "**No.** The Demon did not vote today."; deliver = true; } break;
          case "Town Crier": if (night > 1) { const mins = r.players.filter(x => team(x.role) === "minion").map(x => x.pid); let yes = g.dayRecord.some(v => mins.includes(v.by)); if (bad) yes = !yes; text = yes ? "**Yes.** A Minion nominated today." : "**No.** No Minion nominated today."; deliver = true; } break;
          case "Seamstress": if (c) { const [a, b] = c.targets.map(t => this.byPid(t)!); let same = a.evil === b.evil; if (bad) same = !same; text = same ? `**Yes.** ${P(a.pid)} and ${P(b.pid)} are on the same side.` : `**No.** ${P(a.pid)} and ${P(b.pid)} are on different sides.`; deliver = true; } break;
          case "Juggler": if (g.juggle && g.juggle.pid === p.pid && night === g.juggle.day + 1) { let n = g.juggle.guesses.filter(x => this.byPid(x.pid)?.role === x.role).length; if (bad) n = pick(rng, [0, 1, 2, 3, 4, 5].filter(x => x !== n && x <= g.juggle!.guesses.length))!; text = `You guessed **${n}** correctly.`; deliver = true; } break;
          case "Sage": break;
          case "Mathematician": { const n = r.players.filter(x => x !== p && (x.poisonedMark || x.drunkMark || x.role === "Drunk")).length; text = `**${n}** player${n === 1 ? "'s" : "s'"} abilities worked abnormally.`; deliver = true; title += " (estimate, check it)"; break; }
          case "Pukka": if (c && p.role === role) { if (g.pukka && g.pukka !== c.targets[0] && !protectedPids.has(g.pukka)) this.kill(sim, g.pukka, `The Pukka's poison killed ${P(g.pukka)}.`); sim.plan.notes.push(`Pukka poisons ${this.name(c.targets[0])} tonight. Mark them poisoned.`); } break;
          case "Imp": case "Zombuul": case "Fang Gu": case "Vigormortis": case "No Dashii": case "Vortox": case "Shabaloth": case "Po": case "Assassin":
            if (c && p.role === role && !this.broken(p, sim) && (role === "Assassin" || !exorcised)) for (const t of c.targets) { if (role === "Assassin" || !protectedPids.has(t)) this.kill(sim, t, `${P(p.pid)} (${role}) killed ${P(t)}.`); }
            break;
          case "Gambler": if (c && p.role === role) { const t = this.byPid(c.targets[0])!; if (t.role !== c.role && !this.broken(p, sim)) this.kill(sim, p.pid, `${P(p.pid)} (Gambler) guessed wrong and died.`); } break;
          case "Witch": if (c && p.role === role && !this.broken(p, sim) && r.players.filter(x => x.alive).length > 3) sim.cursed = c.targets[0]; break;
          case "Butler": if (c) sim.masters[p.pid] = c.targets[0]; break;
        }
        if (!text && !remind && !c) continue;
        const choiceLine = prompted ? `Choice: ${fmt(c)}.` : "";
        this.step(sim, { ...base, title: title + (bad && text ? " (info should be false)" : ""), text, deliver, kind: deliver ? "info" : "note", editable: true, remind: [remind, choiceLine].filter(Boolean).join(" ") });
      }
    }
    // Sage: if the Demon killed them.
    const sage = r.players.find(p => p.role === "Sage" && sim.plan.deaths.includes(p.pid));
    if (sage) {
      const d = r.players.find(x => team(x.role) === "demon");
      if (d) {
        const rng = this.rngFor("sage"); const decoy = pick(rng, r.players.filter(x => x !== d && x !== sage))!;
        const pair = shuffle(rng, [d.pid, decoy.pid]);
        this.step(sim, { role: "Sage", pid: sage.pid, title: `Sage ${sage.name} (if the Demon killed them)`, text: `The Demon is ${P(pair[0])} or ${P(pair[1])}.`, deliver: true, kind: "info" });
      }
    }
    if (exorcised) sim.plan.notes.push("The Exorcist chose the Demon: the Demon doesn't act tonight. Tell the Demon who the Exorcist is.");
    if (vortox) sim.plan.notes.push("The Vortox is alive: every Townsfolk must receive false information.");
  }

  /* ───────── day ───────── */
  nominate(me: Player | undefined, pid: string): string | void {
    const r = this.r, g = r.game;
    if (!g || r.phase !== "day") return "Nominations happen during the day.";
    if (!me) return "Only players can nominate.";
    if (!me.alive) return "Dead players can't nominate.";
    if (g.nominations.some(n => n.state !== "done")) return "Finish the current nomination first.";
    if (g.nominations.some(n => n.by === me.pid)) return "You've already nominated today.";
    const to = this.byPid(pid); if (!to) return "Choose a player to nominate.";
    if (!to.alive) return `${to.name} is already dead.`;
    if (g.nominations.some(n => n.to === pid)) return `${to.name} has already been nominated today.`;
    const nom: Nomination = { id: uid(), by: me.pid, to: pid, state: "pending" };
    g.nominations.push(nom);
    this.log(`${me.name} nominated ${to.name}.`);
    this.story(`${P(me.pid)} nominated ${P(pid)}.`);
    this.event("nomination", `${me.name} nominates ${to.name}`, "Make your accusation, then hear the defence.", [me.pid, pid], "day");
    // Witch's curse
    if (g.cursed === me.pid) {
      if (r.mode === "storyteller") this.decide("curse", "The Witch's curse", `${me.name} was cursed by the Witch and just nominated. They die.`, [{ id: "kill", label: `${me.name} dies`, tone: "danger" }, { id: "none", label: "Nothing happens" }], "kill", { pid: me.pid });
    }
    // Virgin
    if (to.role === "Virgin" && !to.used.includes("Virgin")) {
      to.used.push("Virgin");
      const works = !this.broken(to);
      let isTownsfolk = team(me.role) === "townsfolk";
      if (me.role === "Spy" && !this.broken(me)) isTownsfolk = Math.random() < 0.5;
      const fires = works && isTownsfolk;
      if (r.mode === "storyteller") {
        this.decide("virgin", "The Virgin was nominated", `${me.name} nominated the Virgin (${to.name}). ${fires ? "Suggested: the Virgin's ability triggers and the nominator is executed." : works ? "The nominator is not a Townsfolk, so nothing happens." : "The Virgin is drunk or poisoned, so nothing happens."}`,
          [{ id: "exec", label: `Execute ${me.name}`, tone: "danger" }, { id: "none", label: "Nothing happens" }], fires ? "exec" : "none", { by: me.pid, nom: nom.id });
      } else if (fires) {
        nom.state = "done";
        this.event("virgin", "The Virgin's purity strikes", `${me.name} is executed immediately.`, [me.pid], "death");
        this.log(`${to.name}'s purity strikes. ${me.name} is executed immediately.`, "death");
        this.execute(me.pid);
        if (r.phase === "day") this.beginNight();
      }
    }
  }

  openVote(nom: Nomination) {
    const r = this.r, ps = r.players;
    const i = this.seatIndex(nom.to);
    const order: string[] = [];
    for (let k = 1; k <= ps.length; k++) order.push(ps[(i + k) % ps.length].pid);
    const stepMs = VOTE_STEP[r.settings.voteSpeed] ?? 1000;
    const startAt = this.now + VOTE_COUNTDOWN;
    nom.state = "voting";
    nom.vote = { order, startAt, stepMs, endAt: startAt + order.length * stepMs + 700, hands: {}, eligible: ps.filter(p => p.alive || p.ghost).map(p => p.pid) };
    this.log(`Voting on ${this.name(nom.to)} begins.`);
  }
  lockTime(v: Vote, pid: string) { return v.startAt + (v.order.indexOf(pid) + 1) * v.stepMs; }

  hand(me: Player | undefined, up: boolean): string | void {
    const g = this.r.game;
    if (!g || !me) return "You aren't playing.";
    const nom = g.nominations.find(n => n.state === "voting");
    if (!nom || !nom.vote) return "No vote is open.";
    const v = nom.vote;
    if (!v.eligible.includes(me.pid)) return me.alive ? "You can't vote on this." : "You've used your ghost vote.";
    if (this.now >= this.lockTime(v, me.pid)) return "The clock hand has passed you. Your vote is locked.";
    if (up) v.hands[me.pid] = true; else delete v.hands[me.pid];
    this.touch();
  }

  tally(nom: Nomination) {
    const r = this.r, g = this.g, v = nom.vote!;
    let yes = v.order.filter(pid => v.hands[pid] && v.eligible.includes(pid));
    const voided: string[] = [];
    for (const pid of yes.slice()) {
      const p = this.byPid(pid)!;
      if (p.role === "Butler" && !this.broken(p)) {
        const master = g.masters[pid];
        if (!master || !yes.includes(master)) { yes = yes.filter(x => x !== pid); voided.push(pid); }
      }
    }
    for (const pid of yes) { const p = this.byPid(pid)!; if (!p.alive) p.ghost = false; }
    const living = this.alive().length, needed = Math.ceil(living / 2), count = yes.length;
    let outcome: "block" | "tie" | "short" | "beaten";
    if (count < needed) outcome = "short";
    else if (count > g.highVotes) { outcome = "block"; g.block = nom.to; g.highVotes = count; }
    else if (count === g.highVotes) { outcome = "tie"; g.block = null; }
    else outcome = "beaten";
    nom.state = "done";
    nom.result = { yes, count, needed, outcome, void: voided };
    g.dayRecord.push({ by: nom.by, to: nom.to, yes });
    const to = this.name(nom.to);
    const line = outcome === "block" ? `${to} received ${count} votes and is about to die.`
      : outcome === "tie" ? `${to} tied with ${count} votes. Nobody is about to die.`
      : outcome === "short" ? `${to} received ${count} vote${count === 1 ? "" : "s"}. ${needed} were needed.`
      : `${to} received ${count} votes, not enough to beat ${g.highVotes}.`;
    this.log(line, outcome === "block" ? "death" : "");
    this.story(`Vote on ${P(nom.to)}: ${count} (${yes.map(P).join(", ") || "nobody"}).`);
    const detail = outcome === "block" ? `${count} votes. To take their place, someone else needs ${count + 1}.`
      : outcome === "tie" ? `${count} votes each. Nobody is about to die. The next nominee needs ${count + 1}.`
      : outcome === "short" ? `${count} vote${count === 1 ? "" : "s"}, but ${needed} were needed.`
      : `${count} votes wasn't enough to beat ${g.highVotes}.`;
    this.event("vote", outcome === "block" ? `${to} is about to die` : outcome === "tie" ? "A tie" : `${to} survives`, detail + (voided.length ? " One vote didn't count." : ""), [nom.to], outcome === "block" ? "death" : "day");
  }

  slayer(me: Player | undefined, pid: string): string | void {
    const r = this.r, g = r.game;
    if (!g || r.phase !== "day") return "The Slayer acts during the day.";
    if (!me || !me.alive) return "Only living players can do that.";
    if (me.slayerShot) return "You've already taken your Slayer shot.";
    if (g.nominations.some(n => n.state === "voting")) return "Wait until the vote finishes.";
    const t = this.byPid(pid); if (!t || !t.alive) return "Choose a living player.";
    if (t === me) return "Choose someone else.";
    me.slayerShot = true;
    const real = me.role === "Slayer" && !me.used.includes("Slayer");
    if (me.role === "Slayer") me.used.push("Slayer");
    let hit = false;
    if (real && !this.broken(me)) {
      if (team(t.role) === "demon") hit = true;
      else if (t.role === "Recluse" && !this.broken(t) && Math.random() < 0.3) hit = true;
    }
    this.log(`${me.name} claims to be the Slayer and takes aim at ${t.name}.`);
    if (r.mode === "storyteller") {
      this.decide("slayer", "Slayer shot", `${me.name} shot ${t.name}. ${hit ? "Suggested: they are the Demon and die." : real ? `${t.name} isn't the Demon, so nothing happens.` : "The shooter isn't a working Slayer, so nothing happens."}`,
        [{ id: "kill", label: `${t.name} dies`, tone: "danger" }, { id: "none", label: "Nothing happens" }], hit ? "kill" : "none", { pid: t.pid, by: me.pid });
      return;
    }
    this.event("slayer", `${me.name} fires at ${t.name}`, hit ? `${t.name} falls dead.` : "Nothing happens.", [me.pid, t.pid], hit ? "death" : "day");
    this.story(`${P(me.pid)} used a Slayer shot on ${P(t.pid)}: ${hit ? "they died" : "nothing happened"}.`);
    if (hit) this.die(t, "slayer");
    else this.log("Nothing happens.");
    this.touch();
  }

  juggle(me: Player | undefined, guesses: any): string | void {
    const r = this.r, g = r.game;
    if (!g || r.phase !== "day" || !me) return "You can't juggle now.";
    if (this.believed(me) !== "Juggler") return "Only the Juggler juggles.";
    if (g.juggle) return "You've already juggled.";
    if (r.day !== 1) return "The Juggler juggles on their first day.";
    const list = Array.isArray(guesses) ? guesses.slice(0, 5).map((x: any) => ({ pid: String(x.pid), role: String(x.role) })).filter((x: any) => this.byPid(x.pid) && ROLES[x.role]) : [];
    if (!list.length) return "Add at least one guess.";
    g.juggle = { pid: me.pid, guesses: list, day: r.day };
    this.log(`${me.name} juggles: ${list.map((x: any) => `${this.name(x.pid)} is the ${x.role}`).join(", ")}.`);
    this.touch();
  }

  inEndDay = false;
  endDay() {
    const r = this.r, g = this.g;
    this.inEndDay = true;
    if (g.block) {
      const pid = g.block;
      this.execute(pid);
    } else {
      this.log("Nobody was executed today.");
      this.event("noexec", "Nobody is executed", "The sun sets on an uneasy town.", [], "day");
      const alive = this.alive();
      const mayor = alive.find(p => p.role === "Mayor");
      if (alive.length === 3 && mayor && !this.broken(mayor)) {
        this.proposeWin("good", "Three players remained and the town spared everyone. The Mayor's peace holds.");
      }
      if (r.players.some(p => p.role === "Vortox" && p.alive)) this.proposeWin("evil", "Nobody was executed while the Vortox lives.");
    }
    this.inEndDay = false;
    if (r.phase === "day" && !g.decisions.some(d => d.kind === "win")) this.beginNight();
  }

  execute(pid: string) {
    const r = this.r, g = this.g, p = this.byPid(pid)!;
    const wasAlive = p.alive;
    this.story(`${P(pid)} was executed.`);
    const reveal = r.settings.revealOnDeath && p.role ? ` They were the ${p.role}.` : "";
    this.event("execution", `${p.name} is executed`, wasAlive ? `The town has spoken.${reveal}` : `They were already dead.${reveal}`, [pid], "death");
    this.log(`${p.name} was executed.${reveal}`, "death");
    if (!wasAlive) return;
    if (p.role === "Saint" && !this.broken(p)) {
      this.die(p, "execution");
      this.proposeWin("evil", `${p.name} was the Saint. Executing them damned the good team.`);
      return;
    }
    g.executedToday = pid;
    this.die(p, "execution");
  }

  die(p: Player, cause: string, transfer = true) {
    const r = this.r, g = this.g;
    if (!p.alive) return;
    const before = this.alive().length;
    p.alive = false; p.ghost = true; p.deathCause = cause; p.deathDay = r.day;
    if (cause !== "night" && cause !== "execution") this.log(`${p.name} died.`, "death");
    if (transfer && team(p.role) === "demon" && g.script === "tb") {
      const sw = this.alive().find(x => x.role === "Scarlet Woman" && !this.broken(x));
      if (sw && before >= 5) {
        sw.role = "Imp"; sw.evil = true;
        this.tell(sw, "The Demon has died. **You are now the Imp.** Kill each night from now on.", "info");
        this.story(`${P(sw.pid)} (Scarlet Woman) became the Imp.`);
      }
    }
    this.checkWin();
  }

  checkWin() {
    const r = this.r;
    if (r.phase === "over" || !r.game) return;
    const alive = this.alive();
    const demonAlive = alive.some(p => team(p.role) === "demon");
    if (!demonAlive) this.proposeWin("good", "The Demon is dead.");
    else if (alive.length <= 2) this.proposeWin("evil", "Only two players remain, and one of them is the Demon.");
  }

  proposeWin(side: "good" | "evil", reason: string) {
    const r = this.r, g = this.g;
    if (r.phase === "over") return;
    if (r.mode === "storyteller") {
      if (g.decisions.some(d => d.kind === "win" && d.ctx.side === side)) return;
      this.decide("win", side === "good" ? "Good may have won" : "Evil may have won", reason,
        [{ id: side, label: side === "good" ? "Good wins" : "Evil wins", tone: side }, { id: "continue", label: "Keep playing" }], side, { side, reason, fromEndDay: this.inEndDay });
      return;
    }
    this.endGame(side, reason);
  }

  endGame(side: "good" | "evil", reason: string) {
    const r = this.r, g = this.g;
    g.winner = side; g.winReason = reason;
    r.phase = "over";
    g.timerEnd = null; g.timerLeft = null; g.resolveAt = null;
    g.decisions = [];
    for (const p of r.players) { p.prompt = null; }
    for (const n of g.nominations) if (n.state !== "done") n.state = "done";
    this.log(`${side === "good" ? "Good" : "Evil"} wins. ${reason}`, side);
    this.story(`${side === "good" ? "Good" : "Evil"} won. ${reason}`);
    this.event("win", side === "good" ? "Good wins" : "Evil wins", reason, [], side);
  }

  decide(kind: string, title: string, text: string, options: Decision["options"], def: string, ctx: any) {
    this.g.decisions.push({ id: uid(), kind, title, text, options, def, ctx });
  }

  resolveDecision(d: Decision, option: string) {
    const r = this.r, g = this.g;
    g.decisions = g.decisions.filter(x => x !== d);
    switch (d.kind) {
      case "slayer": {
        const t = this.byPid(d.ctx.pid)!, by = this.byPid(d.ctx.by)!;
        const hit = option === "kill";
        this.event("slayer", `${by.name} fires at ${t.name}`, hit ? `${t.name} falls dead.` : "Nothing happens.", [by.pid, t.pid], hit ? "death" : "day");
        this.story(`${P(by.pid)} used a Slayer shot on ${P(t.pid)}: ${hit ? "they died" : "nothing happened"}.`);
        if (hit) this.die(t, "slayer"); else this.log("Nothing happens.");
        break;
      }
      case "virgin": {
        const nom = g.nominations.find(n => n.id === d.ctx.nom);
        if (option === "exec") {
          if (nom) nom.state = "done";
          const by = this.byPid(d.ctx.by)!;
          this.event("virgin", "The Virgin's purity strikes", `${by.name} is executed immediately.`, [by.pid], "death");
          this.execute(by.pid);
          if (r.phase === "day" && !g.decisions.some(x => x.kind === "win")) this.beginNight();
        }
        break;
      }
      case "curse": if (option === "kill") { const p = this.byPid(d.ctx.pid); if (p) this.die(p, "ability"); } break;
      case "win": {
        if (option === "good" || option === "evil") this.endGame(option, d.ctx.reason);
        else if (r.phase === "day" && d.ctx.fromEndDay && !g.decisions.some(x => x.kind === "win")) this.beginNight();
        break;
      }
    }
  }

  /* ───────── Storyteller actions ───────── */
  stAct(type: string, m: any): string | void {
    const r = this.r, g = this.g;
    const p = m.pid ? this.byPid(String(m.pid)) : undefined;
    const needP = () => p ? null : "Choose a player.";
    switch (type) {
      case "stDawn": return this.stDawn();
      case "stOverride": { const k = String(m.key); const cur = g.overrides[k] || {}; if (m.text !== undefined) cur.text = String(m.text).slice(0, 800); if (m.skip !== undefined) cur.skip = !!m.skip; if (m.reset) delete g.overrides[k]; else g.overrides[k] = cur; return; }
      case "stDeaths": { g.deathPicks = Array.isArray(m.pids) ? m.pids.map(String).filter((x: string) => this.byPid(x)) : null; return; }
      case "stInfo": { const e = needP(); if (e) return e; const text = String(m.text || "").trim().slice(0, 800); if (!text) return "Write the information first."; this.tell(p!, text, "st"); return; }
      case "stKill": { const e = needP(); if (e) return e; if (!p!.alive) return `${p!.name} is already dead.`; this.die(p!, "storyteller"); this.event("death", `${p!.name} dies`, "", [p!.pid], "death"); return; }
      case "stRevive": { const e = needP(); if (e) return e; p!.alive = true; p!.ghost = true; p!.deathCause = undefined; this.log(`${p!.name} returns to life.`); this.event("revive", `${p!.name} lives again`, "", [p!.pid], "good"); return; }
      case "stGhost": { const e = needP(); if (e) return e; p!.ghost = !p!.ghost; return; }
      case "stRole": {
        const e = needP(); if (e) return e;
        if (m.role !== undefined) {
          const role = String(m.role); if (!ROLES[role]) return "Unknown character.";
          p!.role = role; p!.evil = isEvilTeam(ROLES[role].team);
          const sc = this.script().roles;
          if (role === "Drunk") p!.believed = sc.find(x => ROLES[x].team === "townsfolk" && !this.inPlay(x)) || "Chef";
          else if (role === "Lunatic") p!.believed = sc.find(x => ROLES[x].team === "demon" && !this.inPlay(x)) || sc.find(x => ROLES[x].team === "demon");
          else p!.believed = undefined;
        }
        if (m.believed !== undefined) { const b = String(m.believed); p!.believed = b && ROLES[b] ? b : undefined; }
        if (m.evil !== undefined) p!.evil = !!m.evil;
        if (m.tell) this.tell(p!, `You are now the ${Rr(this.believed(p!))}.`, "st");
        return;
      }
      case "stMark": { const e = needP(); if (e) return e; if (m.poisoned !== undefined) p!.poisonedMark = !!m.poisoned; if (m.drunk !== undefined) p!.drunkMark = !!m.drunk; return; }
      case "stToken": { const e = needP(); if (e) return e; const label = String(m.label || "").trim().slice(0, 24); if (!label) return; if (m.on) { if (!p!.tokens.includes(label)) p!.tokens.push(label); } else p!.tokens = p!.tokens.filter(x => x !== label); return; }
      case "stRequest": {
        const e = needP(); if (e) return e;
        const min = Math.max(0, Math.min(3, Number(m.min) || 0)), max = Math.max(min, Math.min(5, Number(m.max) || min || 1));
        p!.prompt = { id: uid(), kind: "request", spec: { min, max, when: "both", self: !!m.self, target: m.target === "alive" || m.target === "dead" ? m.target : "any", char: m.char ? "any" : undefined, optional: !!m.optional, prompt: String(m.prompt || "The Storyteller asks you to choose").slice(0, 140) } };
        p!.choice = null;
        return;
      }
      case "stClearRequest": { const e = needP(); if (e) return e; if (p!.prompt?.kind === "request") { p!.prompt = null; p!.choice = null; } return; }
      case "stDecide": { const d = g.decisions.find(x => x.id === String(m.did)); if (!d) return "That decision was already made."; this.resolveDecision(d, String(m.option)); return; }
      case "stExecute": { const e = needP(); if (e) return e; if (r.phase !== "day") return "Executions happen during the day."; this.execute(p!.pid); return; }
      case "stWinner": { const side = m.team === "evil" ? "evil" : "good"; this.endGame(side, String(m.reason || "The Storyteller declared the result.")); return; }
      case "stEvilInfo": { this.deliverEvilInfo(); return; }
      case "stBluffs": { const roles = Array.isArray(m.roles) ? m.roles.map(String).filter((x: string) => ROLES[x]).slice(0, 3) : []; g.bluffs = roles; return; }
      case "stHerring": { g.redHerring = p?.pid; return; }
      case "stNight": { if (r.phase !== "day") return "It isn't day."; if (g.nominations.some(n => n.state === "voting")) return "Wait for the vote to finish."; this.beginNight(); return; }
      case "stDismiss": { g.inbox = g.inbox.filter(x => x.id !== String(m.did)); return; }
      default: return "Unknown Storyteller action.";
    }
  }

  stDawn(): string | void {
    const r = this.r, g = this.g;
    if (r.phase !== "night") return "It isn't night.";
    const ok = this.finalizeNight();
    this.touch();
    if (!ok) return; // waiting on the Ravenkeeper; the grimoire shows it
  }

  presence(id: string, online: boolean) {
    if (id && id === this.r.hostId) {
      const gone = online ? null : (this.r.hostGoneAt ?? this.now);
      if (gone !== this.r.hostGoneAt) { this.r.hostGoneAt = gone; this.dirty = true; }
    }
  }

  /* ───────── time ───────── */
  tick() {
    const r = this.r, g = r.game;
    if (!g) return;
    if (r.phase === "day") {
      const nom = g.nominations.find(n => n.state === "voting");
      if (nom && nom.vote && this.now >= nom.vote.endAt) { this.tally(nom); this.touch(); }
    }
    if (r.phase === "night" && r.mode === "auto") {
      if (g.resolveAt && this.now >= g.resolveAt) { g.resolveAt = null; this.finalizeNight(); this.touch(); }
      else if (g.timerEnd && this.now >= g.timerEnd) { g.timerEnd = null; this.fillMissing(); this.finalizeNight(); this.touch(); }
    }
  }

  nextAlarm(): number | null {
    const r = this.r, g = r.game, t: number[] = [];
    if (g) {
      const nom = g.nominations.find(n => n.state === "voting");
      if (r.phase === "day" && nom?.vote) t.push(nom.vote.endAt);
      if (r.phase === "night" && r.mode === "auto") { if (g.resolveAt) t.push(g.resolveAt); if (g.timerEnd) t.push(g.timerEnd); }
    }
    return t.length ? Math.min(...t) : null;
  }

  /* ───────── views ───────── */
  view(id: string) {
    const r = this.r, g = r.game, me = this.byId(id), host = this.isHost(id), st = this.isST(id);
    const spectator = !me && !st && r.spectators.some(s => s.id === id);
    const noms = g?.nominations || [];
    const players = r.players.map(p => ({
      pid: p.pid, name: p.name, alive: p.alive, ghost: p.ghost,
      online: this.online.has(p.id), host: p.id === r.hostId, me: p.id === id,
      nominated: noms.some(n => n.to === p.pid), nominator: noms.some(n => n.by === p.pid),
      ready: r.phase === "night" ? !!p.choice || !p.prompt : undefined,
    }));
    const nom = noms.find(n => n.state !== "done") || noms[noms.length - 1];
    const pub: any = {
      code: r.code, phase: r.phase, day: r.day, mode: r.mode,
      settings: { ...r.settings, bag: st || r.mode === "auto" ? r.settings.bag : [], bagCount: r.settings.bag.length },
      hostName: r.hostName, hostOnline: !!r.hostId && this.online.has(r.hostId),
      hostPid: this.byId(r.hostId || "")?.pid || null,
      players, spectators: r.spectators.map(s => ({ pid: s.pid, name: s.name, online: this.online.has(s.id) })),
      log: r.log.slice(-80), events: r.events.slice(-12),
      script: g?.script || r.settings.script,
      gameId: g?.id || null,
    };
    if (g) {
      pub.nomination = nom ? { id: nom.id, by: nom.by, to: nom.to, state: nom.state, vote: nom.vote, result: nom.result } : null;
      pub.nominations = noms.map(n => ({ by: n.by, to: n.to, state: n.state, count: n.result?.count }));
      pub.block = g.block; pub.highVotes = g.highVotes;
      pub.needed = Math.ceil(this.alive().length / 2);
      pub.timer = { end: g.timerEnd, left: g.timerLeft };
      pub.nightReady = r.phase === "night" ? { ready: r.players.filter(p => p.alive && p.prompt && p.prompt.kind !== "request" && p.choice).length, total: r.players.filter(p => p.alive && p.prompt && p.prompt.kind !== "request").length, dawn: !!g.resolveAt, raven: !!g.rk && g.rk.state === "pending" } : null;
      pub.pending = g.decisions.some(d => d.kind !== "note");
      pub.alive = this.alive().length;
      pub.juggle = g.juggle || null;
      if (r.phase === "over") {
        pub.winner = g.winner; pub.winReason = g.winReason;
        pub.reveal = {
          players: r.players.map(p => ({ pid: p.pid, role: p.role, believed: p.believed, evil: p.evil })),
          story: g.story, bluffs: g.bluffs, redHerring: g.redHerring || null, suspicions: g.suspicions,
        };
      }
    }
    const out: any = { t: "state", now: this.now, you: { pid: me?.pid || null, host, st, player: !!me, spectator, name: me?.name || (st ? r.hostName : r.spectators.find(s => s.id === id)?.name) || null }, room: pub };
    if (me && g) {
      const b = this.believed(me);
      out.me = {
        pid: me.pid, alive: me.alive, ghost: me.ghost,
        role: b || null, evil: me.role === "Lunatic" ? true : me.evil,
        info: me.info, prompt: me.prompt || null, choice: me.choice || null,
        slayerShot: !!me.slayerShot,
        canNominate: r.phase === "day" && me.alive && !noms.some(n => n.by === me.pid),
      };
    }
    if (st && g) out.st = this.stView();
    return out;
  }

  stView() {
    const r = this.r, g = this.g;
    const plan = r.phase === "night" ? this.computePlan() : null;
    return {
      players: r.players.map(p => ({
        pid: p.pid, name: p.name, role: p.role, believed: p.believed || null, evil: p.evil, alive: p.alive, ghost: p.ghost,
        poisoned: !!(g.poison && g.poison.pid === p.pid && this.byPid(g.poison.by)?.alive) || !!p.poisonedMark,
        poisonedMark: !!p.poisonedMark, drunkMark: !!p.drunkMark, broken: this.broken(p),
        master: g.masters[p.pid] || null, tokens: p.tokens, used: p.used,
        prompt: p.prompt || null, choice: p.choice || null, info: p.info.slice(-30),
        redHerring: g.redHerring === p.pid, cursed: g.cursed === p.pid, online: this.online.has(p.id),
      })),
      plan, overrides: g.overrides, deathPicks: g.deathPicks, decisions: g.decisions,
      bluffs: g.bluffs, redHerring: g.redHerring || null, inbox: g.inbox, rk: g.rk, story: g.story.slice(-60),
    };
  }
}
