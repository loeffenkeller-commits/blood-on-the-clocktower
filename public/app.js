/* Blood on the Clocktower — party edition client.
   Vanilla JS, no build step. Server is the source of truth; this file only renders and sends intents. */
(() => {
  "use strict";

  /* ───────────── utilities ───────────── */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const unesc = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const mkStore = (s) => ({
    get(k, d = null) { try { const v = s.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { s.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  });
  const store = mkStore(localStorage), sess = mkStore(sessionStorage);
  const plural = (n, a, b = a + "s") => `${n} ${n === 1 ? a : b}`;
  const listNames = (a) => a.length <= 1 ? (a[0] || "") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
  const initials = (name) => {
    const w = String(name || "?").trim().split(/\s+/);
    return w.length > 1 ? (w[0][0] + w[1][0]).toUpperCase() : (w[0][0] || "?").toUpperCase() + (w[0][1] || "").toLowerCase();
  };
  const fmtTime = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

  /* ───────────── identity & routing ───────────── */
  let ID = store.get("ct.id");
  if (!ID || String(ID).length < 16) {
    ID = crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    store.set("ct.id", ID);
  }
  const params = new URLSearchParams(location.search);
  const TV = params.has("tv");
  let CODE = (location.pathname.replace(/^\/|\/$/g, "") || params.get("room") || "").toUpperCase();
  if (!/^[A-Z]{4}$/.test(CODE)) CODE = "";
  const CREATING = params.has("new");
  const LETTERS = "BCDFGHJKLMNPQRSTVWXZ";
  const newCode = () => Array.from({ length: 4 }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join("");

  /* ───────────── state ───────────── */
  let D = null;            // character data
  let V = null;            // latest server view
  let skew = 0;            // server clock minus local clock
  let ws = null, wsOpen = false, backoff = 600, everConnected = false;
  let noRoom = false, kicked = false;
  const ui = {
    sheet: null,           // { type, ... }
    pick: null,            // board picking { mode, ... }
    night: { open: false, promptId: null, targets: [], role: null, changing: false },
    queue: [], showing: null, showUntil: 0,
    seen: new Set(sess.get(`ct.seen.${CODE}`, [])),
    firstState: true,
    stTab: "night",
    almTab: "chars", search: "",
    drafts: {},
    holding: false,
    swap: null,
    infoSeen: store.get(`ct.infoSeen.${CODE}`, 0),
    lastPhaseKey: "",
    lastVoteBuzz: null,
  };
  const serverNow = () => Date.now() + skew;

  const R = (name) => D?.roles?.[name];
  const players = () => V?.room?.players || [];
  const byPid = (pid) => players().find((p) => p.pid === pid) || (V?.room?.spectators || []).find((s) => s.pid === pid);
  const nameOf = (pid) => byPid(pid)?.name || "someone";
  const scriptDef = () => D.scripts[V?.room?.script || "tb"];

  /* ───────────── sound & haptics ───────────── */
  const Sound = {
    on: store.get("ct.sound", TV), ctx: null,
    wake() { try { if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)(); if (this.ctx.state === "suspended") this.ctx.resume(); } catch { /* no audio */ } },
    bell(freq = 196, dur = 3, gain = 0.22) {
      if (!this.on) return; this.wake(); const c = this.ctx; if (!c) return;
      const t = c.currentTime;
      [1, 2.01, 2.74, 4.1, 5.43].forEach((m, i) => {
        const o = c.createOscillator(), g = c.createGain();
        o.type = "sine"; o.frequency.value = freq * m;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain / (i * 1.4 + 1), t + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur / (i * 0.7 + 1));
        o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur);
      });
    },
    tick(hi = false) {
      if (!this.on) return; this.wake(); const c = this.ctx; if (!c) return;
      const t = c.currentTime, o = c.createOscillator(), g = c.createGain();
      o.type = "triangle"; o.frequency.value = hi ? 1320 : 880;
      g.gain.setValueAtTime(0.06, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
      o.connect(g).connect(c.destination); o.start(t); o.stop(t + 0.08);
    },
  };
  const buzz = (p) => { if (store.get("ct.haptics", true) && navigator.vibrate) try { navigator.vibrate(p); } catch { /* ignore */ } };
  let wakeLock = null;
  const keepAwake = async () => { try { if (CODE && document.visibilityState === "visible" && !wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => { wakeLock = null; }); } } catch { /* not allowed */ } };

  /* ───────────── toasts ───────────── */
  function toast(msg, ok = false) {
    const el = document.createElement("div");
    el.className = "toast" + (ok ? " ok" : ""); el.textContent = msg;
    $("#toast").appendChild(el);
    setTimeout(() => el.remove(), ok ? 2200 : 4200);
  }

  /* ───────────── connection ───────────── */
  function connect() {
    if (!CODE) return;
    try { ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws?room=${CODE}`); }
    catch { setTimeout(connect, backoff); return; }
    ws.onopen = () => {
      wsOpen = true; everConnected = true; backoff = 600;
      if (CREATING && !V) send("create", { name: store.get("ct.name", "") });
      else send("hello");
      renderTop();
    };
    ws.onmessage = (e) => {
      if (e.data === "pong") return;
      let m; try { m = JSON.parse(e.data); } catch { return; }
      onMessage(m);
    };
    ws.onclose = () => {
      wsOpen = false; renderTop();
      if (kicked) return;
      setTimeout(connect, backoff); backoff = Math.min(backoff * 1.6, 8000);
    };
  }
  setInterval(() => { if (wsOpen) try { ws.send("ping"); } catch { /* ignore */ } }, 25000);
  function send(type, extra = {}) {
    if (!ws || !wsOpen) { toast("Still connecting. Try again in a moment."); return false; }
    ws.send(JSON.stringify({ ...extra, type, id: ID }));
    return true;
  }

  function onMessage(m) {
    switch (m.t) {
      case "state": {
        const local = Date.now();
        skew = m.now - local;
        noRoom = false;
        const was = V; V = m;
        if (CREATING) history.replaceState(null, "", `/${CODE}${TV ? "?tv" : ""}`);
        if (V.you.player || V.you.st) store.set("ct.lastRoom", { code: CODE, at: Date.now() });
        afterState(was);
        break;
      }
      case "noroom": noRoom = true; V = null; render(); break;
      case "error":
        if (/already in use/.test(m.message) && m.ref === "create") { location.replace(`/${newCode()}?new=1`); return; }
        toast(m.message);
        break;
      case "ok":
        if (m.ref === "choose") { ui.night.changing = false; ui.night.open = false; buzz(20); }
        if (m.ref === "nominate") { ui.pick = null; closeSheet(); }
        break;
      case "kicked": kicked = true; V = null; render(); break;
    }
  }

  /* ───────────── events → proclamations, sounds, buzzes ───────────── */
  function afterState(was) {
    const r = V.room, now = serverNow();
    // queue public events we haven't shown
    for (const ev of r.events) {
      if (ui.seen.has(ev.id)) continue;
      ui.seen.add(ev.id);
      if (ui.firstState && now - ev.ts > 6000) continue;
      if (now - ev.ts > 30000) continue;
      if (ev.type === "nomination") { Sound.tick(true); buzz(30); continue; }
      ui.queue.push(ev);
    }
    sess.set(`ct.seen.${CODE}`, [...ui.seen].slice(-80));
    ui.firstState = false;
    const key = `${r.phase}:${r.day}`;
    if (key !== ui.lastPhaseKey) {
      if (ui.lastPhaseKey) {
        if (r.phase === "night") { Sound.bell(130, 4, 0.25); buzz([60, 80, 60]); }
        if (r.phase === "day") Sound.bell(262, 2.6, 0.18);
      }
      ui.lastPhaseKey = key;
      ui.night = { open: false, promptId: null, targets: [], role: null, changing: false };
      if (ui.pick && ui.pick.mode !== "swap") ui.pick = null;
    }
    const me = V.me;
    if (me?.prompt && me.prompt.id !== ui.night.promptId) {
      ui.night = { open: false, promptId: me.prompt.id, targets: [], role: null, changing: false };
      if (was && was.me?.prompt?.id !== me.prompt.id) buzz([40, 60, 40]);
    }
    const newest = Math.max(0, ...(me?.info || []).filter((i) => i.kind !== "action").map((i) => i.ts));
    if (was && newest > ui.infoSeen && (was.me?.info?.length || 0) < (me?.info?.length || 0)) buzz(80);
    document.body.classList.toggle("day", r.phase === "day" || (r.phase === "over" && r.day > 0) || r.phase === "lobby");
    showNext();
    render();
  }

  function showNext() {
    if (ui.showing && Date.now() < ui.showUntil) return;
    ui.showing = ui.queue.shift() || null;
    if (!ui.showing) return;
    const ev = ui.showing;
    const dur = { dusk: 2600, dawn: 4800, execution: 4600, vote: 3200, slayer: 4200, virgin: 4600, death: 3600, revive: 3200, noexec: 3000, win: 600000 }[ev.type] || 3200;
    ui.showUntil = Date.now() + dur;
    if (ev.type === "execution" || ev.type === "death" || ev.tone === "death") { Sound.bell(98, 5, 0.3); buzz([120, 60, 120]); }
    if (ev.type === "win") Sound.bell(ev.tone === "good" ? 330 : 110, 5, 0.3);
    setTimeout(() => { if (ui.showing === ev) { ui.showing = null; showNext(); renderOverlay(); } }, dur);
  }

  /* ───────────── rich text & tokens ───────────── */
  function roleToken(name, size = 64, extraClass = "", fluid = false) {
    const r = R(name); if (!r) return "";
    const fs = Math.min(15, 104 / Math.max(6, name.length * 0.56));
    const arc = size >= 50 ? `<svg viewBox="0 0 100 100" aria-hidden="true"><text style="font-size:${fs.toFixed(1)}px"><textPath href="#tokarc" startOffset="50%" text-anchor="middle">${esc(name)}</textPath></text></svg>` : "";
    return `<span class="token ${r.team} ${extraClass}" style="${fluid ? "" : `--tk:${size}px;`}${size < 50 ? "--em:.56" : ""}" title="${esc(name)}"><span class="em" aria-hidden="true">${r.icon}</span>${arc}<span class="sr">${esc(name)}</span></span>`;
  }
  const playerChip = (pid) => { const p = byPid(pid); const n = p?.name || "someone"; return `<span class="chip"><span class="av">${esc(initials(n))}</span>${esc(n)}</span>`; };
  const roleChip = (name) => { const r = R(name); return r ? `<span class="chip role ${r.team}"><span class="em">${r.icon}</span><b>${esc(name)}</b></span>` : `<b>${esc(name)}</b>`; };
  function rich(text) {
    let h = esc(text);
    h = h.replace(/\{p:([a-z0-9]+)\}/g, (_, pid) => playerChip(pid));
    h = h.replace(/\{r:([^}]+)\}/g, (_, r) => roleChip(unesc(r)));
    h = h.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
    return h.replace(/\n/g, "<br>");
  }
  const teamWord = { townsfolk: "Townsfolk", outsider: "Outsider", minion: "Minion", demon: "Demon" };
  const teamPlural = { townsfolk: "Townsfolk", outsider: "Outsiders", minion: "Minions", demon: "Demon" };

  /* ───────────── notes (private, on this phone) ───────────── */
  const notesKey = () => `ct.notes.${CODE}.${V?.room?.gameId || "lobby"}`;
  const getNotes = () => store.get(notesKey(), {});
  const setNote = (pid, patch) => { const n = getNotes(); n[pid] = { ...(n[pid] || {}), ...patch }; store.set(notesKey(), n); };

  /* ───────────── region patching (keeps focus & scroll) ───────────── */
  function patch(el, html) {
    if (typeof el === "string") el = document.getElementById(el);
    if (!el || el._html === html) return;
    const a = document.activeElement;
    const focusId = a && el.contains(a) ? a.id : null;
    const sel = focusId && "selectionStart" in a ? [a.selectionStart, a.selectionEnd] : null;
    const scrolls = $$("[data-keep-scroll]", el).map((x) => [x.dataset.keepScroll, x.scrollTop]);
    el.innerHTML = html; el._html = html;
    for (const [k, t] of scrolls) { const x = el.querySelector(`[data-keep-scroll="${k}"]`); if (x) x.scrollTop = t; }
    if (focusId) { const f = document.getElementById(focusId); if (f) { f.focus({ preventScroll: true }); if (sel) try { f.setSelectionRange(sel[0], sel[1]); } catch { /* not text */ } } }
  }

  /* ───────────── screens ───────────── */
  let lastScreen = "";
  function screen() {
    if (!D) return "loading";
    if (!CODE) return "home";
    if (kicked) return "kicked";
    if (noRoom) return CREATING ? "loading" : "noroom";
    if (!V) return "loading";
    if (TV) return "tv";
    const y = V.you;
    if (!y.player && !y.st && !y.spectator) return "join";
    if (V.room.phase === "lobby") return "lobby";
    if (y.st) return "st";
    return "game";
  }

  function render() {
    const s = screen();
    const app = $("#app");
    if (s !== lastScreen) {
      lastScreen = s; app._html = null;
      app.className = s === "st" ? "layout-st" : s === "tv" ? "tv" : "";
      app.innerHTML = skeleton(s);
      window.scrollTo(0, 0);
    }
    switch (s) {
      case "loading": break;
      case "home": patch("page", homeHTML()); break;
      case "join": patch("page", joinHTML()); break;
      case "noroom": patch("page", noRoomHTML()); break;
      case "kicked": patch("page", `<div class="home-hero stack"><h1 class="h2">You were removed from room ${esc(CODE)}</h1><p class="lede">Ask the host if you should rejoin.</p><a class="btn ghost" href="/">Back to the start</a></div>`); break;
      case "lobby": renderTop(); patch("board", boardHTML()); patch("panel", lobbyHTML()); patch("dock", ""); break;
      case "game": renderTop(); patch("board", boardHTML()); patch("strip", stripHTML()); patch("dock", dockHTML()); break;
      case "st": renderTop(); patch("board", boardHTML()); patch("panel", stPanelHTML()); break;
      case "tv": patch("board", boardHTML()); patch("tvside", tvSideHTML()); break;
    }
    renderSheet(); renderOverlay(); startLoops();
  }

  function skeleton(s) {
    if (["loading", "home", "join", "noroom", "kicked"].includes(s)) return `<main class="page" id="page">${s === "loading" ? `<div class="home-hero"><p class="lede">${CODE ? `Finding room ${esc(CODE)}…` : "Lighting the lamps…"}</p></div>` : ""}</main>`;
    if (s === "tv") return `<div class="tv-wrap"><div id="board"></div><aside class="tv-side" id="tvside"></aside></div>`;
    const top = `<header class="topbar" id="top"></header>`;
    if (s === "lobby") return `<div class="shell">${top}<main class="main"><div id="board" style="width:100%"></div><div id="panel" class="lobby-grid"></div></main><nav id="dock"></nav></div>`;
    if (s === "st") return `<div class="shell">${top}<main class="main"><div class="st-wrap"><div id="board"></div><section class="st-panel" id="panel" data-keep-scroll="stpanel"></section></div></main></div>`;
    return `<div class="shell">${top}<main class="main"><div id="board" style="width:100%"></div><div id="strip" style="width:100%"></div></main><nav class="dock" id="dock"></nav></div>`;
  }

  /* ───────────── home / join ───────────── */
  const towerSVG = `<svg class="tower" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="27" fill="none" stroke="currentColor" stroke-width="2.5"/><circle cx="32" cy="32" r="20" fill="none" stroke="currentColor" stroke-opacity=".4"/><path d="M32 32V14M32 32l11 7" stroke="#ecd398" stroke-width="3" stroke-linecap="round"/><circle cx="32" cy="32" r="3.2" fill="currentColor"/></svg>`;
  function homeHTML() {
    const last = store.get("ct.lastRoom");
    const recent = last && Date.now() - last.at < 12 * 3600e3 ? last.code : null;
    return `<div class="home-hero centered"><svg class="hero-dial" viewBox="120 120 760 760" aria-hidden="true">${heroDial()}</svg>
      <h1 class="h1">Blood on the Clocktower</h1>
      <p class="lede">A Demon is hiding in your town. Bluff, scheme and vote someone to their death. For 5 to 15 people in the same room, each on their own phone.</p></div>
      <div class="stack">
        <label class="field"><span>Your name</span><input class="input" id="homeName" maxlength="20" autocomplete="nickname" placeholder="What should the town call you?" value="${esc(store.get("ct.name", ""))}"></label>
        <div class="home-actions">
          <button class="btn primary block" data-a="createRoom">Start a new game</button>
          <div class="divider">or join one</div>
          <div class="row"><input class="input code grow" id="homeCode" maxlength="4" inputmode="text" autocapitalize="characters" autocomplete="off" placeholder="CODE" aria-label="Room code"><button class="btn ghost" data-a="joinCode" style="min-height:52px">Join</button></div>
          ${recent ? `<button class="btn quiet" data-a="goto" data-code="${recent}">Rejoin room ${recent}</button>` : ""}
        </div>
        <button class="btn quiet" data-a="sheet" data-type="almanac" data-tab="rules">New here? Learn how to play</button>
      </div>
      <p class="foot">Put the game on a TV for everyone: open any room link and add <b>?tv</b> to the end.</p>`;
  }
  function joinHTML() {
    const r = V.room, inGame = r.phase !== "lobby";
    return `<div class="home-hero">${towerSVG}
      <p class="muted">You're joining</p><h1 class="biglink" style="text-align:left">${esc(CODE)}</h1>
      <p class="lede">${inGame ? `A game of ${esc(D.scripts[r.script].name)} is underway. Watch now and you'll get a seat when the next game starts.` : `${esc(r.hostName || "The host")} is gathering the town. ${plural(r.players.length, "player")} so far.`}</p></div>
      <div class="stack">
        <label class="field"><span>Your name</span><input class="input" id="joinName" maxlength="20" autocomplete="nickname" placeholder="What should the town call you?" value="${esc(store.get("ct.name", ""))}"></label>
        ${inGame ? `<button class="btn primary block" data-a="join" data-spectate="1">Watch the game</button>`
        : `<button class="btn primary block" data-a="join">Take a seat</button><button class="btn ghost block" data-a="join" data-spectate="1">Just watch</button>`}
        <a class="btn quiet" href="/">Back</a>
      </div>`;
  }
  function noRoomHTML() {
    return `<div class="home-hero stack">${towerSVG}<h1 class="h2">There's no game at ${esc(CODE)}</h1>
      <p class="lede">Check the code with your host, or open this room yourself.</p></div>
      <div class="stack"><label class="field"><span>Your name</span><input class="input" id="homeName" maxlength="20" value="${esc(store.get("ct.name", ""))}" placeholder="Your name"></label>
      <button class="btn primary block" data-a="openThis">Open room ${esc(CODE)}</button><a class="btn ghost block" href="/">Back to the start</a></div>`;
  }

  /* ───────────── top bar ───────────── */
  function phaseLabel() {
    const r = V?.room; if (!r) return "";
    if (r.phase === "lobby") return "Lobby";
    if (r.phase === "night") return `Night ${r.day}`;
    if (r.phase === "day") return `Day ${r.day}`;
    return "Game over";
  }
  function renderTop() {
    const el = document.getElementById("top"); if (!el || !V) return;
    const r = V.room;
    const unread = V.st ? (V.st.inbox || []).length : 0;
    patch(el, `<button class="roomcode" data-a="sheet" data-type="invite" aria-label="Room ${esc(CODE)}, invite players">${esc(CODE)}</button>
      <div class="grow" style="min-width:0"><div class="phase-name">${esc(phaseLabel())}</div>${!wsOpen && everConnected ? `<div class="conn">Reconnecting…</div>` : `<div class="sub">${esc(D.scripts[r.script]?.name || "")}</div>`}</div>
      <button class="iconbtn" data-a="sheet" data-type="almanac" aria-label="Characters and rules">📖</button>
      <button class="iconbtn" data-a="sheet" data-type="menu" aria-label="Menu">☰${unread ? `<span class="badge">${unread}</span>` : ""}</button>`);
  }

  /* ───────────── the town square ───────────── */
  function seatPos(i, n) { const a = (i / n) * Math.PI * 2 - Math.PI / 2; return [Math.cos(a), Math.sin(a)]; }
  function boardHTML() {
    const r = V.room, ps = r.players, n = Math.max(ps.length, 1);
    const st = V.st, me = V.me, notes = getNotes();
    const nom = r.nomination && r.nomination.state !== "done" ? r.nomination : null;
    const voting = nom?.state === "voting" ? nom.vote : null;
    const reveal = r.phase === "over" && r.reveal;
    const big = !!st || TV;
    const ts = `min(${big ? 104 : n <= 6 ? 76 : 68}px, calc(100cqw * ${(1.34 / n).toFixed(3)}))`;
    const pick = ui.pick;
    const seats = ps.map((p, i) => {
      const [x, y] = seatPos(i, n);
      const cls = ["seat"];
      if (p.me) cls.push("me");
      if (!p.alive) cls.push("dead");
      if (!p.online && r.phase !== "over") cls.push("offline");
      if (nom && nom.to === p.pid) cls.push("nominee");
      if (r.block === p.pid && r.phase === "day") cls.push("onblock");
      if (voting && voting.hands[p.pid]) cls.push("voted");
      let pickable = false;
      if (pick) { pickable = pickOk(pick, p); cls.push(pickable ? "pickable" : "unpickable"); if ((pick.picked || []).includes(p.pid)) cls.push("picked"); }
      if (ui.swap === p.pid) cls.push("swapsel");
      let inner = "";
      const stp = st?.players.find((q) => q.pid === p.pid);
      const rv = reveal ? r.reveal.players.find((q) => q.pid === p.pid) : null;
      const shownRole = stp?.role || rv?.role;
      if (shownRole) {
        inner = roleToken(shownRole, n <= 9 ? 60 : 40, "", true);
        const bel = stp?.believed || rv?.believed;
        if (bel) inner += `<span class="believed">${roleToken(bel, 30, "", true)}</span>`;
      } else inner = esc(initials(p.name));
      if (!p.alive) inner += `<span class="shroud"></span>`;
      if (!p.alive && p.ghost && r.phase !== "lobby") inner += `<span class="ghost" title="Has a ghost vote"></span>`;
      const marks = [];
      if (r.phase === "day" && r.block === p.pid) marks.push(`<span class="mk block" title="About to die">${r.highVotes}</span>`);
      if ((r.phase === "night") && p.alive && p.ready && (st || TV || !me)) marks.push(`<span class="mk ready" title="Ready">✓</span>`);
      if (p.host && r.phase === "lobby") marks.push(`<span class="mk" title="Host">★</span>`);
      if (marks.length) inner += `<span class="marks">${marks.join("")}</span>`;
      const nt = !st && !reveal ? notes[p.pid] : null;
      if (nt && (nt.role || nt.side)) inner += `<span class="note ${nt.side || ""}">${nt.role && R(nt.role) ? R(nt.role).icon : nt.side === "evil" ? "?" : nt.side === "good" ? "✓" : ""}</span>`;
      if (voting && voting.hands[p.pid]) inner += `<span class="hand" aria-label="Hand raised">✋</span>`;
      let toks = "";
      if (stp) {
        const t = [];
        if (stp.poisoned) t.push(`<span class="rt poison">Poisoned</span>`);
        if (stp.drunkMark) t.push(`<span class="rt drunk">Drunk</span>`);
        if (stp.redHerring) t.push(`<span class="rt">Red herring</span>`);
        if (stp.cursed) t.push(`<span class="rt evil">Cursed</span>`);
        const masterOf = st.players.find((q) => q.master === p.pid);
        if (masterOf) t.push(`<span class="rt">Master</span>`);
        if (stp.evil !== ["minion", "demon"].includes(R(stp.role)?.team)) t.push(`<span class="rt ${stp.evil ? "evil" : "safe"}">${stp.evil ? "Evil" : "Good"}</span>`);
        for (const k of stp.tokens) t.push(`<span class="rt">${esc(k)}</span>`);
        if (r.phase === "night" && stp.prompt) t.push(`<span class="rt ${stp.choice ? "safe" : ""}">${stp.choice ? "Chosen" : "Choosing"}</span>`);
        if (t.length) toks = `<span class="tokens">${t.join("")}</span>`;
      }
      const label = `${p.name}${p.me ? " (you)" : ""}${!p.alive ? ", dead" : ""}${shownRole ? `, ${shownRole}` : ""}`;
      return `<button class="${cls.join(" ")}" style="--x:${x.toFixed(4)};--y:${y.toFixed(4)};--ts:${ts}" data-a="seat" data-pid="${p.pid}" aria-label="${esc(label)}"${pick && !pickable ? " aria-disabled=\"true\"" : ""}><span class="disc">${inner}</span><span class="nm">${esc(p.me ? "You" : p.name)}</span>${toks}</button>`;
    }).join("");

    // dial
    const numerals = ["XII", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI"];
    let dial = `<circle class="rim" cx="500" cy="500" r="492" stroke-width="2"/><circle class="rim" cx="500" cy="500" r="470" stroke-width="1"/>`;
    dial += dialFace();
    const nomineeIdx = nom ? ps.findIndex((p) => p.pid === nom.to) : -1;
    const minuteAngle = nomineeIdx >= 0 ? (nomineeIdx / n) * 360 : 0;
    const hourAngle = ((r.day || 0) % 12) * 30;
    dial += `<g transform="rotate(${hourAngle} 500 500)">${HOUR_HAND}</g>`;
    dial += `<g id="minuteHand" transform="rotate(${minuteAngle} 500 500)">${MIN_HAND}</g>`;
    dial += `<circle class="hub" cx="500" cy="500" r="16"/>`;
    return `<div class="square${voting ? " voting" : ""}" style="container-type:inline-size">
      <svg class="dial" viewBox="0 0 1000 1000" aria-hidden="true">${dial}</svg>
      <div class="center-read" id="centerRead">${centerHTML()}</div>${seats}</div>`;
  }

  const HOUR_HAND = `<path class="hand-hour" d="M492 500 L496 360 L500 338 L504 360 L508 500 Z"/>`;
  const MIN_HAND = `<path class="hand-min" d="M494 520 L497 182 L500 142 L503 182 L506 520 Z"/><circle cx="500" cy="200" r="9" fill="none" stroke="var(--brass-hi)" stroke-width="3"/>`;
  function dialFace() {
    const numerals = ["XII", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI"];
    let d = `<circle class="face" cx="500" cy="500" r="282"/>`;
    for (let k = 0; k < 60; k++) { const a = (k / 60) * Math.PI * 2, r1 = k % 5 ? 270 : 260; d += `<line class="tick" x1="${(500 + Math.sin(a) * r1).toFixed(1)}" y1="${(500 - Math.cos(a) * r1).toFixed(1)}" x2="${(500 + Math.sin(a) * 278).toFixed(1)}" y2="${(500 - Math.cos(a) * 278).toFixed(1)}" stroke-width="${k % 5 ? 1.5 : 3}"/>`; }
    numerals.forEach((t, k) => { const a = (k / 12) * Math.PI * 2; d += `<text class="numeral" x="${(500 + Math.sin(a) * 222).toFixed(1)}" y="${(500 - Math.cos(a) * 222).toFixed(1)}">${t}</text>`; });
    return d;
  }
  function heroDial() {
    const st = (x, css) => x.replace(/class="(face|numeral|tick)"/g, (m, c) => `${m} style="${css[c]}"`);
    const face = st(dialFace(), { face: "fill:url(#faceGrad);stroke:var(--brass);stroke-opacity:.6;stroke-width:3", numeral: "fill:var(--brass);font-family:var(--display);font-size:38px;text-anchor:middle;dominant-baseline:central", tick: "stroke:var(--brass);stroke-opacity:.55" });
    return `<circle cx="500" cy="500" r="372" fill="none" stroke="var(--brass)" stroke-opacity=".3" stroke-width="3"/><circle cx="500" cy="500" r="352" fill="none" stroke="var(--brass)" stroke-opacity=".15"/>${face}`
      + HOUR_HAND.replace('class="hand-hour"', 'class="hand-hour" style="fill:var(--brass-lo)"') + MIN_HAND.replace('class="hand-min"', 'class="hand-min" style="fill:var(--brass-hi)"')
      + `<circle cx="500" cy="500" r="16" style="fill:var(--brass)"/><path d="M500 128 C 510 146 516 154 516 162 A 16 16 0 0 1 484 162 C 484 154 490 146 500 128 Z" style="fill:var(--crimson)"/>`;
  }
  function centerHTML() {
    const r = V.room;
    const nom = r.nomination && r.nomination.state === "voting" ? r.nomination : null;
    if (nom) {
      const now = serverNow(), v = nom.vote;
      if (now < v.startAt) return `<div class="sub">Voting on ${esc(nameOf(nom.to))}</div><div class="big">${Math.ceil((v.startAt - now) / 1000)}</div><div class="sub">Hands up now</div>`;
      const yes = Object.keys(v.hands).length;
      return `<div class="sub">For ${esc(nameOf(nom.to))}</div><div class="big">${yes}</div><div class="sub">${r.needed} to execute${r.highVotes ? `, ${r.highVotes + 1} to beat` : ""}</div>`;
    }
    if (r.phase === "lobby") { const n = r.players.length; return `<div class="ph">${n} seated</div><div class="sub">${n < 5 ? `${5 - n} more to start` : n > 15 ? "Too many players" : "Ready to deal"}</div>`; }
    if (r.phase === "night") {
      const nr = r.nightReady;
      return `<div class="ph">Night ${r.day}</div><div class="sub">${nr ? nr.raven ? "Dawn is close…" : nr.dawn ? "Dawn breaks…" : `${nr.ready} of ${nr.total} ready` : ""}</div>`;
    }
    if (r.phase === "day") {
      const t = r.timer;
      let sub = `${r.alive} alive, ${r.needed} to execute`;
      if (t?.end) { const left = t.end - serverNow(); sub = left > 0 ? fmtTime(left) : "Time's up"; return `<div class="ph">Day ${r.day}</div><div class="sub ${left <= 0 ? "alarm" : ""}">${sub}</div>`; }
      if (t?.left != null) sub = `${fmtTime(t.left)} paused`;
      return `<div class="ph">Day ${r.day}</div><div class="sub">${sub}</div>`;
    }
    if (r.phase === "over") return `<div class="ph">Game over</div><div class="sub">Every character revealed</div>`;
    return "";
  }

  function pickOk(pick, p) {
    const me = V.me;
    if (pick.mode === "nominate") return p.alive && !(V.room.nominations || []).some((x) => x.to === p.pid);
    if (pick.mode === "slayer") return p.alive && p.pid !== me?.pid;
    if (pick.mode === "swap") return true;
    return true;
  }

  /* ───────────── loops: timers & the vote sweep ───────────── */
  let raf = 0, ticker = 0, lastTickIdx = -1;
  function startLoops() {
    if (!ticker) ticker = setInterval(() => {
      const el = document.getElementById("centerRead");
      if (el && V?.room) { const h = centerHTML(); if (el._h !== h) { el.innerHTML = h; el._h = h; } }
      if (ui.showing && Date.now() > ui.showUntil) { ui.showing = null; showNext(); renderOverlay(); }
    }, 250);
    const voting = V?.room?.nomination?.state === "voting";
    if (voting && !raf) raf = requestAnimationFrame(voteFrame);
  }
  function voteFrame() {
    raf = 0;
    const r = V?.room, nom = r?.nomination;
    if (!nom || nom.state !== "voting") { lastTickIdx = -1; return; }
    const v = nom.vote, ps = r.players, N = ps.length, now = serverNow();
    const ni = ps.findIndex((p) => p.pid === nom.to);
    const prog = Math.max(0, Math.min(v.order.length, (now - v.startAt) / v.stepMs));
    const hand = document.getElementById("minuteHand");
    if (hand) hand.setAttribute("transform", `rotate(${((ni + prog) / N) * 360} 500 500)`);
    const idx = Math.floor(prog) - 1;
    if (idx !== lastTickIdx && idx >= 0) { lastTickIdx = idx; Sound.tick(!!v.hands[v.order[idx]]); if (v.order[idx] === V.me?.pid) buzz(35); }
    v.order.forEach((pid, k) => {
      const el = document.querySelector(`.seat[data-pid="${pid}"]`);
      if (el) el.classList.toggle("locked", now >= v.startAt + (k + 1) * v.stepMs);
    });
    const myBtn = document.getElementById("raiseBtn");
    if (myBtn && V.me) {
      const k = v.order.indexOf(V.me.pid);
      const locked = now >= v.startAt + (k + 1) * v.stepMs;
      if (locked && !myBtn.disabled) { myBtn.disabled = true; myBtn.textContent = v.hands[V.me.pid] ? "Your vote is in" : "The hand has passed you"; }
    }
    raf = requestAnimationFrame(voteFrame);
  }

  /* ───────────── lobby ───────────── */
  function lobbyHTML() {
    const r = V.room, y = V.you, n = r.players.length, s = r.settings;
    const counts = D.counts[Math.max(5, Math.min(15, n))];
    const sc = D.scripts[s.script];
    const countsHTML = (bag) => {
      const have = { townsfolk: 0, outsider: 0, minion: 0, demon: 0 };
      (bag || []).forEach((x) => { const t = R(x)?.team; if (t) have[t]++; });
      return `<div class="counts">${D.teams.map((t, i) => `<div class="${t} ${bag && bag.length && have[t] !== counts[i] ? "off" : ""}"><b>${bag && bag.length ? have[t] : counts[i]}</b><span>${teamPlural[t]}</span></div>`).join("")}</div>`;
    };
    const status = n < 5 ? `Waiting for ${plural(5 - n, "more player")}. You need at least 5.` : n > 15 ? "Too many players: 15 is the most." : r.mode === "storyteller" && s.bag.length && s.bag.length !== n ? `Choose exactly ${n} characters (${s.bag.length} picked), or switch back to random.` : "Everyone's here? Deal the characters.";
    const canStart = n >= 5 && n <= 15 && !(r.mode === "storyteller" && s.bag.length && s.bag.length !== n);
    if (!y.host) {
      return `<div class="stack-lg" style="margin-top:14px">
        <div class="card lit stack"><div class="h3">${esc(r.hostName)} will deal the characters</div>
          <p class="muted" style="margin:0">${esc(sc.name)} with ${r.mode === "auto" ? "the app as Storyteller, so everyone plays" : `${esc(r.hostName)} as Storyteller`}.${n >= 5 ? ` With ${n} players there will be:` : ""}</p>
          ${n >= 5 ? countsHTML(null) : ""}
          ${s.bagCount ? `<p class="small muted" style="margin:0">The Storyteller has hand-picked the characters.</p>` : ""}</div>
        <div class="row wrap"><button class="btn ghost grow" data-a="sheet" data-type="almanac" data-tab="chars">Learn the characters</button><button class="btn ghost grow" data-a="sheet" data-type="almanac" data-tab="rules">How to play</button></div>
        <p class="small faint center">Seats run clockwise from the top. Tell the host if yours doesn't match where you're sitting.</p>
        <button class="btn quiet block" data-a="leave">Leave this room</button></div>`;
    }
    const opt = (key, val, label, cur) => `<button aria-pressed="${cur === val}" data-a="setting" data-key="${key}" data-val="${val}">${label}</button>`;
    const bagMode = s.bag.length ? "pick" : "random";
    let bagHTML = "";
    if (r.mode === "storyteller" && ui.bagOpen) {
      bagHTML = D.teams.map((t) => `<div class="team-h ${t}"><span class="h3">${teamPlural[t]}</span></div><div class="rolegrid">${sc.roles.filter((x) => R(x).team === t).map((x) => `<button class="rolepick" aria-pressed="${s.bag.includes(x)}" data-a="bagToggle" data-role="${esc(x)}">${roleToken(x, 46)}${esc(x)}</button>`).join("")}</div>`).join("");
    }
    return `<div class="stack-lg" style="margin-top:14px">
      <div class="card lit row"><div class="grow"><div class="h4">Invite the town</div><div class="small muted">Share the code <b style="color:var(--brass-hi);letter-spacing:.12em">${esc(CODE)}</b> or show the QR code.</div></div><button class="btn primary small" data-a="sheet" data-type="invite">Invite</button></div>

      <section class="stack"><div class="h3">Who runs the game?</div>
        <div class="choice">
          <button aria-pressed="${r.mode === "auto"}" data-a="mode" data-mode="auto"><span class="ico">⚙️</span><span><span class="t">The app</span><span class="d">Everyone plays, including you. The app is the Storyteller: it deals, wakes, kills and keeps every secret. Trouble Brewing only.</span></span></button>
          <button aria-pressed="${r.mode === "storyteller"}" data-a="mode" data-mode="storyteller"><span class="ico">📕</span><span><span class="t">Me, as Storyteller</span><span class="d">You sit out and see everything: the Grimoire, every night choice and suggested information to send. Any script.</span></span></button>
        </div></section>

      <section class="stack"><div class="h3">Script</div>
        <div class="choice">${Object.values(D.scripts).map((x) => `<button aria-pressed="${s.script === x.id}" data-a="setting" data-key="script" data-val="${x.id}" ${r.mode === "auto" && !x.auto ? "disabled" : ""}><span class="ico">${x.id === "tb" ? "🍺" : x.id === "bmr" ? "🌙" : "🌸"}</span><span><span class="t">${esc(x.name)}</span><span class="d">${esc(x.level)}. ${esc(x.blurb)}${r.mode === "auto" && !x.auto ? " Needs a human Storyteller." : ""}</span></span></button>`).join("")}</div></section>

      <section class="stack"><div class="h3">Characters</div>
        ${r.mode === "storyteller" ? `<div class="seg">${["random", "pick"].map((m) => `<button aria-pressed="${(ui.bagOpen ? "pick" : bagMode) === m}" data-a="bagMode" data-val="${m}">${m === "random" ? "Deal at random" : "I'll choose them"}</button>`).join("")}</div>` : ""}
        ${n >= 5 && n <= 15 ? `<p class="small muted" style="margin:0">${n} players need:</p>${countsHTML(r.mode === "storyteller" && s.bag.length ? s.bag : null)}` : `<p class="small muted" style="margin:0">The mix of characters depends on how many play (5 to 15).</p>`}
        ${s.script === "tb" && !s.bag.length ? `<p class="small faint" style="margin:0">A Baron adds two Outsiders when dealt.</p>` : ""}
        ${bagHTML}
      </section>

      <section class="stack"><div class="h3">Seats</div>
        <p class="small muted" style="margin:0">Seats run clockwise from the top. Make them match where people are actually sitting, because neighbours matter. Tap one player, then another, to swap them.</p>
        <button class="btn ghost small" data-a="shuffleSeats">Shuffle seats</button></section>

      <section class="stack"><div class="h3">House rules</div>
        <div><div class="small muted" style="margin-bottom:6px">Day timer</div><div class="seg">${[0, 3, 5, 8, 12].map((m) => opt("dayTimer", m, m ? `${m} min` : "Off", s.dayTimer)).join("")}</div></div>
        <div><div class="small muted" style="margin-bottom:6px">Vote speed (how fast the clock hand sweeps)</div><div class="seg">${opt("voteSpeed", "fast", "Fast", s.voteSpeed)}${opt("voteSpeed", "normal", "Normal", s.voteSpeed)}${opt("voteSpeed", "slow", "Slow", s.voteSpeed)}</div></div>
        ${r.mode === "auto" ? `<div><div class="small muted" style="margin-bottom:6px">Night time limit (picks at random for anyone too slow)</div><div class="seg">${[0, 60, 90, 150].map((x) => opt("nightTimer", x, x ? `${x}s` : "None", s.nightTimer)).join("")}</div></div>` : ""}
        <label class="switch"><input type="checkbox" data-in="revealOnDeath" ${s.revealOnDeath ? "checked" : ""}><span><b>Reveal characters on execution</b><br><span class="small muted">Off is the real rule. Turn on for a gentler first game.</span></span></label>
      </section>

      <div class="dealbar"><p>${esc(status)}</p><button class="btn primary" data-a="start" ${canStart ? "" : "disabled"}>Deal characters</button></div>
    </div>`;
  }

  /* ───────────── day strip (players) ───────────── */
  function stripHTML() {
    const r = V.room, me = V.me, y = V.you;
    if (r.phase === "over") {
      return `<div class="strip"><div class="over-banner ${r.winner}"><div class="title">${r.winner === "good" ? "Good wins" : "Evil wins"}</div><p class="lede" style="margin-top:8px">${esc(r.winReason)}</p></div>
        <div class="actions"><button class="btn primary" data-a="sheet" data-type="story">Read the story of the game</button>${me ? `<button class="btn ghost" data-a="sheet" data-type="character">My character</button>` : ""}${y.host ? `<button class="btn ghost" data-a="toLobby">New game, same seats</button>` : ""}</div></div>`;
    }
    if (r.phase === "night") {
      return `<div class="strip"><div class="say">The town sleeps.</div><p class="small muted" style="margin:6px 0 0">${y.spectator ? "Players are making their night choices." : "Keep your eyes on your own phone."}</p></div>`;
    }
    const nom = r.nomination;
    const live = nom && nom.state !== "done" ? nom : null;
    const pick = ui.pick;
    if (pick && (pick.mode === "nominate" || pick.mode === "slayer")) {
      return `<div class="strip"><div class="say">${pick.mode === "nominate" ? "Tap the player you want to nominate." : "Tap the player you want to shoot."}</div><div class="actions"><button class="btn ghost" data-a="cancelPick">Cancel</button></div></div>`;
    }
    if (r.pending) return `<div class="strip"><div class="say">The Storyteller is deciding what happens…</div></div>`;
    if (live && live.state === "pending") {
      const canStart = y.host || me?.pid === live.by;
      return `<div class="strip"><div class="say">${playerChip(live.by)} nominates ${playerChip(live.to)}.</div>
        <p class="small muted" style="margin:8px 0 0">${esc(nameOf(live.by))} makes the case, then ${esc(nameOf(live.to))} defends. Then everyone votes.</p>
        <div class="actions">${canStart ? `<button class="btn primary" data-a="startVote">Start the vote</button>` : `<span class="small faint">Waiting for ${esc(nameOf(live.by))} or the host to start the vote.</span>`}${y.host ? `<button class="btn ghost small" data-a="cancelNom">Withdraw</button>` : ""}</div></div>`;
    }
    if (live && live.state === "voting") {
      const v = live.vote, mine = me && v.hands[me.pid];
      const eligible = me && v.eligible.includes(me.pid);
      const k = me ? v.order.indexOf(me.pid) : -1;
      const locked = k >= 0 && serverNow() >= v.startAt + (k + 1) * v.stepMs;
      const ghostNote = me && !me.alive ? (eligible ? " You're dead: this spends your only ghost vote." : " Your ghost vote is spent.") : "";
      return `<div class="strip"><div class="say">Execute ${esc(nameOf(live.to))}?</div>
        <p class="small muted" style="margin:6px 0 0">Raise your hand before the clock hand reaches you.${ghostNote}</p>
        ${me ? `<div class="votebar" style="margin-top:12px"><button id="raiseBtn" class="btn raise ${mine ? "up" : "ghost"}" data-a="hand" data-up="${mine ? 0 : 1}" ${!eligible || locked ? "disabled" : ""}>${!eligible ? "You can't vote" : locked ? (mine ? "Your vote is in" : "The hand has passed you") : mine ? "✋ Hand raised. Tap to lower" : "Raise my hand"}</button></div>` : ""}</div>`;
    }
    // open day
    const res = nom && nom.state === "done" ? nom.result : null;
    let say = "Talk it out. When you're ready, nominate someone.";
    if (r.block) say = `${playerChip(r.block)} is about to die with ${r.highVotes} votes. Nominate someone else to save them, or end the day.`;
    else if (res && res.outcome === "tie") say = `It's a tie at ${res.count}. Nobody is about to die yet.`;
    const acts = [];
    if (me?.canNominate) acts.push(`<button class="btn primary" data-a="pickNominate">Nominate</button>`);
    if (y.host) acts.push(`<button class="btn ${r.block ? "blood" : "ghost"}" data-a="endDay">${r.block ? `End the day: execute ${esc(nameOf(r.block))}` : "End the day"}</button>`);
    return `<div class="strip"><div class="say">${say}</div>${acts.length ? `<div class="actions">${acts.join("")}</div>` : ""}</div>`;
  }

  function dockHTML() {
    const me = V.me, r = V.room;
    const unread = (me?.info || []).some((i) => i.ts > ui.infoSeen && i.kind !== "action");
    const items = [];
    if (me) {
      items.push(`<button data-a="sheet" data-type="character"><span class="ico">🎭</span>Character</button>`);
      items.push(`<button data-a="sheet" data-type="notebook" class="${unread ? "hot" : ""}"><span class="ico">📜</span>Notebook${unread ? `<span class="badge"></span>` : ""}</button>`);
    }
    items.push(`<button data-a="sheet" data-type="town"><span class="ico">🏘️</span>Town</button>`);
    if (me && r.phase === "day") items.push(`<button data-a="sheet" data-type="abilities"><span class="ico">🏹</span>Abilities</button>`);
    items.push(`<button data-a="sheet" data-type="log"><span class="ico">🕯️</span>Log</button>`);
    return items.join("");
  }

  /* ───────────── overlays: night, proclamations, prompts ───────────── */
  function renderOverlay() {
    const el = document.getElementById("overlay");
    const html = overlayHTML();
    el.classList.toggle("hidden", !html);
    patch(el, html);
  }
  function overlayHTML() {
    if (!V || !D) return "";
    const ev = ui.showing;
    if (ev) {
      const tone = ev.tone || (ev.type === "dusk" ? "night" : "day");
      const names = (ev.pids || []);
      return `<div class="ov proclaim ${tone}" data-a="dismiss"><div class="inner">
        ${ev.type === "dusk" ? `<div class="moon"></div>` : ""}
        <div class="title">${esc(ev.title)}</div>${ev.text ? `<div class="rule"></div><div class="msg">${esc(ev.text)}</div>` : ""}
        ${ev.type === "dawn" && V.me && (V.me.info || []).some((i) => i.ts > ui.infoSeen && i.kind !== "action") ? `<p class="tapnote">You have new information in your notebook.</p>` : ""}
        ${ev.type === "win" ? `<p class="tapnote">Tap to see who was who.</p>` : `<p class="tapnote">Tap to continue</p>`}</div></div>`;
    }
    const r = V.room, me = V.me, y = V.you;
    if (TV || y.st) return "";
    // A Storyteller request can arrive any time.
    if (me?.prompt && me.prompt.kind === "request" && (!me.choice || ui.night.changing)) return promptHTML(me, true);
    if (r.phase !== "night") return "";
    const nr = r.nightReady || { ready: 0, total: 0 };
    const foot = `<div class="nightfoot">${me ? `<button class="btn quiet small" data-a="sheet" data-type="character">My character</button><button class="btn quiet small" data-a="sheet" data-type="notebook">Notebook</button>` : ""}${y.host && r.mode === "auto" ? `<button class="btn quiet small" data-a="confirm" data-what="forceDawn">Host: wake the town</button>` : ""}</div>`;
    const progress = `<p class="progress">${nr.raven ? "Waiting for one last choice…" : nr.dawn ? "Dawn is breaking…" : `${nr.ready} of ${nr.total} ready`}</p>${foot}`;
    if (!me) return `<div class="ov night"><div class="inner"><div class="moon"></div><div class="title">Night ${r.day}</div><div class="msg">The town sleeps. Players are choosing in secret.</div>${progress}</div></div>`;
    if (!me.alive && me.prompt?.kind !== "raven") return `<div class="ov night"><div class="inner"><div class="moon" style="filter:grayscale(1)"></div><div class="title">Night ${r.day}</div><div class="msg">You are dead, but your spirit lingers. Keep your eyes closed until dawn.</div>${progress}</div></div>`;
    if (me.prompt && (!me.choice || ui.night.changing)) {
      if (!ui.night.open) return `<div class="ov night"><div class="inner"><div class="moon"></div><div class="title">Night ${r.day}</div><div class="msg">Close your eyes, then open your night card when nobody's looking.</div><button class="btn primary open" data-a="openNight">Open my night card</button>${progress}</div></div>`;
      return promptHTML(me, false);
    }
    return `<div class="ov night"><div class="inner"><div class="moon"></div><div class="title">Eyes closed</div><div class="msg">Your choice is locked in. Wait for dawn.</div>${me.prompt && !(r.nightReady?.dawn) ? `<button class="btn quiet" data-a="changeNight" style="margin-top:18px">Change my choice</button>` : ""}${progress}</div></div>`;
  }

  function promptHTML(me, isRequest) {
    const pr = me.prompt, s = pr.spec, r = V.room;
    const sel = ui.night.targets, role = ui.night.role;
    const isDecoy = pr.kind === "decoy", isRaven = pr.kind === "raven";
    const head = isRaven ? `<div class="title" style="font-size:2.4rem">You were killed</div><div class="msg">As the Ravenkeeper, choose one player and learn their character.</div>`
      : isRequest ? `<div class="title" style="font-size:2.2rem">The Storyteller asks</div><div class="msg">${esc(s.prompt)}</div>`
      : `<div class="title" style="font-size:2.2rem">${esc(s.prompt)}</div>${pr.role && R(pr.role) ? `<div class="ability"><b style="color:var(--brass-hi)">${esc(pr.role)}.</b> ${esc(R(pr.role).ability)}</div>` : ""}`;
    const list = r.players.map((p) => {
      let ok = true;
      if (p.pid === me.pid && !s.self) ok = false;
      if (s.target === "alive" && !p.alive) ok = false;
      if (s.target === "dead" && p.alive) ok = false;
      return `<button class="pickbtn ${p.alive ? "" : "dead"}" aria-pressed="${sel.includes(p.pid)}" data-a="nightPick" data-pid="${p.pid}" ${ok ? "" : "disabled"}><span class="av">${esc(initials(p.name))}</span><span>${esc(p.me ? "Yourself" : p.name)}${p.alive ? "" : "<small>dead</small>"}</span></button>`;
    }).join("");
    let chars = "";
    if (s.char) {
      const sc = scriptDef().roles.filter((x) => s.char !== "good" || ["townsfolk", "outsider"].includes(R(x).team));
      chars = `<div class="h4" style="margin-top:18px;text-align:left">Choose a character</div><div class="rolegrid" style="margin-top:8px">${sc.map((x) => `<button class="rolepick" aria-pressed="${role === x}" data-a="nightRole" data-role="${esc(x)}">${roleToken(x, 46)}${esc(x)}</button>`).join("")}</div>`;
    }
    const valid = sel.length >= s.min && sel.length <= s.max && (!s.char || role);
    const needPlayers = s.max > 0;
    return `<div class="ov night" style="justify-content:flex-start"><div class="inner">
      ${head}
      ${needPlayers ? `<div class="pickgrid">${list}</div>` : ""}${chars}
      <div class="stack" style="margin-top:20px">
        <button class="btn primary block" data-a="nightConfirm" ${valid ? "" : "disabled"}>${needPlayers ? (sel.length ? `Choose ${esc(listNames(sel.map(nameOf)))}${role ? ` as ${esc(role)}` : ""}` : s.min === 0 && !s.char ? "Choose nobody" : `Pick ${s.min === s.max ? s.min : `${s.min} to ${s.max}`}`) : role ? `Choose ${esc(role)}` : "Pick a character"}</button>
        ${s.optional ? `<button class="btn ghost block" data-a="nightSkip">${isDecoy ? "I'm not sure yet" : "Don't use it now"}</button>` : ""}
        ${!isRequest ? `<button class="btn quiet" data-a="hideNight">Hide my card</button>` : ""}
        ${!isRequest && !isRaven ? `<button class="btn quiet small" data-a="sheet" data-type="character">My character</button>` : ""}
      </div></div></div>`;
  }

  /* ───────────── sheets ───────────── */
  function openSheet(s) { ui.sheet = s; renderSheet(); }
  function closeSheet() { if (ui.sheet?.type === "notebook") markInfoSeen(); ui.sheet = null; renderSheet(); }
  function markInfoSeen() { const m = Math.max(ui.infoSeen, ...(V?.me?.info || []).map((i) => i.ts)); ui.infoSeen = m; store.set(`ct.infoSeen.${CODE}`, m); }
  function renderSheet() {
    const el = document.getElementById("sheet");
    if (!ui.sheet || !D) { el.classList.add("hidden"); patch(el, ""); return; }
    if (ui.holding) return;
    const body = sheetBody(ui.sheet);
    if (!body) { el.classList.add("hidden"); patch(el, ""); return; }
    el.classList.remove("hidden");
    patch(el, `<div class="scrim" data-a="closeSheet"></div><div class="sheet ${ui.sheet.wide ? "wide" : ""}" role="dialog" aria-modal="true" data-keep-scroll="sheet"><div class="grab"></div>${body}</div>`);
  }
  const sheetHead = (title, sub = "") => `<div class="head"><div class="grow"><h2 class="h2">${title}</h2>${sub ? `<div class="small muted" style="margin-top:4px">${sub}</div>` : ""}</div><button class="iconbtn x" data-a="closeSheet" aria-label="Close">✕</button></div>`;

  function sheetBody(s) {
    const r = V?.room, me = V?.me;
    switch (s.type) {
      case "almanac": return almanacHTML(s);
      case "invite": return inviteHTML();
      case "menu": return menuHTML();
      case "character": return me ? characterHTML() : "";
      case "notebook": return me ? notebookHTML() : "";
      case "town": return townHTML();
      case "log": return logHTML();
      case "story": return storyHTML();
      case "abilities": return abilitiesHTML();
      case "player": return V.you.st ? stPlayerHTML(s.pid) : r.phase === "lobby" ? lobbyPlayerHTML(s.pid) : notePlayerHTML(s.pid);
      case "confirm": return `${sheetHead(esc(s.title))}<p class="lede">${esc(s.text)}</p><div class="stack"><button class="btn ${s.danger ? "blood" : "primary"} block" data-a="confirmYes">${esc(s.yes)}</button><button class="btn ghost block" data-a="closeSheet">Cancel</button></div>`;
      case "juggle": return juggleHTML(s);
    }
    return "";
  }

  function inviteHTML() {
    const url = `${location.origin}/${CODE}`;
    let qr = ""; try { qr = window.QR.svg(url, { dark: "#16131f", light: "#f4eedf" }); } catch { qr = ""; }
    return `${sheetHead("Invite the town", "Scan the code, or open the link and enter the room code.")}
      <div class="stack-lg"><div class="qrbox">${qr}</div><div class="biglink">${esc(CODE)}</div>
      <p class="center small muted" style="word-break:break-all">${esc(url)}</p>
      <div class="row wrap">${navigator.share ? `<button class="btn primary grow" data-a="share">Share link</button>` : ""}<button class="btn ghost grow" data-a="copyLink">Copy link</button></div>
      <a class="btn quiet block" href="/${CODE}?tv" target="_blank" rel="noopener">Open the TV view on a big screen</a></div>`;
  }

  function menuHTML() {
    const r = V.room, y = V.you, inGame = r.phase === "night" || r.phase === "day";
    const hostTools = [];
    if (y.host && inGame) {
      if (r.phase === "night" && r.mode === "auto") hostTools.push(`<button class="btn ghost block" data-a="confirm" data-what="forceDawn">Wake the town now</button><p class="small faint" style="margin:-4px 0 0">Anyone who hasn't chosen gets a random choice.</p>`);
      if (r.phase === "day" && !V.you.st) {
        hostTools.push(`<button class="btn ghost block" data-a="endDay">${r.block ? `End the day: execute ${esc(nameOf(r.block))}` : "End the day"}</button>`);
        hostTools.push(`<div class="row"><button class="btn ghost small grow" data-a="timer" data-op="add">+1 minute</button>${r.timer?.end ? `<button class="btn ghost small grow" data-a="timer" data-op="pause">Pause timer</button>` : r.timer?.left != null ? `<button class="btn ghost small grow" data-a="timer" data-op="resume">Resume timer</button>` : ""}${r.timer?.end || r.timer?.left != null ? `<button class="btn ghost small grow" data-a="timer" data-op="clear">Stop timer</button>` : ""}</div>`);
      }
      hostTools.push(`<button class="btn quiet block" data-a="confirm" data-what="abort" style="color:var(--evil)">End this game</button>`);
    }
    if (y.host && r.phase === "over") hostTools.push(`<button class="btn primary block" data-a="toLobby">New game, same seats</button>`);
    const claim = !y.host && !r.hostOnline && (r.mode === "auto" || r.phase === "lobby");
    return `${sheetHead("Menu")}<div class="stack">
      ${hostTools.length ? `<div class="h4">Host tools</div>${hostTools.join("")}<hr style="border:0;border-top:1px solid var(--line-soft);margin:18px 0">` : ""}
      <button class="btn ghost block" data-a="sheet" data-type="invite">Invite players</button>
      <button class="btn ghost block" data-a="sheet" data-type="almanac" data-tab="rules">How to play</button>
      <label class="switch"><input type="checkbox" data-in="sound" ${Sound.on ? "checked" : ""}><span><b>Sound</b><br><span class="small muted">Bells at dusk and dawn, ticks as the clock hand sweeps.</span></span></label>
      <label class="switch"><input type="checkbox" data-in="haptics" ${store.get("ct.haptics", true) ? "checked" : ""}><span><b>Vibration</b><br><span class="small muted">Buzz when it's your turn or new information arrives.</span></span></label>
      ${claim ? `<button class="btn ghost block" data-a="claimHost">The host left. Take over as host</button>` : ""}
      ${r.phase === "lobby" && !y.host ? `<button class="btn quiet block" data-a="leave">Leave this room</button>` : ""}
      <a class="btn quiet block" href="/">Back to the start screen</a>
      <p class="tiny faint center">Room ${esc(CODE)}. You're ${esc(V.you.name || "watching")}.</p></div>`;
  }

  function characterHTML() {
    const me = V.me, r = V.room, def = R(me.role);
    if (!def) return `${sheetHead("Your character")}<p class="lede">You'll get a character when the game starts.</p>`;
    const evil = me.evil;
    const setup = (me.info || []).filter((i) => i.kind === "setup");
    return `${sheetHead("Your character", "Hold the card to look. Let go to hide it.")}
      <div class="reveal" data-hold="1" role="button" tabindex="0" aria-label="Press and hold to reveal your character">
        <div class="face back"><div class="seal">${esc(initials(V.you.name || "?"))}</div><div class="h3">Hold to reveal</div><p class="muted small" style="margin-top:6px">Tilt your phone away from your neighbours first.</p></div>
        <div class="face front ${def.team}">${roleToken(me.role, 110)}<div class="rname">${esc(me.role)}</div>
          <div style="margin-top:6px">${evil ? `<span class="pill evil">You are evil, a ${teamWord[def.team]}</span>` : `<span class="pill good">You are good, a ${teamWord[def.team]}</span>`}</div>
          <p class="ab">${esc(def.ability)}</p>
          ${setup.length ? `<div class="small" style="margin-top:6px;line-height:1.9">${setup.map((i) => rich(i.text)).join("<br>")}</div>` : ""}
          <p class="small muted" style="margin-top:10px"><i>${esc(def.tip)}</i></p></div>
      </div>
      <p class="small faint center" style="margin-top:14px">${me.alive ? "" : "You are dead. You can still talk, and you have one ghost vote. "}Everything you learn goes in your notebook.</p>`;
  }

  function notebookHTML() {
    const me = V.me, r = V.room;
    const infos = (me.info || []).slice().reverse();
    const asking = r.mode === "storyteller" && me ? `<div class="card stack"><div class="h4">Message the Storyteller</div><p class="small muted" style="margin:0">For the Artist's question, the Savant's visit, or anything you'd whisper in their ear.</p><textarea class="input" id="askText" maxlength="400" placeholder="Your private message" data-draft="ask">${esc(ui.drafts.ask || "")}</textarea><button class="btn ghost small" data-a="askST">Send privately</button></div>` : "";
    return `${sheetHead("Your notebook", "Private. Only you see this.")}
      <div class="stack-lg">${asking}
      <div class="infos">${infos.length ? infos.map((i) => `<div class="info ${i.kind} ${i.ts > ui.infoSeen && i.kind !== "action" ? "fresh" : ""}"><span class="when">${esc(i.when)}${i.kind === "st" ? ", from the Storyteller" : ""}</span>${rich(i.text)}</div>`).join("") : `<p class="lede">Nothing yet. What you learn at night, and your own night choices, will appear here.</p>`}</div></div>`;
  }

  function townHTML() {
    const r = V.room, notes = getNotes();
    const rows = r.players.map((p, i) => {
      const n = notes[p.pid] || {};
      const flags = [];
      if (!p.alive) flags.push(p.ghost ? "dead, ghost vote left" : "dead, ghost vote used");
      if ((r.nominations || []).some((x) => x.by === p.pid)) flags.push("has nominated");
      if ((r.nominations || []).some((x) => x.to === p.pid)) flags.push("was nominated");
      if (!p.online) flags.push("offline");
      return `<button class="pickbtn" style="width:100%" data-a="seat" data-pid="${p.pid}"><span class="av">${i + 1}</span><span class="grow">${esc(p.name)}${p.me ? " (you)" : ""}<small>${esc(flags.join(", ") || "alive")}</small></span>${n.role && R(n.role) ? `<span title="Your guess">${R(n.role).icon}</span>` : ""}${n.side ? `<span class="pill ${n.side}">${n.side}</span>` : ""}</button>`;
    }).join("");
    return `${sheetHead("The town", "Seats in clockwise order. Tap anyone to keep private notes.")}<div class="stack">${rows}</div>`;
  }

  function notePlayerHTML(pid) {
    const p = byPid(pid); if (!p) return "";
    const n = getNotes()[pid] || {};
    const sc = scriptDef();
    const r = V.room;
    const flags = [];
    flags.push(p.alive ? "Alive" : p.ghost ? "Dead, ghost vote left" : "Dead, ghost vote used");
    if ((r.nominations || []).some((x) => x.by === pid)) flags.push("has nominated today");
    if ((r.nominations || []).some((x) => x.to === pid)) flags.push("was nominated today");
    const rv = r.reveal?.players.find((x) => x.pid === pid);
    return `${sheetHead(esc(p.name) + (p.me ? " (you)" : ""), esc(flags.join(", ")))}
      ${rv ? `<div class="row" style="margin-bottom:16px">${roleToken(rv.role, 64)}<div><div class="h3">${esc(rv.role)}</div><span class="pill ${rv.evil ? "evil" : "good"}">${rv.evil ? "Evil" : "Good"}</span>${rv.believed ? `<p class="small muted">Believed they were the ${esc(rv.believed)}</p>` : ""}</div></div>` : ""}
      <div class="stack-lg"><div><div class="h4">Your private notes</div><p class="small muted" style="margin:2px 0 10px">Saved on this phone only. Your guess shows on their seat.</p>
        <div class="seg">${[["", "Unsure"], ["good", "Good"], ["evil", "Evil"]].map(([v, l]) => `<button aria-pressed="${(n.side || "") === v}" data-a="noteSide" data-pid="${pid}" data-val="${v}">${l}</button>`).join("")}</div></div>
        <div><div class="h4" style="margin-bottom:8px">They might be…</div><div class="rolegrid">${sc.roles.map((x) => `<button class="rolepick" aria-pressed="${n.role === x}" data-a="noteRole" data-pid="${pid}" data-role="${esc(x)}">${roleToken(x, 40)}${esc(x)}</button>`).join("")}</div></div>
        <label class="field"><span>Notes</span><textarea class="input" id="note-${pid}" data-in="noteText" data-pid="${pid}" placeholder="Claims, alibis, suspicious votes…">${esc(n.text || "")}</textarea></label></div>`;
  }

  function lobbyPlayerHTML(pid) {
    const p = byPid(pid), y = V.you; if (!p) return "";
    if (!y.host) return `${sheetHead(esc(p.name))}<p class="muted">Seat ${players().indexOf(p) + 1}. ${p.online ? "Connected" : "Not connected right now"}.</p>`;
    return `${sheetHead(esc(p.name), `Seat ${players().indexOf(p) + 1}${p.host ? ", host" : ""}${p.online ? "" : ", not connected"}`)}
      <div class="stack"><button class="btn primary block" data-a="startSwap" data-pid="${pid}">Swap seats with someone</button>
      ${!p.me ? `<button class="btn ghost block" data-a="makeHost" data-pid="${pid}">Make ${esc(p.name)} the host</button><button class="btn quiet block" style="color:var(--evil)" data-a="kick" data-pid="${pid}">Remove from the room</button>` : ""}</div>`;
  }

  function logHTML() {
    const r = V.room;
    const lines = (r.log || []).slice().reverse();
    return `${sheetHead("Town log", "Everything that happened in public.")}<div class="log">${lines.map((l) => `<p class="${l.tone || ""}"><span class="n">${l.phase === "night" ? "Night" : l.phase === "day" ? "Day" : ""} ${l.n || ""}</span>${esc(l.text)}</p>`).join("") || `<p class="muted">Nothing yet.</p>`}</div>`;
  }

  function storyHTML() {
    const r = V.room, rv = r.reveal;
    if (!rv) return `${sheetHead("The story")}<p class="muted">The story is revealed when the game ends.</p>`;
    const sus = Object.entries(rv.suspicions || {}).sort((a, b) => b[1] - a[1]).slice(0, 3);
    const roleRows = r.players.map((p) => { const x = rv.players.find((q) => q.pid === p.pid); return `<div class="row" style="padding:6px 0;border-top:1px solid var(--line-soft)">${roleToken(x.role, 40)}<div class="grow"><b>${esc(p.name)}</b><div class="small muted">${esc(x.role)}${x.believed ? `, believed ${esc(x.believed)}` : ""}</div></div><span class="pill ${x.evil ? "evil" : "good"}">${x.evil ? "Evil" : "Good"}</span></div>`; }).join("");
    return `${sheetHead("The story of the game", esc(r.winReason || ""))}
      <div class="stack-lg"><div>${roleRows}</div>
      ${rv.bluffs?.length ? `<p class="small">Demon bluffs: ${rv.bluffs.map(roleChip).join(" ")}</p>` : ""}
      ${sus.length ? `<div class="card"><div class="h4">Most suspected at night</div><p class="small muted" style="margin:4px 0 0">${sus.map(([pid, n]) => `${esc(nameOf(pid))} (${n})`).join(", ")}</p></div>` : ""}
      <ol class="story">${rv.story.map((s) => `<li><span class="when">${s.phase === "night" ? "Night" : s.phase === "day" ? "Day" : "Setup"} ${s.phase === "lobby" ? "" : s.n}</span>${rich(s.text)}</li>`).join("")}</ol></div>`;
  }

  function abilitiesHTML() {
    const me = V.me, r = V.room;
    const isJuggler = me.role === "Juggler" && r.day === 1 && !r.juggle;
    return `${sheetHead("Public abilities", "These happen out loud, in front of everyone.")}
      <div class="stack-lg">
        <div class="card stack"><div class="h3">🏹 Slayer's shot</div><p class="small muted" style="margin:0">Point at a player. If you're the real Slayer and they're the Demon, they die. Anyone can try it, so bluffers can fake it, but each player only gets one shot.</p>
          <button class="btn ${me.alive && !me.slayerShot ? "primary" : "ghost"} block" data-a="pickSlayer" ${me.alive && !me.slayerShot && r.phase === "day" ? "" : "disabled"}>${me.slayerShot ? "You've taken your shot" : !me.alive ? "Only the living can shoot" : "Take my shot"}</button></div>
        ${isJuggler ? `<div class="card stack"><div class="h3">🤹 Juggle</div><p class="small muted" style="margin:0">Guess up to five players' characters, out loud. Tonight you learn how many were right.</p><button class="btn primary block" data-a="sheet" data-type="juggle">Make my guesses</button></div>` : ""}
      </div>`;
  }

  function juggleHTML(s) {
    const g = ui.juggle || (ui.juggle = []);
    const sc = scriptDef().roles;
    return `${sheetHead("Juggle", "Up to five guesses. Say them out loud too.")}<div class="stack">
      ${[0, 1, 2, 3, 4].map((i) => `<div class="row"><select class="input grow" data-in="jugP" data-i="${i}"><option value="">Player…</option>${players().map((p) => `<option value="${p.pid}" ${g[i]?.pid === p.pid ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select><select class="input grow" data-in="jugR" data-i="${i}"><option value="">Character…</option>${sc.map((x) => `<option ${g[i]?.role === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></div>`).join("")}
      <button class="btn primary block" data-a="submitJuggle">Announce my guesses</button></div>`;
  }

  function almanacHTML(s) {
    const tab = s.tab || ui.almTab;
    const sid = V?.room?.script || "tb";
    const sc = D.scripts[sid];
    const tabs = `<div class="tabs">${[["chars", "Characters"], ["night", "Night order"], ["rules", "How to play"]].map(([k, l]) => `<button aria-pressed="${tab === k}" data-a="almTab" data-tab="${k}">${l}</button>`).join("")}</div>`;
    let body = "";
    if (tab === "chars") {
      const q = ui.search.trim().toLowerCase();
      body = `<input class="input" id="almSearch" data-in="almSearch" placeholder="Search ${esc(sc.name)}" value="${esc(ui.search)}">` +
        D.teams.map((t) => {
          const roles = sc.roles.filter((x) => R(x).team === t && (!q || x.toLowerCase().includes(q) || R(x).ability.toLowerCase().includes(q)));
          if (!roles.length) return "";
          return `<div class="team-h ${t}"><span class="h3">${teamPlural[t]}</span><span class="small faint">${t === "townsfolk" || t === "outsider" ? "good" : "evil"}</span></div>` +
            roles.map((x) => `<div class="rolerow">${roleToken(x, 54)}<div class="grow"><div class="nm">${esc(x)}</div><div class="ab">${esc(R(x).ability)}</div><div class="tip">${esc(R(x).tip)}</div></div></div>`).join("");
        }).join("");
    } else if (tab === "night") {
      const li = (x) => x === "_minion" ? `<li><span class="token" style="--tk:36px;--team:var(--ember)"><span class="em">👥</span></span>Minions learn who the Demon is (7+ players)</li>` : x === "_demon" ? `<li><span class="token" style="--tk:36px;--team:var(--crimson)"><span class="em">🎴</span></span>The Demon learns its Minions and three bluffs (7+ players)</li>` : `<li>${roleToken(x, 36)}<span><b>${esc(x)}</b></span></li>`;
      body = `<p class="small muted">Who acts, in order. In this app every phone gets a prompt each night, so nobody can tell who's really acting.</p><div class="h3" style="margin:16px 0 6px">First night</div><ol class="order">${sc.first.map(li).join("")}</ol><div class="h3" style="margin:20px 0 6px">Every other night</div><ol class="order">${sc.other.map(li).join("")}</ol>`;
    } else {
      body = rulesHTML();
    }
    return `${sheetHead(tab === "rules" ? "How to play" : esc(sc.name), tab === "rules" ? "" : esc(sc.level))}${tabs}<div class="stack">${body}</div>`;
  }

  function rulesHTML() {
    const sec = (t, b) => `<div class="card stack"><div class="h3">${t}</div>${b}</div>`;
    return [
      sec("The goal", `<p>A Demon hides among you, helped by Minions. Everyone else is good. <b>Good wins</b> by executing the Demon. <b>Evil wins</b> when only two players are left alive.</p>`),
      sec("Your secret character", `<p>Everyone gets a character. Good players (Townsfolk and Outsiders) have abilities that dig up the truth. Evil players (Minions and the Demon) know each other and lie about who they are. Hold your character card to peek at it.</p>`),
      sec("Night", `<p>Everyone closes their eyes and opens their night card. If your character acts at night, you choose here. Everyone else answers a question too, so nobody can tell who has an ability by watching. The Demon kills, and information arrives in your notebook at dawn.</p>`),
      sec("Day", `<p>Talk. Share what you learned, or lie about it. Pull people aside for private chats. Tap anyone on the circle to keep secret notes and guesses about them.</p>`),
      sec("Nominate and vote", `<p>Each living player may nominate once a day, and each player can only be nominated once a day. After the accusation and the defence, the clock hand sweeps around the circle starting beside the nominee. <b>Raise your hand before it reaches you</b> to vote for the execution.</p>`),
      sec("Execution", `<p>To be about to die, a nominee needs votes from at least half the living players, and more votes than anyone else today. A tie means nobody is about to die. When the day ends, the player about to die is executed. Only one execution per day.</p>`),
      sec("Death", `<p>The dead keep talking, but lose their ability and can't nominate. They get one ghost vote for the rest of the game, so spend it wisely.</p>`),
      sec("Bluffing is the game", `<p>Evil players should claim to be good characters. The Demon gets three characters that aren't in play to bluff as. Good players can lie too, if it helps catch the Demon.</p>`),
    ].join("");
  }

  /* ───────────── TV side ───────────── */
  function tvSideHTML() {
    const r = V.room;
    const url = `${location.origin}/${CODE}`;
    let qr = ""; try { qr = window.QR.svg(url, { dark: "#16131f", light: "#f4eedf" }); } catch { /* ignore */ }
    const nom = r.nomination && r.nomination.state !== "done" ? r.nomination : null;
    return `<div class="row"><div class="qrbox" style="width:120px;padding:8px">${qr}</div><div><div class="biglink" style="text-align:left;font-size:3rem">${esc(CODE)}</div><div class="muted">${esc(url.replace(/^https?:\/\//, ""))}</div></div></div>
      <div><div class="h1" style="font-size:2.6rem">${esc(phaseLabel())}</div><div class="lede">${esc(D.scripts[r.script].name)}</div></div>
      ${nom ? `<div class="card lit"><div class="h3">${esc(nameOf(nom.by))} nominates ${esc(nameOf(nom.to))}</div><p class="muted" style="margin:6px 0 0">${nom.state === "voting" ? "Voting now: raise your hand before the clock hand reaches you." : "Accusation, then defence."}</p></div>` : ""}
      ${r.phase === "over" ? `<div class="over-banner ${r.winner}"><div class="title">${r.winner === "good" ? "Good wins" : "Evil wins"}</div><p class="lede">${esc(r.winReason)}</p></div>` : ""}
      <div class="tv-log">${(r.log || []).slice(-14).reverse().map((l) => `<p class="${l.tone || ""}">${esc(l.text)}</p>`).join("")}</div>`;
  }

  /* ───────────── Storyteller panel ───────────── */
  function stPanelHTML() {
    const r = V.room, st = V.st;
    const tabs = [["night", "Night"], ["day", "Day"], ["grim", "Grimoire"], ["inbox", `Inbox${st.inbox.length ? ` (${st.inbox.length})` : ""}`], ["story", "Story"]];
    if (r.phase === "night" && ui.stTab === "day") ui.stTab = "night";
    if (r.phase === "day" && ui.stTab === "night") ui.stTab = "day";
    const decisions = st.decisions.map((d) => `<div class="card decision stack"><div class="h3">${esc(d.title)}</div><p style="margin:0">${esc(d.text)}</p><div class="row wrap">${d.options.map((o) => `<button class="btn ${o.id === d.def ? "primary" : "ghost"} small grow" data-a="stDecide" data-id="${d.id}" data-option="${o.id}">${esc(o.label)}${o.id === d.def && d.kind !== "note" ? " (suggested)" : ""}</button>`).join("")}</div></div>`).join("");
    let body = "";
    if (r.phase === "over") body = `<div class="over-banner ${r.winner}"><div class="title">${r.winner === "good" ? "Good wins" : "Evil wins"}</div><p class="lede">${esc(r.winReason)}</p></div><div class="row wrap"><button class="btn primary grow" data-a="sheet" data-type="story">Read the story</button><button class="btn ghost grow" data-a="toLobby">New game, same seats</button></div>`;
    else if (ui.stTab === "night") body = stNightHTML();
    else if (ui.stTab === "day") body = stDayHTML();
    else if (ui.stTab === "grim") body = stGrimHTML();
    else if (ui.stTab === "inbox") body = st.inbox.length ? st.inbox.map((m) => `<div class="card stack"><div class="row">${playerChip(m.pid)}<span class="grow"></span><button class="btn quiet small" data-a="stDismiss" data-id="${m.id}">Done</button></div><p style="margin:0">${esc(m.text)}</p><button class="btn ghost small" data-a="sheet" data-type="player" data-pid="${m.pid}">Reply privately</button></div>`).join("") : `<p class="lede">No private messages. Players can message you from their notebook.</p>`;
    else if (ui.stTab === "story") body = `<ol class="story">${st.story.slice().reverse().map((s) => `<li><span class="when">${s.phase === "night" ? "Night" : s.phase === "day" ? "Day" : "Setup"} ${s.n}</span>${rich(s.text)}</li>`).join("")}</ol>`;
    return `<div class="tabs">${tabs.map(([k, l]) => `<button aria-pressed="${ui.stTab === k}" data-a="stTab" data-tab="${k}">${l}</button>`).join("")}</div><div class="stack">${decisions}${body}</div>`;
  }

  function stNightHTML() {
    const r = V.room, st = V.st;
    if (r.phase !== "night") return `<p class="lede">It's day. Switch to the Day tab to run nominations, or begin the night from there.</p>`;
    const plan = st.plan || { steps: [], deaths: [], notes: [] };
    const waiting = st.players.filter((p) => p.alive && p.prompt && !p.choice);
    const deaths = st.deathPicks || plan.deaths;
    const steps = plan.steps.map((s) => {
      const o = st.overrides[s.key] || {};
      const draftKey = `ov:${s.key}`;
      const val = ui.drafts[draftKey] ?? o.text ?? s.text;
      const p = st.players.find((x) => x.pid === s.pid);
      const skip = !!o.skip;
      if (s.kind === "wait") return `<div class="step wait"><div class="row">${roleToken(s.role, 40)}<div class="grow h4">${esc(s.title)}</div></div><p class="remind">Waiting for their choice. They've been asked on their phone.</p></div>`;
      if (!s.editable) return `<div class="step ${skip ? "skip" : ""}"><div class="row">${roleToken(s.role, 40)}<div class="grow"><div class="h4">${esc(s.title)}</div>${s.deliver ? `<div class="small faint">Confirmation sent to ${esc(p?.name || "")}</div>` : ""}</div></div>${s.kind === "grim" ? `<details><summary class="small muted">What the Spy sees</summary><div class="preview">${rich(s.text)}</div></details>` : ""}</div>`;
      return `<div class="step ${skip ? "skip" : ""}"><div class="row">${roleToken(s.role, 40)}<div class="grow"><div class="h4">${esc(s.title)}</div></div><label class="switch" title="Send to player" style="min-height:auto"><input type="checkbox" data-in="stSend" data-key="${esc(s.key)}" ${skip || (!s.deliver && !o.text) ? "" : "checked"}><span class="small">Send</span></label></div>
        ${s.remind ? `<p class="remind">${esc(s.remind)}</p>` : ""}
        <textarea class="input" id="t-${esc(s.key).replace(/[^a-z0-9]/gi, "")}" rows="2" data-draft="${esc(draftKey)}" data-key="${esc(s.key)}" data-in="stText" placeholder="Write what ${esc(p?.name || "they")} learns. Use {p:id} and {r:Character}, or plain words.">${esc(val)}</textarea>
        ${val ? `<div class="preview">${rich(val)}</div>` : ""}</div>`;
    }).join("");
    const alive = r.players.filter((p) => p.alive);
    return `<div class="card ${waiting.length ? "warn" : "lit"}"><div class="h4">${waiting.length ? `Waiting on ${waiting.length}: ${esc(listNames(waiting.map((p) => p.name)))}` : "Every player has chosen."}</div><p class="small muted" style="margin:4px 0 0">Choices appear on the Grimoire as they arrive. Information below updates live.</p></div>
      ${st.rk && st.rk.state === "pending" ? `<div class="card warn"><b>The Ravenkeeper is choosing.</b> Press Dawn again once they have.</div>` : ""}
      ${plan.notes.map((n) => `<div class="card warn small">${esc(n)}</div>`).join("")}
      <div class="h3">Tonight, in order</div>${steps || `<p class="muted">Nobody acts yet.</p>`}
      <div class="h3">Who dies at dawn</div><p class="small muted" style="margin:0">Pre-filled from tonight's choices. Change it if you rule differently.</p>
      <div class="checklist">${alive.map((p) => `<label><input type="checkbox" data-in="stDeath" value="${p.pid}" ${deaths.includes(p.pid) ? "checked" : ""}>${esc(p.name)}</label>`).join("")}</div>
      <button class="btn primary block" data-a="stDawn">Dawn: send information and wake the town</button>`;
  }

  function stDayHTML() {
    const r = V.room, st = V.st;
    if (r.phase !== "day") return `<p class="lede">It's night. Use the Night tab.</p>`;
    const nom = r.nomination && r.nomination.state !== "done" ? r.nomination : null;
    let n = "";
    if (nom?.state === "pending") n = `<div class="card lit stack"><div>${playerChip(nom.by)} nominates ${playerChip(nom.to)}</div><div class="row"><button class="btn primary grow" data-a="startVote">Start the vote</button><button class="btn ghost" data-a="cancelNom">Withdraw</button></div></div>`;
    else if (nom?.state === "voting") n = `<div class="card lit"><b>Voting on ${esc(nameOf(nom.to))}.</b> Hands raised: ${Object.keys(nom.vote.hands).length}. Needed: ${r.needed}.</div>`;
    const done = (r.nominations || []).filter((x) => x.state === "done");
    return `${n}
      <div class="card stack"><div class="h4">Today</div>
        ${done.length ? done.map((x) => `<div class="small">${esc(nameOf(x.by))} nominated ${esc(nameOf(x.to))}: ${x.count ?? "–"} votes</div>`).join("") : `<div class="small muted">No nominations yet.</div>`}
        <div class="small">${r.block ? `About to die: <b>${esc(nameOf(r.block))}</b> with ${r.highVotes} votes.` : "Nobody is about to die."} ${r.needed} votes needed.</div></div>
      <button class="btn ${r.block ? "blood" : "primary"} block" data-a="endDay" ${nom?.state === "voting" || st.decisions.some((d) => d.kind !== "note") ? "disabled" : ""}>${r.block ? `End the day: execute ${esc(nameOf(r.block))}` : "End the day without an execution"}</button>
      <div class="row"><button class="btn ghost small grow" data-a="timer" data-op="add">+1 minute</button>${r.timer?.end ? `<button class="btn ghost small grow" data-a="timer" data-op="pause">Pause</button>` : r.timer?.left != null ? `<button class="btn ghost small grow" data-a="timer" data-op="resume">Resume</button>` : ""}</div>
      ${r.juggle ? `<div class="card small">${esc(nameOf(r.juggle.pid))} juggled: ${r.juggle.guesses.map((g) => `${esc(nameOf(g.pid))} as ${esc(g.role)}`).join(", ")}</div>` : ""}
      <p class="small faint">Tap any player on the Grimoire to kill, revive, execute, poison, change their character, send information or ask them to choose.</p>
      <button class="btn quiet block" data-a="confirm" data-what="abort" style="color:var(--evil)">End this game</button>`;
  }

  function stGrimHTML() {
    const st = V.st, sc = scriptDef();
    const notIn = sc.roles.filter((x) => !st.players.some((p) => p.role === x) && ["townsfolk", "outsider"].includes(R(x).team));
    return `<div class="stack">${st.players.map((p) => `<button class="pickbtn" style="width:100%" data-a="seat" data-pid="${p.pid}">${roleToken(p.role, 40)}<span class="grow">${esc(p.name)}<small>${esc(p.role)}${p.believed ? `, believes ${esc(p.believed)}` : ""}${p.alive ? "" : ", dead"}${p.broken ? ", not working" : ""}</small></span><span class="pill ${p.evil ? "evil" : "good"}">${p.evil ? "Evil" : "Good"}</span></button>`).join("")}</div>
      <div class="card stack"><div class="h4">Demon bluffs</div><div>${st.bluffs.map(roleChip).join(" ") || `<span class="muted small">None</span>`}</div>
        <div class="row">${[0, 1, 2].map((i) => `<select class="input" data-in="stBluff" data-i="${i}"><option value="">–</option>${notIn.concat(st.bluffs).filter((x, j, a) => a.indexOf(x) === j).map((x) => `<option ${st.bluffs[i] === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>`).join("")}</div>
        <button class="btn ghost small" data-a="stEvilInfo">Resend the evil team their info</button></div>
      ${sc.roles.includes("Fortune Teller") ? `<div class="card stack"><div class="h4">Fortune Teller's red herring</div><select class="input" data-in="stHerring"><option value="">None</option>${st.players.filter((p) => !p.evil).map((p) => `<option value="${p.pid}" ${st.redHerring === p.pid ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></div>` : ""}`;
  }

  function stPlayerHTML(pid) {
    const st = V.st, p = st.players.find((x) => x.pid === pid), r = V.room;
    if (!p) return "";
    const all = Object.keys(D.roles).filter((x) => D.roles[x].script === r.script).concat(Object.keys(D.roles).filter((x) => D.roles[x].script !== r.script));
    const inPlayReminders = [...new Set(st.players.flatMap((q) => R(q.role)?.reminders || []))];
    const req = p.prompt?.kind === "request" ? p.prompt : null;
    const draft = ui.drafts[`info:${pid}`] || "";
    return `${sheetHead(esc(p.name), `${esc(p.role)}${p.believed ? `, believes they're the ${esc(p.believed)}` : ""}`)}
      <div class="stack-lg">
        <div class="row">${roleToken(p.role, 72)}<div class="grow stack" style="--x:0">
          <select class="input" data-in="stRole" data-pid="${pid}" aria-label="Character">${all.map((x) => `<option ${p.role === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>
          ${["Drunk", "Lunatic"].includes(p.role) || p.believed ? `<select class="input" data-in="stBelieved" data-pid="${pid}" aria-label="Believes they are"><option value="">Believes: their real character</option>${all.map((x) => `<option ${p.believed === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>` : ""}
        </div></div>
        <div class="seg">${[["good", "Good"], ["evil", "Evil"]].map(([v, l]) => `<button aria-pressed="${(p.evil ? "evil" : "good") === v}" data-a="stAlign" data-pid="${pid}" data-val="${v}">${l}</button>`).join("")}</div>
        <div class="row wrap">
          ${p.alive ? `<button class="btn blood small grow" data-a="stKill" data-pid="${pid}">Kill</button>` : `<button class="btn ghost small grow" data-a="stRevive" data-pid="${pid}">Revive</button>`}
          ${r.phase === "day" ? `<button class="btn ghost small grow" data-a="confirm" data-what="stExecute" data-pid="${pid}">Execute now</button>` : ""}
          ${!p.alive ? `<button class="btn ghost small grow" data-a="stGhost" data-pid="${pid}">${p.ghost ? "Spend ghost vote" : "Give ghost vote back"}</button>` : ""}
        </div>
        <div class="row wrap"><label class="switch grow"><input type="checkbox" data-in="stMark" data-mark="poisoned" data-pid="${pid}" ${p.poisonedMark ? "checked" : ""}><span>Poisoned</span></label><label class="switch grow"><input type="checkbox" data-in="stMark" data-mark="drunk" data-pid="${pid}" ${p.drunkMark ? "checked" : ""}><span>Drunk</span></label></div>
        ${p.poisoned && !p.poisonedMark ? `<p class="small muted" style="margin:-10px 0 0">Poisoned tonight by the Poisoner.</p>` : ""}
        <div><div class="h4" style="margin-bottom:8px">Reminder tokens</div><div class="row wrap">${inPlayReminders.concat(p.tokens.filter((t) => !inPlayReminders.includes(t))).map((t) => `<button class="btn small ${p.tokens.includes(t) ? "primary" : "ghost"}" data-a="stToken" data-pid="${pid}" data-label="${esc(t)}" data-on="${p.tokens.includes(t) ? 0 : 1}">${esc(t)}</button>`).join("")}</div>
          <div class="row" style="margin-top:8px"><input class="input grow" id="tokNew" placeholder="Custom token" maxlength="24"><button class="btn ghost small" data-a="stTokenNew" data-pid="${pid}">Add</button></div></div>
        <div class="card stack"><div class="h4">Send private information</div>
          <textarea class="input" id="info-${pid}" data-draft="info:${pid}" placeholder="What ${esc(p.name)} learns">${esc(draft)}</textarea>
          <div class="row"><select class="input grow" data-in="insertP" data-target="info:${pid}"><option value="">Insert a player…</option>${r.players.map((q) => `<option value="${q.pid}">${esc(q.name)}</option>`).join("")}</select><select class="input grow" data-in="insertR" data-target="info:${pid}"><option value="">Insert a character…</option>${all.map((x) => `<option>${esc(x)}</option>`).join("")}</select></div>
          ${draft ? `<div class="preview">${rich(draft)}</div>` : ""}
          <button class="btn primary small" data-a="stInfo" data-pid="${pid}">Send to ${esc(p.name)}</button></div>
        <div class="card stack"><div class="h4">Ask them to choose</div>
          ${req ? `<p class="small" style="margin:0">Asked: “${esc(req.spec.prompt)}”. ${p.choice ? `Answer: ${p.choice.skipped ? "no choice" : esc([...(p.choice.targets || []).map(nameOf), p.choice.role].filter(Boolean).join(", "))}` : "Waiting…"}</p><button class="btn ghost small" data-a="stClearRequest" data-pid="${pid}">Clear</button>` : ""}
          <input class="input" id="reqText" placeholder="e.g. Choose a player to kill" maxlength="140">
          <div class="row"><select class="input grow" id="reqN">${[0, 1, 2, 3].map((x) => `<option value="${x}" ${x === 1 ? "selected" : ""}>${x} player${x === 1 ? "" : "s"}</option>`).join("")}</select><label class="switch grow"><input type="checkbox" id="reqChar"><span class="small">and a character</span></label></div>
          <label class="switch"><input type="checkbox" id="reqOpt"><span class="small">They may decline</span></label>
          <button class="btn ghost small" data-a="stRequest" data-pid="${pid}">Send the question</button></div>
        ${p.choice && !req ? `<p class="small muted">Tonight's choice: ${p.choice.skipped ? "none" : esc([...(p.choice.targets || []).map(nameOf), p.choice.role].filter(Boolean).join(", "))}</p>` : ""}
        <div><div class="h4" style="margin-bottom:8px">What they know</div><div class="infos">${p.info.slice().reverse().map((i) => `<div class="info ${i.kind}"><span class="when">${esc(i.when)}</span>${rich(i.text)}</div>`).join("") || `<p class="muted small">Nothing yet.</p>`}</div></div>
      </div>`;
  }

  /* ───────────── actions ───────────── */
  const A = {
    createRoom() { const n = ($("#homeName")?.value || "").trim(); if (!n) return toast("Enter your name first."); store.set("ct.name", n); location.assign(`/${newCode()}?new=1`); },
    openThis() { const n = ($("#homeName")?.value || "").trim(); if (!n) return toast("Enter your name first."); store.set("ct.name", n); send("create", { name: n }); },
    joinCode() { const c = ($("#homeCode")?.value || "").trim().toUpperCase(); const n = ($("#homeName")?.value || "").trim(); if (n) store.set("ct.name", n); if (!/^[A-Z]{4}$/.test(c)) return toast("Room codes are four letters."); location.assign(`/${c}`); },
    goto(el) { location.assign(`/${el.dataset.code}`); },
    join(el) { const n = ($("#joinName")?.value || "").trim(); if (!n) return toast("Enter your name first."); store.set("ct.name", n); send("join", { name: n, spectate: !!el.dataset.spectate }); },
    leave() { if (send("leave")) setTimeout(() => location.assign("/"), 250); },
    sheet(el) { const s = { type: el.dataset.type }; if (el.dataset.tab) { s.tab = el.dataset.tab; ui.almTab = el.dataset.tab; } if (el.dataset.pid) s.pid = el.dataset.pid; if (s.type === "notebook") setTimeout(markInfoSeen, 1500); openSheet(s); },
    closeSheet,
    almTab(el) { ui.almTab = el.dataset.tab; ui.sheet = { ...ui.sheet, tab: el.dataset.tab }; renderSheet(); },
    share() { navigator.share?.({ title: "Blood on the Clocktower", text: `Join our game. Room ${CODE}`, url: `${location.origin}/${CODE}` }).catch(() => {}); },
    async copyLink() { try { await navigator.clipboard.writeText(`${location.origin}/${CODE}`); toast("Link copied.", true); } catch { toast("Copy didn't work. Long-press the link instead."); } },
    mode(el) { send("setMode", { mode: el.dataset.mode }); ui.bagOpen = false; },
    setting(el) { let v = el.dataset.val; if (/^\d+$/.test(v)) v = Number(v); send("settings", { settings: { [el.dataset.key]: v } }); },
    bagMode(el) { if (el.dataset.val === "random") { ui.bagOpen = false; send("settings", { settings: { bag: [] } }); } else { ui.bagOpen = true; render(); } },
    bagToggle(el) { const b = new Set(V.room.settings.bag); const x = el.dataset.role; b.has(x) ? b.delete(x) : b.add(x); send("settings", { settings: { bag: [...b] } }); },
    shuffleSeats() { send("shuffleSeats"); },
    start() { send("start"); },
    seat(el) {
      const pid = el.dataset.pid, r = V.room, pick = ui.pick;
      if (pick) {
        const p = byPid(pid); if (!p || !pickOk(pick, p)) return;
        if (pick.mode === "nominate") return openSheet({ type: "confirm", title: `Nominate ${p.name}?`, text: `Everyone will then vote on whether ${p.name} is executed. You can nominate once per day.`, yes: `Nominate ${p.name}`, act: ["nominate", { pid }] });
        if (pick.mode === "slayer") return openSheet({ type: "confirm", title: `Shoot ${p.name}?`, text: "Say it out loud as you do it. If you're the real Slayer and they're the Demon, they die. You only get one shot.", yes: `Shoot ${p.name}`, danger: true, act: ["slayer", { pid }] });
      }
      if (r.phase === "lobby" && V.you.host && ui.swap) {
        if (ui.swap !== pid) send("swap", { a: ui.swap, b: pid });
        ui.swap = null; return render();
      }
      openSheet({ type: "player", pid });
    },
    startSwap(el) { ui.swap = el.dataset.pid; closeSheet(); toast("Now tap the seat to swap with.", true); render(); },
    makeHost(el) { send("makeHost", { pid: el.dataset.pid }); closeSheet(); },
    kick(el) { send("kick", { pid: el.dataset.pid }); closeSheet(); },
    pickNominate() { ui.pick = { mode: "nominate" }; render(); },
    pickSlayer() { closeSheet(); ui.pick = { mode: "slayer" }; render(); },
    cancelPick() { ui.pick = null; render(); },
    confirmYes() { const s = ui.sheet; if (!s?.act) return closeSheet(); const [t, x] = s.act; send(t, x); ui.pick = null; closeSheet(); render(); },
    confirm(el) {
      const what = el.dataset.what;
      const map = {
        forceDawn: ["Wake the town now?", "Anyone who hasn't chosen yet gets a random choice.", "Wake the town", "forceDawn", {}],
        abort: ["End this game?", "Everyone goes back to the lobby. Characters are lost.", "End the game", "abort", {}],
        stExecute: [`Execute ${nameOf(el.dataset.pid)} now?`, "This counts as today's execution.", "Execute", "stExecute", { pid: el.dataset.pid }],
      }[what];
      if (map) openSheet({ type: "confirm", title: map[0], text: map[1], yes: map[2], danger: true, act: [map[3], map[4]] });
    },
    startVote() { send("startVote"); },
    cancelNom() { send("cancelNom"); },
    hand(el) { Sound.wake(); send("hand", { up: el.dataset.up === "1" }); },
    endDay() {
      const r = V.room;
      openSheet({ type: "confirm", title: r.block ? `Execute ${nameOf(r.block)}?` : "End the day with no execution?", text: r.block ? `${nameOf(r.block)} has ${r.highVotes} votes. The day ends and night falls.` : "Nobody is about to die. Night falls straight away.", yes: r.block ? `Execute ${nameOf(r.block)}` : "End the day", danger: !!r.block, act: ["endDay", {}] });
    },
    timer(el) { send("timer", { op: el.dataset.op }); },
    toLobby() { send("lobby"); closeSheet(); },
    claimHost() { send("claimHost"); closeSheet(); },
    openNight() { Sound.wake(); keepAwake(); ui.night.open = true; renderOverlay(); },
    hideNight() { ui.night.open = false; renderOverlay(); },
    changeNight() { ui.night.changing = true; ui.night.open = true; renderOverlay(); },
    nightPick(el) {
      const pid = el.dataset.pid, s = V.me.prompt.spec, t = ui.night.targets;
      if (t.includes(pid)) ui.night.targets = t.filter((x) => x !== pid);
      else if (s.max === 1) ui.night.targets = [pid];
      else if (t.length < s.max) ui.night.targets = [...t, pid];
      renderOverlay();
    },
    nightRole(el) { ui.night.role = el.dataset.role; renderOverlay(); },
    nightConfirm() { send("choose", { targets: ui.night.targets, role: ui.night.role || undefined }); },
    nightSkip() { send("choose", { skip: true }); },
    dismiss() { if (ui.showing?.type === "win") { ui.showing = null; ui.queue = []; renderOverlay(); render(); return; } ui.showing = null; showNext(); renderOverlay(); },
    noteSide(el) { setNote(el.dataset.pid, { side: el.dataset.val }); render(); },
    noteRole(el) { const n = getNotes()[el.dataset.pid] || {}; setNote(el.dataset.pid, { role: n.role === el.dataset.role ? "" : el.dataset.role }); render(); },
    askST() { const t = (ui.drafts.ask || "").trim(); if (!t) return toast("Write a message first."); if (send("askST", { text: t })) { ui.drafts.ask = ""; toast("Sent to the Storyteller.", true); renderSheet(); } },
    submitJuggle() { const g = (ui.juggle || []).filter((x) => x && x.pid && x.role); if (!g.length) return toast("Add at least one guess."); send("juggle", { guesses: g }); closeSheet(); },
    // Storyteller
    stTab(el) { ui.stTab = el.dataset.tab; render(); },
    stDecide(el) { send("stDecide", { did: el.dataset.id, option: el.dataset.option }); },
    stDawn() { flushDrafts(); send("stDawn"); },
    stKill(el) { send("stKill", { pid: el.dataset.pid }); },
    stRevive(el) { send("stRevive", { pid: el.dataset.pid }); },
    stGhost(el) { send("stGhost", { pid: el.dataset.pid }); },
    stAlign(el) { send("stRole", { pid: el.dataset.pid, evil: el.dataset.val === "evil" }); },
    stToken(el) { send("stToken", { pid: el.dataset.pid, label: el.dataset.label, on: el.dataset.on === "1" }); },
    stTokenNew(el) { const v = ($("#tokNew")?.value || "").trim(); if (v) send("stToken", { pid: el.dataset.pid, label: v, on: true }); },
    stInfo(el) { const k = `info:${el.dataset.pid}`; const t = (ui.drafts[k] || "").trim(); if (!t) return toast("Write the information first."); if (send("stInfo", { pid: el.dataset.pid, text: t })) { ui.drafts[k] = ""; toast("Sent.", true); renderSheet(); } },
    stRequest(el) { send("stRequest", { pid: el.dataset.pid, prompt: $("#reqText")?.value || "", min: Number($("#reqN")?.value || 1), max: Number($("#reqN")?.value || 1), char: $("#reqChar")?.checked, optional: $("#reqOpt")?.checked }); toast("Question sent.", true); },
    stClearRequest(el) { send("stClearRequest", { pid: el.dataset.pid }); },
    stEvilInfo() { send("stEvilInfo"); toast("Evil team info resent.", true); },
    stDismiss(el) { send("stDismiss", { did: el.dataset.id }); },
  };

  function flushDrafts() {
    for (const [k, v] of Object.entries(ui.drafts)) {
      if (!k.startsWith("ov:")) continue;
      send("stOverride", { key: k.slice(3), text: v });
      delete ui.drafts[k];
    }
  }

  document.addEventListener("click", (e) => {
    Sound.wake(); keepAwake();
    const el = e.target.closest("[data-a]");
    if (!el || el.disabled || el.getAttribute("aria-disabled") === "true") return;
    const fn = A[el.dataset.a];
    if (fn) { e.preventDefault(); fn(el, e); }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && ui.sheet) closeSheet();
    if (e.key === "Enter" && e.target.id === "homeCode") A.joinCode();
    if (e.key === "Enter" && e.target.id === "joinName") A.join(e.target);
  });
  document.addEventListener("input", (e) => {
    const t = e.target;
    if (t.dataset.draft) { ui.drafts[t.dataset.draft] = t.value; if (t.dataset.draft.startsWith("info:") || t.dataset.draft.startsWith("ov:")) { clearTimeout(t._tm); t._tm = setTimeout(() => renderSheet(), 400); } }
    if (t.dataset.in === "almSearch") { ui.search = t.value; renderSheet(); }
    if (t.dataset.in === "noteText") setNote(t.dataset.pid, { text: t.value });
    if (t.id === "homeCode") t.value = t.value.toUpperCase().replace(/[^A-Z]/g, "");
  });
  document.addEventListener("change", (e) => {
    const t = e.target, k = t.dataset.in;
    if (!k) return;
    if (k === "revealOnDeath") send("settings", { settings: { revealOnDeath: t.checked } });
    if (k === "sound") { Sound.on = t.checked; store.set("ct.sound", t.checked); if (t.checked) Sound.bell(262, 1.5, 0.15); }
    if (k === "haptics") { store.set("ct.haptics", t.checked); buzz(30); }
    if (k === "jugP" || k === "jugR") { const g = ui.juggle || (ui.juggle = []); const i = Number(t.dataset.i); g[i] = { ...(g[i] || {}), [k === "jugP" ? "pid" : "role"]: t.value }; }
    if (k === "stRole") send("stRole", { pid: t.dataset.pid, role: t.value });
    if (k === "stBelieved") send("stRole", { pid: t.dataset.pid, believed: t.value });
    if (k === "stMark") send("stMark", { pid: t.dataset.pid, [t.dataset.mark]: t.checked });
    if (k === "stDeath") send("stDeaths", { pids: $$('[data-in="stDeath"]:checked').map((x) => x.value) });
    if (k === "stSend") send("stOverride", { key: t.dataset.key, skip: !t.checked, ...(t.checked ? { text: ui.drafts[`ov:${t.dataset.key}`] ?? undefined } : {}) });
    if (k === "stBluff") { const b = $$('[data-in="stBluff"]').map((x) => x.value).filter(Boolean); send("stBluffs", { roles: b }); }
    if (k === "stHerring") send("stHerring", { pid: t.value || undefined });
    if (k === "insertP" || k === "insertR") {
      const key = t.dataset.target; const code = k === "insertP" ? `{p:${t.value}}` : `{r:${t.value}}`;
      if (t.value) { ui.drafts[key] = ((ui.drafts[key] || "") + (ui.drafts[key] && !/\s$/.test(ui.drafts[key]) ? " " : "") + code + " "); t.value = ""; renderSheet(); }
    }
  });
  document.addEventListener("focusout", (e) => {
    const t = e.target;
    if (t.dataset?.in === "stText" && t.dataset.draft in ui.drafts) {
      const v = ui.drafts[t.dataset.draft];
      send("stOverride", { key: t.dataset.key, text: v });
      setTimeout(() => { delete ui.drafts[t.dataset.draft]; }, 600);
    }
  });

  // Press and hold to reveal.
  const holdOn = (e) => { const h = e.target.closest("[data-hold]"); if (!h) return; e.preventDefault(); ui.holding = true; h.classList.add("on"); buzz(15); };
  const holdOff = () => { if (!ui.holding) return; ui.holding = false; $$("[data-hold].on").forEach((x) => x.classList.remove("on")); renderSheet(); };
  document.addEventListener("pointerdown", holdOn);
  ["pointerup", "pointercancel", "pointerleave", "blur"].forEach((t) => document.addEventListener(t, holdOff, true));
  document.addEventListener("contextmenu", (e) => { if (e.target.closest("[data-hold]")) e.preventDefault(); });
  document.addEventListener("keydown", (e) => { if ((e.key === " " || e.key === "Enter") && e.target.matches?.("[data-hold]")) { e.preventDefault(); ui.holding = true; e.target.classList.add("on"); } });
  document.addEventListener("keyup", (e) => { if ((e.key === " " || e.key === "Enter") && e.target.matches?.("[data-hold]")) holdOff(); });

  // Hide secrets when the phone is put away.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      holdOff();
      if (ui.night.open) { ui.night.open = false; renderOverlay(); }
      if (ui.sheet && ["character", "notebook"].includes(ui.sheet.type)) closeSheet();
    } else { keepAwake(); if (!wsOpen && CODE) connect(); }
  });
  window.addEventListener("popstate", () => location.reload());

  /* ───────────── boot ───────────── */
  async function boot() {
    try { D = await fetch("/api/data").then((r) => { if (!r.ok) throw new Error(); return r.json(); }); }
    catch { $("#app").innerHTML = `<div class="page"><h1 class="h2">Couldn't load the game</h1><p class="lede">Check your connection and reload.</p><button class="btn primary" onclick="location.reload()">Reload</button></div>`; return; }
    render();
    if (CODE) connect();
  }
  // Read-only hook for automated tests and debugging.
  window.__clocktower = { state: () => V, data: () => D };
  boot();
})();
