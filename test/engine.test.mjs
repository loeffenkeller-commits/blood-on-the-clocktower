import assert from "node:assert/strict";
import { World, ROLES, COUNTS } from "./harness.mjs";

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log("  ✓", name); } catch (e) { console.log("  ✗", name); console.log(e); process.exitCode = 1; } };
const TB7 = (extra) => extra; // readability

console.log("Lobby & setup");
test("room create, join, start deals legal counts", () => {
  for (let n = 5; n <= 15; n++) {
    const w = new World().setup(n);
    w.act(w.host, { type: "start" });
    const teams = { townsfolk: 0, outsider: 0, minion: 0, demon: 0 };
    for (const p of w.players) teams[ROLES[p.role].team]++;
    const [tf, os, mn, dm] = COUNTS[n];
    const baron = w.players.some(p => p.role === "Baron");
    assert.equal(teams.demon, 1); assert.equal(teams.minion, mn);
    assert.equal(teams.outsider, Math.min(4, os + (baron ? 2 : 0)), `outsiders at ${n}`);
    assert.equal(teams.townsfolk + teams.outsider + teams.minion + teams.demon, n);
    assert.equal(w.room.phase, "night");
    const drunk = w.players.find(p => p.role === "Drunk");
    if (drunk) { assert.ok(drunk.believed && ROLES[drunk.believed].team === "townsfolk"); assert.ok(!w.players.some(p => p.role === drunk.believed)); }
    const demon = w.players.find(p => ROLES[p.role].team === "demon");
    if (n >= 7) { assert.match(w.infoText(demon), /Bluff as/); }
    else assert.doesNotMatch(w.infoText(demon), /Bluff as/);
  }
});
test("cannot start with 4 players; names must be unique", () => {
  const w = new World().setup(4);
  assert.match(w.act(w.host, { type: "start" }, false), /at least 5/);
  const id = "dup-" + "z".repeat(20); w.ids.push(id);
  assert.match(w.act(id, { type: "join", name: "p0" }, false), /already called/);
});
test("late joiners become spectators; return to lobby seats them", () => {
  const w = new World().setup(5); w.act(w.host, { type: "start" });
  const id = "late-" + "z".repeat(20); w.ids.push(id);
  w.act(id, { type: "join", name: "Late" });
  assert.equal(w.room.spectators.length, 1);
  w.act(w.host, { type: "abort" });
  assert.equal(w.room.phase, "lobby"); assert.ok(w.p("Late"));
});

console.log("Trouble Brewing first night");
test("info roles get correct first-night information", () => {
  const w = new World().setup(7); w.act(w.host, { type: "start" });
  // seats: 0 Washer, 1 Librarian, 2 Investigator, 3 Chef, 4 Empath, 5 Poisoner, 6 Imp
  w.force(["Washerwoman", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  const [ww, lib, inv, chef, emp, poi, imp] = w.players;
  w.choose(poi, [imp]); // poison own demon: no effect on info
  w.chooseRest();
  w.dawn();
  assert.equal(w.room.phase, "day");
  assert.match(w.infoText(chef), /\*\*1\*\* pair/);
  assert.match(w.infoText(emp), /\*\*1\*\* of your living neighbours is evil/);
  assert.match(w.infoText(lib), /no Outsiders/);
  assert.match(w.infoText(inv), /\{r:Poisoner\}/);
  assert.ok(w.infoText(inv).includes(`{p:${poi.pid}}`));
  assert.match(w.infoText(ww), /is the \{r:(Librarian|Investigator|Chef|Empath)\}/);
  assert.match(w.infoText(poi), /You poisoned/);
});
test("poisoned Empath receives a false number", () => {
  const w = new World().setup(7); w.act(w.host, { type: "start" });
  w.force(["Washerwoman", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  const emp = w.players[4], poi = w.players[5];
  w.choose(poi, [emp]); w.chooseRest(); w.dawn();
  assert.doesNotMatch(w.infoText(emp), /\*\*1\*\* of your/);
});
test("the Drunk gets false info for the role they believe", () => {
  const w = new World().setup(7); w.act(w.host, { type: "start" });
  w.force(["Washerwoman", "Drunk", "Investigator", "Monk", "Empath", "Poisoner", "Imp"]); // Drunk believes Chef
  const drunk = w.players[1];
  assert.equal(drunk.believed, "Chef");
  w.chooseRest(); w.dawn();
  assert.doesNotMatch(w.infoText(drunk), /\*\*1\*\* pair/);
  assert.match(w.infoText(drunk), /pair/);
});
test("Fortune Teller: yes on Demon, red herring respected", () => {
  const w = new World().setup(7); w.act(w.host, { type: "start" });
  w.force(["Fortune Teller", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  const [ft, lib, inv, , , poi, imp] = w.players;
  w.room.game.redHerring = lib.pid;
  w.choose(ft, [imp, inv]); w.choose(poi, [inv]); w.chooseRest(); w.dawn();
  assert.match(w.infoText(ft), /\*\*Yes\.\*\*/);
  w.endDay();
  w.choose(ft, [lib, inv]); w.choose(poi, [inv]); w.choose(imp, [inv]); w.chooseRest(); w.dawn();
  assert.match(ft.info.at(-1).text, /\*\*Yes\.\*\*/, "red herring should read as yes");
});

console.log("Trouble Brewing kills & protection");
function nightTwo(roles) {
  const w = new World().setup(roles.length); w.act(w.host, { type: "start" }); w.force(roles);
  w.chooseRest((p) => [w.players.find(x => x !== p)]); w.dawn(); w.endDay();
  return w;
}
test("Imp kills a normal player at night 2", () => {
  const w = nightTwo(["Washerwoman", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  const imp = w.byRole("Imp"), chef = w.byRole("Chef");
  w.choose(imp, [chef]); w.chooseRest((p) => [w.byRole("Washerwoman")]); w.dawn();
  assert.equal(chef.alive, false); assert.equal(w.room.phase, "day");
  assert.ok(w.room.events.some(e => e.type === "dawn" && e.pids.includes(chef.pid)));
});
test("Soldier and Monk protection stop the Imp", () => {
  const w = nightTwo(["Soldier", "Monk", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  const imp = w.byRole("Imp"), sol = w.byRole("Soldier"), monk = w.byRole("Monk"), chef = w.byRole("Chef"), poi = w.byRole("Poisoner");
  w.choose(imp, [sol]); w.choose(monk, [chef]); w.choose(poi, [imp === poi ? chef : w.byRole("Investigator")]); w.chooseRest(); w.dawn();
  assert.equal(sol.alive, true);
  w.endDay();
  w.choose(imp, [chef]); w.choose(monk, [chef]); w.choose(poi, [w.byRole("Investigator")]); w.chooseRest(); w.dawn();
  assert.equal(chef.alive, true, "monk protected");
});
test("poisoned Imp kills nobody; poisoned Soldier dies", () => {
  const w = nightTwo(["Soldier", "Monk", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  const imp = w.byRole("Imp"), sol = w.byRole("Soldier"), poi = w.byRole("Poisoner"), chef = w.byRole("Chef");
  w.choose(poi, [imp]); w.choose(imp, [chef]); w.chooseRest((p) => [w.byRole("Investigator")]); w.dawn();
  assert.equal(chef.alive, true);
  w.endDay();
  w.choose(poi, [sol]); w.choose(imp, [sol]); w.chooseRest((p) => [w.byRole("Investigator")]); w.dawn();
  assert.equal(sol.alive, false);
});
test("Imp star-pass makes the Scarlet Woman the Imp", () => {
  const w = nightTwo(["Washerwoman", "Librarian", "Investigator", "Chef", "Empath", "Scarlet Woman", "Imp"]);
  const imp = w.byRole("Imp"), sw = w.byRole("Scarlet Woman");
  w.choose(imp, [imp]); w.chooseRest((p) => [w.byRole("Chef")]); w.dawn();
  assert.equal(imp.alive, false); assert.equal(sw.role, "Imp"); assert.equal(w.room.phase, "day");
  assert.match(w.infoText(sw), /You are now the Imp/);
});
test("Imp star-pass with no Minions alive ends the game", () => {
  const w = nightTwo(["Washerwoman", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  w.byRole("Poisoner").alive = false;
  const imp = w.byRole("Imp");
  w.choose(imp, [imp]); w.chooseRest((p) => [w.byRole("Chef")]); w.dawn();
  assert.equal(w.room.phase, "over"); assert.equal(w.room.game.winner, "good");
});
test("Ravenkeeper killed at night chooses and learns a character", () => {
  const w = nightTwo(["Ravenkeeper", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  const imp = w.byRole("Imp"), rk = w.byRole("Ravenkeeper"), poi = w.byRole("Poisoner");
  w.choose(imp, [rk]); w.choose(poi, [w.byRole("Chef")]); w.chooseRest(); w.dawn();
  assert.equal(w.room.phase, "night", "waits for the Ravenkeeper");
  assert.equal(rk.prompt.kind, "raven");
  w.choose(rk, [poi]); w.advance(2000);
  assert.equal(w.room.phase, "day"); assert.equal(rk.alive, false);
  assert.ok(w.infoText(rk).includes(`{p:${poi.pid}} is the {r:Poisoner}`));
});
test("Undertaker learns the executed character", () => {
  const w = nightTwo(["Undertaker", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  const [ut, lib, inv, chef] = w.players;
  w.choose(w.byRole("Imp"), [lib]); w.choose(w.byRole("Poisoner"), [lib]); w.chooseRest(); w.dawn();
  w.vote(ut, chef, w.players.filter(p => p.alive).slice(0, 4));
  assert.equal(w.room.game.block, chef.pid);
  w.endDay();
  assert.equal(chef.alive, false);
  w.choose(w.byRole("Imp"), [inv]); w.choose(w.byRole("Poisoner"), [inv]); w.chooseRest(); w.dawn();
  assert.ok(w.infoText(ut).includes(`{p:${chef.pid}}, executed today, was the {r:Chef}`));
});

console.log("Day: nominations & voting");
test("vote thresholds, ties, and ghost votes", () => {
  const w = nightTwo(["Washerwoman", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  const ps = w.players;
  w.choose(w.byRole("Imp"), [ps[0]]); w.chooseRest((p) => [ps[1]]); w.dawn();
  assert.equal(ps[0].alive, false);
  // 6 alive: need 3
  let res = w.vote(ps[1], ps[2], [ps[0], ps[3], ps[4]]);
  assert.equal(res.count, 3); assert.equal(res.outcome, "block"); assert.equal(ps[0].ghost, false, "ghost vote spent");
  assert.match(w.act(ps[0].id, { type: "nominate", pid: ps[3].pid }, false), /Dead players can't nominate/);
  res = w.vote(ps[2], ps[3], [ps[1], ps[4], ps[5]]);
  assert.equal(res.count, 3); assert.equal(res.outcome, "tie"); assert.equal(w.room.game.block, null);
  res = w.vote(ps[3], ps[4], [ps[1], ps[2], ps[5], ps[6]]);
  assert.equal(res.outcome, "block"); assert.equal(w.room.game.block, ps[4].pid);
  assert.match(w.act(ps[3].id, { type: "nominate", pid: ps[5].pid }, false), /already nominated/);
  assert.match(w.act(ps[5].id, { type: "nominate", pid: ps[4].pid }, false), /already been nominated/);
  w.endDay(); assert.equal(ps[4].alive, false); assert.equal(w.room.phase, "night");
});
test("votes lock as the clock hand passes", () => {
  const w = nightTwo(["Washerwoman", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  w.choose(w.byRole("Imp"), [w.players[0]]); w.chooseRest((p) => [w.players[1]]); w.dawn();
  const ps = w.players;
  w.act(ps[1].id, { type: "nominate", pid: ps[2].pid }); w.act(w.host, { type: "startVote" });
  const v = w.room.game.nominations[0].vote;
  assert.deepEqual(v.order[0], ps[3].pid, "voting starts with the nominee's left neighbour");
  w.clock = v.startAt + v.stepMs + 5; // hand is past ps[3]
  assert.match(w.act(ps[3].id, { type: "hand", up: true }, false), /locked/);
  w.act(ps[4].id, { type: "hand", up: true });
});
test("Butler's vote only counts with their master", () => {
  const w = new World().setup(7); w.act(w.host, { type: "start" });
  w.force(["Butler", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  const [bu, lib, inv, chef, emp] = w.players;
  w.choose(bu, [lib]); w.choose(w.byRole("Poisoner"), [chef]); w.chooseRest(); w.dawn();
  const res = w.vote(inv, emp, [bu, chef]);
  assert.equal(res.count, 1); assert.deepEqual(res.void, [bu.pid]);
});
test("Virgin executes a Townsfolk nominator and ends the day", () => {
  const w = nightTwo(["Virgin", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  const [vir, lib] = w.players;
  w.choose(w.byRole("Imp"), [w.byRole("Empath")]); w.choose(w.byRole("Poisoner"), [w.byRole("Chef")]); w.chooseRest(); w.dawn();
  w.act(lib.id, { type: "nominate", pid: vir.pid });
  assert.equal(lib.alive, false); assert.equal(w.room.phase, "night");
});
test("Virgin does nothing for an evil nominator, and only once", () => {
  const w = nightTwo(["Virgin", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  const vir = w.players[0], imp = w.byRole("Imp");
  w.choose(imp, [w.byRole("Empath")]); w.choose(w.byRole("Poisoner"), [w.byRole("Chef")]); w.chooseRest(); w.dawn();
  w.act(imp.id, { type: "nominate", pid: vir.pid });
  assert.equal(imp.alive, true); assert.equal(w.room.phase, "day"); assert.ok(vir.used.includes("Virgin"));
});
test("Saint executed: evil wins", () => {
  const w = nightTwo(["Saint", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  w.choose(w.byRole("Imp"), [w.byRole("Empath")]); w.choose(w.byRole("Poisoner"), [w.byRole("Chef")]); w.chooseRest(); w.dawn();
  w.vote(w.players[1], w.players[0], w.players.filter(p => p.alive).slice(0, 4)); w.endDay();
  assert.equal(w.room.phase, "over"); assert.equal(w.room.game.winner, "evil");
});
test("Slayer kills the Demon: good wins (no Scarlet Woman)", () => {
  const w = new World().setup(7); w.act(w.host, { type: "start" });
  w.force(["Slayer", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  w.choose(w.byRole("Poisoner"), [w.byRole("Chef")]); w.chooseRest(); w.dawn();
  w.act(w.players[0].id, { type: "slayer", pid: w.byRole("Imp").pid });
  assert.equal(w.room.phase, "over"); assert.equal(w.room.game.winner, "good");
});
test("Fake Slayer shot does nothing; one shot per player", () => {
  const w = new World().setup(7); w.act(w.host, { type: "start" });
  w.force(["Slayer", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  w.choose(w.byRole("Poisoner"), [w.byRole("Chef")]); w.chooseRest(); w.dawn();
  const lib = w.players[1];
  w.act(lib.id, { type: "slayer", pid: w.byRole("Imp").pid });
  assert.equal(w.byRole("Imp").alive, true);
  assert.match(w.act(lib.id, { type: "slayer", pid: w.byRole("Imp").pid }, false), /already/);
});
test("Executing the Imp with 5+ alive hands the Demon to the Scarlet Woman", () => {
  const w = new World().setup(7); w.act(w.host, { type: "start" });
  w.force(["Slayer", "Librarian", "Investigator", "Chef", "Empath", "Scarlet Woman", "Imp"]);
  w.chooseRest(); w.dawn();
  const imp = w.byRole("Imp"), sw = w.byRole("Scarlet Woman");
  w.vote(w.players[1], imp, w.players.slice(0, 4)); w.endDay();
  assert.equal(imp.alive, false); assert.equal(sw.role, "Imp"); assert.equal(w.room.phase, "night");
});
test("Mayor: three alive and no execution means good wins", () => {
  const w = new World().setup(5); w.act(w.host, { type: "start" });
  w.force(["Mayor", "Librarian", "Investigator", "Poisoner", "Imp"]);
  w.players[1].alive = false; w.players[2].alive = false;
  w.choose(w.byRole("Poisoner"), [w.players[1]]); w.chooseRest(); w.dawn();
  w.endDay();
  assert.equal(w.room.phase, "over"); assert.equal(w.room.game.winner, "good");
});
test("Evil wins when two players remain", () => {
  const w = nightTwo(["Washerwoman", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  for (const p of w.players.slice(1, 5)) p.alive = false;
  w.choose(w.byRole("Imp"), [w.players[0]]); w.chooseRest((p) => [w.players[1]]); w.dawn();
  assert.equal(w.room.phase, "over"); assert.equal(w.room.game.winner, "evil");
});

console.log("Storyteller mode");
test("Storyteller runs a Bad Moon Rising game with a custom bag", () => {
  const w = new World().setup(7, "storyteller");
  assert.equal(w.players.length, 7); assert.ok(!w.players.some(p => p.id === w.host));
  const bag = ["Grandmother", "Sailor", "Chambermaid", "Innkeeper", "Fool", "Godfather", "Zombuul"];
  w.act(w.host, { type: "settings", settings: { script: "bmr", bag } });
  w.act(w.host, { type: "start" });
  const e = w.eng(); const view = e.view(w.host);
  assert.ok(view.st.plan.steps.length > 0);
  // Players' view must not leak the bag
  const pv = e.view(w.players[0].id); assert.deepEqual(pv.room.settings.bag, []);
  const sailor = w.byRole("Sailor"), cm = w.byRole("Chambermaid");
  w.choose(sailor, [w.byRole("Fool")]);
  w.choose(cm, [w.byRole("Sailor"), w.byRole("Fool")]);
  w.chooseRest((p) => w.players.filter(x => x !== p && x.role !== "Chambermaid" && x.role !== "Sailor" && x.role !== "Fool").slice(0, 2));
  const plan = w.eng().view(w.host).st.plan;
  const cmStep = plan.steps.find(s => s.role === "Chambermaid");
  assert.match(cmStep.text, /\*\*1\*\*/);
  w.act(w.host, { type: "stOverride", key: cmStep.key, text: "Custom from the Storyteller" });
  w.act(w.host, { type: "stDawn" });
  assert.equal(w.room.phase, "day");
  assert.match(w.infoText(cm), /Custom from the Storyteller/);
  // Slayer-like decisions appear for the Storyteller; ending the day goes to night
  w.act(w.host, { type: "endDay" });
  assert.equal(w.room.phase, "night"); assert.equal(w.room.day, 2);
  const z = w.byRole("Zombuul");
  w.choose(z, [w.byRole("Chambermaid")]); w.chooseRest((p) => p.prompt.spec.optional ? null : w.players.filter(x => x !== p && x.alive && x.role !== "Chambermaid").slice(0, Math.max(1, p.prompt.spec.min)));
  assert.deepEqual(w.eng().computePlan().deaths, [w.byRole("Chambermaid").pid]);
  w.act(w.host, { type: "stDeaths", pids: [] });
  w.act(w.host, { type: "stDawn" });
  assert.equal(w.byRole("Chambermaid").alive, true, "Storyteller overrode deaths");
});
test("Storyteller decides a Slayer shot and a win", () => {
  const w = new World().setup(7, "storyteller"); w.act(w.host, { type: "start" });
  w.force(["Slayer", "Librarian", "Investigator", "Chef", "Empath", "Poisoner", "Imp"]);
  w.chooseRest(() => [w.byRole("Chef")]); w.act(w.host, { type: "stDawn" });
  w.act(w.players[0].id, { type: "slayer", pid: w.byRole("Imp").pid });
  const d = w.room.game.decisions.find(x => x.kind === "slayer");
  assert.equal(d.def, "kill");
  w.act(w.host, { type: "stDecide", did: d.id, option: "kill" });
  const win = w.room.game.decisions.find(x => x.kind === "win");
  assert.ok(win); w.act(w.host, { type: "stDecide", did: win.id, option: "good" });
  assert.equal(w.room.phase, "over");
});

console.log("Fuzz: random full games");
test("400 random auto games always finish cleanly", () => {
  let finished = 0, good = 0;
  for (let g = 0; g < 400; g++) {
    const n = 5 + (g % 11);
    const w = new World().setup(n); w.act(w.host, { type: "start" });
    const rnd = (a) => a[Math.floor(Math.random() * a.length)];
    let guard = 0;
    while (w.room.phase !== "over" && guard++ < 60) {
      if (w.room.phase === "night") {
        for (const p of w.players) {
          if (!p.alive && p.prompt?.kind !== "raven") continue;
          if (!p.prompt || p.choice) continue;
          const s = p.prompt.spec;
          if (p.prompt.kind === "decoy") { Math.random() < 0.5 ? w.act(p.id, { type: "choose", skip: true }) : w.choose(p, [rnd(w.players.filter(x => x.alive && x !== p))]); continue; }
          const pool = w.players.filter(x => (s.self || x !== p) && (s.target === "alive" ? x.alive : s.target === "dead" ? !x.alive : true));
          const picks = []; while (picks.length < s.min) { const c = rnd(pool); if (!picks.includes(c)) picks.push(c); }
          w.choose(p, picks);
        }
        w.dawn();
        if (w.room.phase === "night") { // ravenkeeper
          const rk = w.players.find(p => p.prompt?.kind === "raven" && !p.choice);
          if (rk) { w.choose(rk, [rnd(w.players)]); w.dawn(); }
        }
        if (w.room.phase === "night") throw new Error("night did not end " + JSON.stringify(w.room.game.rk));
      } else if (w.room.phase === "day") {
        const alive = w.players.filter(p => p.alive);
        if (Math.random() < 0.15) { const s = rnd(alive); w.act(s.id, { type: "slayer", pid: rnd(alive.filter(x => x !== s)).pid }, false); if (w.room.phase !== "day") continue; }
        const tries = 1 + Math.floor(Math.random() * 3);
        for (let t = 0; t < tries && w.room.phase === "day"; t++) {
          const by = rnd(alive.filter(p => p.alive && !w.room.game.nominations.some(x => x.by === p.pid)));
          const to = rnd(alive.filter(p => p.alive && !w.room.game.nominations.some(x => x.to === p.pid)));
          if (!by || !to) break;
          const voters = w.players.filter(p => (p.alive || p.ghost) && Math.random() < 0.6);
          w.vote(by, to, voters);
        }
        if (w.room.phase === "day") w.endDay();
      }
      // invariants
      const demons = w.players.filter(p => p.alive && ROLES[p.role].team === "demon");
      if (w.room.phase !== "over") assert.equal(demons.length, 1, "exactly one living demon while the game runs");
    }
    assert.equal(w.room.phase, "over", "game ended");
    finished++; if (w.room.game.winner === "good") good++;
    const view = w.eng().view(w.players[0].id);
    assert.ok(view.room.reveal.players.length === n);
    JSON.stringify(view);
  }
  console.log(`    ${finished} games finished, good won ${good}`);
});

console.log(`\n${passed} tests passed`);
