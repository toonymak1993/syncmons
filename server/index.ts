// Soullink-Server: liefert die gebaute App aus und synchronisiert Räume per WebSocket.
// Er vermittelt außerdem die WebRTC-Verbindung (Signalisierung) für den Live-Bildschirm.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { applyAction, applyLive, applySave, evaluate, newRun, type RunState, type Slot } from '../src/shared/run';
import type { ClientMsg, ServerMsg } from '../src/shared/protocol';

const PORT = Number(process.env.PORT || 8787);
const DIST = path.resolve(import.meta.dirname, '../dist');
const DATA = path.resolve(process.env.DATA_DIR || path.join(import.meta.dirname, '../data'));
fs.mkdirSync(DATA, { recursive: true });

interface Client { ws: WebSocket; room?: string; slot?: Slot; playerId?: string }
interface Room { run: RunState; owners: Partial<Record<Slot, string>>; clients: Set<Client> }
const rooms = new Map<string, Room>();

const roomFile = (code: string) => path.join(DATA, `room-${code.replace(/[^A-Z0-9]/g, '')}.json`);
function loadRoom(code: string, cached?: RunState): Room {
  let room = rooms.get(code);
  if (room) return room;
  try {
    const saved = JSON.parse(fs.readFileSync(roomFile(code), 'utf8'));
    room = { run: saved.run, owners: saved.owners, clients: new Set() };
  } catch {
    // Kostenlose Hoster löschen Dateien beim Neustart: dann den Stand aus dem Browser des Spielers übernehmen
    const ok = cached && cached.room === code && typeof cached.encounters === 'object';
    room = { run: ok ? { ...cached!, players: {} } : newRun(code), owners: {}, clients: new Set() };
  }
  rooms.set(code, room);
  return room;
}
const dirty = new Set<string>();
setInterval(() => {
  for (const code of dirty) {
    const r = rooms.get(code);
    if (r) fs.writeFile(roomFile(code), JSON.stringify({ run: r.run, owners: r.owners }), () => {});
  }
  dirty.clear();
}, 3000);

const send = (c: Client, m: ServerMsg) => c.ws.readyState === WebSocket.OPEN && c.ws.send(JSON.stringify(m));
function broadcast(room: Room) {
  for (const s of ['A', 'B'] as Slot[]) {
    const p = room.run.players[s];
    if (p) p.online = [...room.clients].some((c) => c.slot === s);
  }
  for (const c of room.clients) send(c, { t: 'state', run: room.run, you: c.slot });
  dirty.add(room.run.room);
}

// STUN/TURN für den Live-Bildschirm. TURN ist optional (siehe README):
//  - TURN_URLS (kommagetrennt), TURN_USERNAME, TURN_CREDENTIAL  oder
//  - CLOUDFLARE_TURN_KEY_ID + CLOUDFLARE_TURN_API_TOKEN (kurzlebige Zugangsdaten)
const STUN: RTCIceServerLike = { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] };
interface RTCIceServerLike { urls: string | string[]; username?: string; credential?: string }
let cfCache: { at: number; ice: RTCIceServerLike[] } | null = null;
async function iceServers(): Promise<RTCIceServerLike[]> {
  const env = process.env;
  if (env.TURN_URLS) return [STUN, { urls: env.TURN_URLS.split(',').map((u) => u.trim()), username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL }];
  if (env.CLOUDFLARE_TURN_KEY_ID && env.CLOUDFLARE_TURN_API_TOKEN) {
    if (cfCache && Date.now() - cfCache.at < 6 * 3600_000) return cfCache.ice;
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.CLOUDFLARE_TURN_KEY_ID}/credentials/generate`, {
        method: 'POST', headers: { Authorization: `Bearer ${env.CLOUDFLARE_TURN_API_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: 86400 }),
      });
      const j = (await r.json()) as { iceServers: RTCIceServerLike | RTCIceServerLike[] };
      cfCache = { at: Date.now(), ice: [STUN, ...([] as RTCIceServerLike[]).concat(j.iceServers)] };
      return cfCache.ice;
    } catch (e) { console.warn('Cloudflare TURN nicht erreichbar', e); }
  }
  return [STUN];
}

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.data': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://x');
  if (url.pathname === '/health') return res.end('ok');
  if (url.pathname === '/ice') { iceServers().then((ice) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ iceServers: ice })); }); return; }
  let file = path.join(DIST, decodeURIComponent(url.pathname));
  if (!file.startsWith(DIST)) { res.statusCode = 403; return res.end(); }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    // Fehlende Dateien mit Endung -> 404, alles andere -> App (SPA)
    if (path.extname(url.pathname)) { res.statusCode = 404; return res.end('Nicht gefunden'); }
    file = path.join(DIST, 'index.html');
  }
  if (!fs.existsSync(file)) { res.statusCode = 404; return res.end('App noch nicht gebaut: npm run build'); }
  res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2 * 1024 * 1024 });
wss.on('connection', (ws) => {
  const c: Client = { ws };
  ws.on('message', (raw) => {
    let m: ClientMsg;
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (m.t === 'join') {
      const code = m.room.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      if (!code) return;
      const room = loadRoom(code, m.cached);
      // Gleiche playerId bekommt ihren Platz zurück, sonst der erste freie
      let slot = (['A', 'B'] as Slot[]).find((s) => room.owners[s] === m.playerId);
      slot ??= (['A', 'B'] as Slot[]).find((s) => !room.owners[s]);
      // Anderer Browser/Gerät: Platz mit gleichem Namen übernehmen, wenn er gerade offline ist
      const online = (s: Slot) => [...room.clients].some((o) => o.slot === s);
      slot ??= (['A', 'B'] as Slot[]).find((s) => !online(s) && room.run.players[s]?.name.toLowerCase() === m.name.toLowerCase());
      if (!slot) return send(c, { t: 'error', text: 'Der Raum ist schon voll (2 Spieler). Tritt mit demselben Namen wie vorher bei, um deinen Platz zurückzubekommen.' });
      room.owners[slot] = m.playerId;
      c.room = code; c.slot = slot; c.playerId = m.playerId;
      room.clients.add(c);
      const p = (room.run.players[slot] ??= { name: m.name, online: true });
      p.name = m.name || p.name;
      broadcast(room);
      for (const o of room.clients) if (o !== c && o.slot) send(o, { t: 'peer', slot, joined: true });
      return;
    }
    const room = c.room ? rooms.get(c.room) : undefined;
    if (!room || !c.slot) return;
    if (m.t === 'save') { applySave(room.run, c.slot, m.save); broadcast(room); }
    else if (m.t === 'rom') { const p = room.run.players[c.slot]; if (p && typeof m.hash === 'string') { p.rom = { hash: m.hash.slice(0, 64), name: String(m.name).slice(0, 120) }; evaluate(room.run); broadcast(room); } }
    else if (m.t === 'live') { applyLive(room.run, c.slot, m.live); broadcast(room); }
    else if (m.t === 'pos') { for (const o of room.clients) if (o !== c && o.slot) send(o, { t: 'pos', pos: m.pos }); }
    else if (m.t === 'frame') { if (typeof m.data === 'string' && m.data.length < 200_000) for (const o of room.clients) if (o !== c && o.slot) send(o, { t: 'frame', data: m.data }); }
    else if (m.t === 'action') { applyAction(room.run, c.slot, m.action); broadcast(room); }
    else if (m.t === 'signal') { for (const o of room.clients) if (o !== c && o.slot === m.to) send(o, { t: 'signal', from: c.slot, data: m.data }); }
  });
  ws.on('close', () => {
    const room = c.room ? rooms.get(c.room) : undefined;
    if (!room) return;
    room.clients.delete(c);
    for (const o of room.clients) send(o, { t: 'peer', slot: c.slot!, joined: false });
    broadcast(room);
  });
});
// Keepalive, damit Hoster die Verbindung nicht schließen
setInterval(() => wss.clients.forEach((ws) => ws.ping()), 25000);

server.listen(PORT, () => console.log(`Soullink-Server läuft auf http://localhost:${PORT}`));
