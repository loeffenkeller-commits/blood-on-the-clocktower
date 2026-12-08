// Local stand-in for Cloudflare: runs the real Worker fetch handler and GameRoom Durable Object
// with in-memory storage, alarms and WebSockets. Usage: node --import ./test/loader.mjs test/server.mjs [port]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let WebSocketServer;
try { ({ WebSocketServer } = require("ws")); } catch { ({ WebSocketServer } = require("/opt/npm-tools/node_modules/ws")); }

globalThis.WebSocketRequestResponsePair = class { constructor(a, b) { this.a = a; this.b = b; } };
const mod = await import("../src/index.ts");
const worker = mod.default, GameRoom = mod.GameRoom;
const PUBLIC = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };

const env = {
  ASSETS: { async fetch(req) {
    let p = new URL(req.url).pathname; if (p === "/") p = "/index.html";
    const f = path.join(PUBLIC, path.normalize(p));
    if (!f.startsWith(PUBLIC) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return new Response("Not found", { status: 404 });
    return new Response(fs.readFileSync(f), { headers: { "content-type": TYPES[path.extname(f)] || "application/octet-stream" } });
  } },
};

const rooms = new Map();
function room(code) {
  if (rooms.has(code)) return rooms.get(code);
  const sockets = [], store = new Map(); let timer = null; let queue = Promise.resolve();
  const R = { sockets };
  const ctx = {
    storage: {
      get: async (k) => store.has(k) ? JSON.parse(store.get(k)) : undefined,
      put: async (k, v) => { store.set(k, JSON.stringify(v)); },
      deleteAll: async () => store.clear(),
      setAlarm: async (t) => { clearTimeout(timer); timer = setTimeout(() => R.run(() => R.obj.alarm()), Math.min(2 ** 31 - 1, Math.max(0, t - Date.now()))); },
      deleteAlarm: async () => clearTimeout(timer),
    },
    blockConcurrencyWhile: (f) => f(),
    acceptWebSocket: (w) => sockets.push(w),
    getWebSockets: () => sockets.filter((s) => !s.closed),
    setWebSocketAutoResponse() {},
  };
  R.obj = new GameRoom(ctx, env);
  R.run = (f) => (queue = queue.then(f).catch((e) => console.error("DO error", e)));
  rooms.set(code, R);
  return R;
}

const server = http.createServer(async (req, res) => {
  const url = `http://${req.headers.host}${req.url}`;
  const r = await worker.fetch(new Request(url, { method: req.method, headers: req.headers }), env);
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
});
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, sock, head) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname !== "/api/ws") return sock.destroy();
  const code = (u.searchParams.get("room") || "").toUpperCase();
  if (!/^[A-Z]{4}$/.test(code)) return sock.destroy();
  wss.handleUpgrade(req, sock, head, (ws) => {
    const R = room(code);
    const m = { closed: false, att: null, send: (s) => { if (ws.readyState === 1) ws.send(s); }, close: () => { m.closed = true; try { ws.close(); } catch {} },
      serializeAttachment: (x) => { m.att = JSON.parse(JSON.stringify(x)); }, deserializeAttachment: () => m.att };
    R.sockets.push(m); m.serializeAttachment({ id: "", code });
    ws.on("message", (d) => { const s = d.toString(); if (s === "ping") return ws.send("pong"); R.run(() => R.obj.webSocketMessage(m, s)); });
    ws.on("close", () => { m.closed = true; R.run(() => R.obj.webSocketClose(m)); });
  });
});
const port = Number(process.argv[2] || 8787);
server.listen(port, () => console.log(`Clocktower test server on http://localhost:${port}`));
