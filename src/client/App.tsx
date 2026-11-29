import { useEffect, useMemo, useRef, useState } from 'react';
import { Connection, PeerLink } from './net';
import { getFile, putFile, delFile } from './storage';
import { parseSave, type Mon, type SaveSummary } from '../shared/save';
import { memoryFromState, readLive, type LiveSnapshot } from '../shared/live';
import { CAP_NAMES, LEVEL_CAPS, currentTeam, playerName, type Action, type Encounter, type MonRef, type RunState, type Slot } from '../shared/run';
import type { ServerMsg } from '../shared/protocol';

const other = (s: Slot): Slot => (s === 'A' ? 'B' : 'A');
const sprite = (dex: number, shiny = false) => `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/versions/generation-iii/emerald/${shiny ? 'shiny/' : ''}${dex}.png`;

function playerId() {
  let id = localStorage.getItem('sl-player');
  if (!id) { id = crypto.randomUUID(); localStorage.setItem('sl-player', id); }
  return id;
}
const randomRoom = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');

export function App() {
  const [joined, setJoined] = useState<{ room: string; name: string } | null>(null);
  if (!joined) return <Lobby onJoin={setJoined} />;
  return <Room room={joined.room} name={joined.name} onLeave={() => setJoined(null)} />;
}

function Lobby({ onJoin }: { onJoin: (j: { room: string; name: string }) => void }) {
  const fromUrl = new URLSearchParams(location.search).get('raum') ?? '';
  const [name, setName] = useState(localStorage.getItem('sl-name') ?? '');
  const [room, setRoom] = useState(fromUrl || localStorage.getItem('sl-room') || '');
  const go = (r: string) => {
    const code = r.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    if (!name.trim() || !code) return;
    localStorage.setItem('sl-name', name.trim());
    localStorage.setItem('sl-room', code);
    history.replaceState(null, '', `?raum=${code}`);
    onJoin({ room: code, name: name.trim() });
  };
  return (
    <div className="lobby">
      <h1>🔗 Soullink</h1>
      <p className="muted">Nuzlocke Soullink Duo – zwei Spieler, ein Schicksal.</p>
      <label>Dein Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Luis" /></label>
      <label>Raumcode<input value={room} onChange={(e) => setRoom(e.target.value)} placeholder="z. B. K7Q2M" /></label>
      <div className="row">
        <button disabled={!name.trim() || !room.trim()} onClick={() => go(room)}>Raum beitreten</button>
        <button className="secondary" disabled={!name.trim()} onClick={() => go(randomRoom())}>Neuen Run starten</button>
      </div>
      <p className="muted small">Die ROM und dein Spielstand bleiben in deinem Browser. Der Server bekommt nur die ausgelesenen Pokémon-Daten.</p>
    </div>
  );
}

function Room({ room, name, onLeave }: { room: string; name: string; onLeave: () => void }) {
  const [run, setRun] = useState<RunState | null>(null);
  const [you, setYou] = useState<Slot | undefined>();
  const [online, setOnline] = useState(false);
  const [error, setError] = useState('');
  const [remote, setRemote] = useState<MediaStream | null>(null);
  const [tab, setTab] = useState<'links' | 'teams' | 'rules' | 'log'>('links');
  const conn = useRef<Connection>(null);
  const peer = useRef<PeerLink>(null);
  const localStream = useRef<MediaStream>(null);
  const [frameUrl, setFrameUrl] = useState<{ url: string; at: number } | null>(null);
  const ice = useRef<RTCIceServer[] | undefined>(undefined);

  useEffect(() => {
    const onMsg = (m: ServerMsg) => {
      if (m.t === 'state') {
        setRun(m.run);
        localStorage.setItem(`sl-run-${room}`, JSON.stringify(m.run));
        if (m.you) setYou(m.you);
        if (m.you && !peer.current) {
          peer.current = new PeerLink(m.you, (data) => conn.current?.send({ t: 'signal', to: other(m.you!), data }), setRemote, ice.current);
          if (localStream.current) peer.current.setLocalStream(localStream.current);
        }
      } else if (m.t === 'signal') peer.current?.handle(m.data as never);
      else if (m.t === 'peer') { if (m.joined) peer.current?.reset(); else setRemote(null); }
      else if (m.t === 'error') setError(m.text);
      else if (m.t === 'frame') setFrameUrl({ url: m.data, at: Date.now() });
    };
    let cached: RunState | undefined;
    try { cached = JSON.parse(localStorage.getItem(`sl-run-${room}`) || 'null') ?? undefined; } catch { /* egal */ }
    // TURN/STUN-Server vom Server holen (falls konfiguriert), dann verbinden
    let cancelled = false;
    fetch('/ice').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((j) => {
      if (cancelled) return;
      if (j?.iceServers) ice.current = j.iceServers;
      conn.current = new Connection({ t: 'join', room, name, playerId: playerId(), cached }, onMsg, setOnline);
    });
    return () => { cancelled = true; conn.current?.close(); peer.current?.close(); peer.current = null; };
  }, [room, name]);

  const act = (action: Action) => conn.current?.send({ t: 'action', action });
  const sendSave = (save: SaveSummary) => conn.current?.send({ t: 'save', save });
  const sendLive = (live: LiveSnapshot) => conn.current?.send({ t: 'live', live });
  const onStream = (s: MediaStream) => { localStream.current = s; peer.current?.setLocalStream(s); };

  // Rückfall: Klappt die direkte Verbindung (WebRTC) nicht, schicken wir kleine JPEG-Bilder über den Server.
  useEffect(() => {
    if (!you) return;
    const video = document.createElement('video');
    video.muted = true;
    const canvas = document.createElement('canvas');
    canvas.width = 240; canvas.height = 160;
    const ctx = canvas.getContext('2d')!;
    let notConnectedSince = Date.now();
    const id = setInterval(() => {
      const s = localStream.current;
      const pc = peer.current?.pc;
      const partnerOnline = run?.players[other(you)]?.online;
      if (!s || !partnerOnline) return;
      if (pc?.connectionState === 'connected') { notConnectedSince = Date.now(); return; }
      if (Date.now() - notConnectedSince < 8000) return;
      if (video.srcObject !== s) { video.srcObject = s; video.play().catch(() => {}); }
      if (video.readyState < 2) return;
      ctx.drawImage(video, 0, 0, 240, 160);
      conn.current?.send({ t: 'frame', data: canvas.toDataURL('image/jpeg', 0.6) });
    }, 125);
    return () => clearInterval(id);
  }, [you, run?.players[you ? other(you) : 'A']?.online]);

  if (error) return <div className="lobby"><h2>{error}</h2><button onClick={onLeave}>Zurück</button></div>;
  if (!run || !you) return <div className="lobby"><p>Verbinde mit Raum {room} …</p></div>;
  const partner = other(you);
  const invite = `${location.origin}/?raum=${room}`;

  return (
    <div className="app">
      <header>
        <strong>🔗 Soullink</strong>
        <span className="pill" title="Einladungslink kopieren" onClick={() => navigator.clipboard.writeText(invite)}>Raum {room} 📋</span>
        {(['A', 'B'] as Slot[]).map((s) => (
          <span key={s} className="pill"><i className={run.players[s]?.online ? 'dot on' : 'dot'} />{run.players[s]?.name || (s === partner ? 'wartet auf Partner…' : '')}{s === you ? ' (du)' : ''}</span>
        ))}
        {!online && <span className="pill bad">Verbindung getrennt…</span>}
        <span className="spacer" />
        <button className="secondary small" onClick={onLeave}>Raum verlassen</button>
      </header>

      <div className="split">
        <section className="screen">
          <h3>Dein Bildschirm <BattleBadge run={run} slot={you} /></h3>
          <EmulatorPane onSave={sendSave} onLive={sendLive} onStream={onStream} knownPids={currentTeam(run, you).map((m) => m.pid)} />
        </section>
        <section className="screen">
          <h3>Bildschirm von {playerName(run, partner)} <BattleBadge run={run} slot={partner} /></h3>
          <PartnerScreen stream={remote} frame={frameUrl} online={!!run.players[partner]?.online} />
        </section>
      </div>

      <Warnings run={run} you={you} />

      <nav className="tabs">
        {([['links', 'Seelenlinks'], ['teams', 'Teams'], ['rules', 'Regeln'], ['log', 'Verlauf']] as const).map(([k, l]) => (
          <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </nav>
      {tab === 'links' && <Links run={run} you={you} act={act} />}
      {tab === 'teams' && <Teams run={run} you={you} />}
      {tab === 'rules' && <RulesPanel run={run} act={act} />}
      {tab === 'log' && <ul className="log">{run.log.map((l, i) => <li key={i}><span className="muted">{new Date(l.at).toLocaleTimeString('de-DE')}</span> {l.text}</li>)}</ul>}
    </div>
  );
}

// ---------------- Emulator ----------------
function hash(b: Uint8Array) {
  let h = 2166136261;
  for (let i = 0; i < b.length; i += 7) h = Math.imul(h ^ b[i], 16777619);
  return h >>> 0;
}

function EmulatorPane({ onSave, onLive, onStream, knownPids }: { onSave: (s: SaveSummary) => void; onLive: (l: LiveSnapshot) => void; onStream: (s: MediaStream) => void; knownPids: number[] }) {
  const lastLive = useRef('');
  const recentWild = useRef<number[]>([]);
  const otId = useRef<number | undefined>(undefined);
  const known = useRef(knownPids);
  known.current = knownPids;
  const onLiveRef = useRef(onLive);
  onLiveRef.current = onLive;
  const [rom, setRom] = useState<{ name: string; data: ArrayBuffer } | null>(null);
  const [sav, setSav] = useState<{ name: string; data: ArrayBuffer } | null>(null);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);
  const lastHash = useRef(0);

  useEffect(() => { getFile('rom').then((r) => r && setRom(r)); getFile('sav').then((s) => s && setSav(s)); }, []);

  const pushSave = (bytes: Uint8Array, source: string) => {
    const h = hash(bytes);
    if (h === lastHash.current) return;
    lastHash.current = h;
    try {
      const s = parseSave(bytes);
      onSave(s);
      otId.current = (s.trainer.id | (s.trainer.secretId << 16)) >>> 0;
      setStatus(`${source}: ${s.trainer.name}, ${s.team.length} im Team, ${s.boxes.length} in Boxen (${new Date().toLocaleTimeString('de-DE')})`);
      putFile('sav', { name: sav?.name ?? 'spielstand.sav', data: bytes.slice().buffer });
    } catch (e) {
      setStatus(source === 'Emulator' ? 'Spiel läuft. Noch kein gültiger Spielstand – speichere im Spiel.' : `${source}: ${(e as Error).message}`);
    }
  };

  // Laufender Emulator: Spielstand alle 5 s auslesen (ändert sich, wenn im Spiel gespeichert wird)
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      const w = frame.current?.contentWindow as (Window & { getSram?: () => Uint8Array | null }) | null;
      const b = w?.getSram?.();
      if (b && b.length >= 0x1c000) pushSave(new Uint8Array(b), 'Emulator');
    }, 5000);
    return () => clearInterval(id);
  });

  // Live: alle 2 s den Arbeitsspeicher lesen (Team-KP, Kämpfe, gerade gefangene Pokémon)
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      const w = frame.current?.contentWindow as (Window & { getState?: () => Uint8Array | null }) | null;
      const st = w?.getState?.();
      if (!st) return;
      const mem = memoryFromState(st);
      if (!mem) return;
      const live = readLive(mem, { knownPids: known.current, watchPids: recentWild.current, playerOtId: otId.current });
      if (live.playerOtId !== undefined) otId.current = live.playerOtId;
      if (live.enemy && live.wild && !recentWild.current.includes(live.enemy.pid)) recentWild.current = [live.enemy.pid, ...recentWild.current].slice(0, 6);
      const sig = JSON.stringify([live.team.map((m) => [m.pid, m.hp, m.level, m.species, m.nickname, m.moves]), live.enemy && [live.enemy.pid, live.enemy.hp], live.wild, live.found.map((m) => m.pid), live.hasBalls]);
      if (sig === lastLive.current) return;
      lastLive.current = sig;
      onLiveRef.current(live);
    }, 2000);
    return () => clearInterval(id);
  }, [running]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type !== 'emu-started') return;
      setStatus('Spiel läuft. Speichere im Spiel, damit dein Team synchronisiert wird.');
      const w = frame.current?.contentWindow as (Window & { getCanvas?: () => HTMLCanvasElement | null }) | null;
      const canvas = w?.getCanvas?.();
      if (canvas) onStream(canvas.captureStream(30));
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [onStream]);

  const pick = async (e: React.ChangeEvent<HTMLInputElement>, kind: 'rom' | 'sav') => {
    const f = e.target.files?.[0];
    if (!f) return;
    const v = { name: f.name, data: await f.arrayBuffer() };
    await putFile(kind, v);
    if (kind === 'rom') setRom(v); else { setSav(v); lastHash.current = 0; pushSave(new Uint8Array(v.data), 'Hochgeladen'); }
  };

  const start = () => {
    if (!rom) return;
    setRunning(true);
    setStatus('Emulator lädt …');
    const f = frame.current!;
    const boot = () => (f.contentWindow as Window & { startGame: (r: ArrayBuffer, s?: ArrayBuffer, n?: string) => void }).startGame(rom.data, sav?.data, rom.name);
    if (f.contentDocument?.readyState === 'complete' && (f.contentWindow as never as { startGame?: unknown }).startGame) boot();
    else f.onload = boot;
  };

  const download = async () => {
    const s = await getFile('sav');
    if (!s) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([s.data]));
    a.download = s.name;
    a.click();
  };

  return (
    <div className="emu">
      <iframe ref={frame} src="/emu.html" title="Emulator" className={running ? '' : 'hidden'} allow="gamepad; fullscreen" />
      {!running && (
        <div className="setup">
          <label className="file">ROM (.gba){rom ? <b>✓ {rom.name}</b> : <span className="muted">nicht gewählt</span>}<input type="file" accept=".gba,.zip,.7z" onChange={(e) => pick(e, 'rom')} /></label>
          <label className="file">Spielstand (.sav, optional){sav ? <b>✓ {sav.name}</b> : <span className="muted">neues Spiel</span>}<input type="file" accept=".sav,.srm" onChange={(e) => pick(e, 'sav')} /></label>
          <div className="row">
            <button disabled={!rom} onClick={start}>▶ Spiel starten</button>
            {sav && <button className="secondary" onClick={() => { delFile('sav'); setSav(null); }}>Spielstand vergessen</button>}
          </div>
          <p className="muted small">Die Dateien werden nur in deinem Browser gespeichert. Du kannst auch ohne Emulator spielen und nur den Spielstand hochladen.</p>
        </div>
      )}
      <div className="status">
        <span className="muted small">{status}</span>
        {running && <button className="secondary small" onClick={download}>Spielstand herunterladen</button>}
        {running && <label className="secondary small filebtn">Spielstand prüfen<input type="file" accept=".sav" onChange={(e) => pick(e, 'sav')} /></label>}
      </div>
    </div>
  );
}

function PartnerScreen({ stream, frame, online }: { stream: MediaStream | null; frame: { url: string; at: number } | null; online: boolean }) {
  const v = useRef<HTMLVideoElement>(null);
  const [, tick] = useState(0);
  useEffect(() => { if (v.current) v.current.srcObject = stream; }, [stream]);
  useEffect(() => { const id = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(id); }, []);
  const relay = frame && Date.now() - frame.at < 3000;
  return (
    <div className="emu">
      {relay ? <img className="relay" src={frame.url} alt="Bildschirm des Partners" title="Über den Server übertragen (direkte Verbindung nicht möglich)" />
        : stream ? <video ref={v} autoPlay playsInline muted />
        : <div className="placeholder">{online ? 'Partner ist da, Spiel läuft noch nicht.' : 'Partner ist nicht verbunden.'}</div>}
    </div>
  );
}

function BattleBadge({ run, slot }: { run: RunState; slot: Slot }) {
  const live = run.live?.[slot];
  const b = live?.battle;
  if (!b || Date.now() - live.at > 60_000 || b.hp === 0) return null;
  const pending = Object.values(run.encounters).find((e) => e.pending?.[slot]);
  return <span className={`tag ${pending ? 'warn' : ''}`}>⚔️ {b.wild ? 'wildes' : 'Trainer:'} {b.shiny ? '✨' : ''}{b.species} Lv {b.level}{pending ? ` – erste Begegnung auf ${pending.location}!` : ''}</span>;
}

// ---------------- Board ----------------
function Warnings({ run, you }: { run: RunState; you: Slot }) {
  if (!run.warnings.length) return <div className="warnings ok">✓ Alles regelkonform.</div>;
  const sorted = [...run.warnings].sort((a, b) => (a.slot === you ? -1 : 0) - (b.slot === you ? -1 : 0));
  return (
    <ul className="warnings">
      {sorted.map((w, i) => <li key={i} className={w.level}>{w.level === 'fehler' ? '⛔' : 'ℹ️'} {w.text}</li>)}
    </ul>
  );
}

function MonChip({ m, dead }: { m?: MonRef; dead?: boolean }) {
  if (!m) return <span className="muted">—</span>;
  return (
    <span className={`mon ${dead ? 'dead' : ''}`}>
      <img src={sprite(m.dex, m.shiny)} alt="" loading="lazy" />
      <span><b>{m.nickname}</b> <span className="muted">{m.species} · Lv {m.level}</span><br /><span className="small">{m.types.join(' / ')} · {m.where === 'team' ? 'im Team' : m.where === 'box' ? 'Box' : 'weg'}{m.hp !== undefined ? ` · KP ${m.hp}/${m.maxHp}` : ''}</span></span>
    </span>
  );
}

function Links({ run, you, act }: { run: RunState; you: Slot; act: (a: Action) => void }) {
  const partner = other(you);
  const encs = useMemo(() => Object.values(run.encounters).sort((a, b) => a.order - b.order), [run]);
  const status = (e: Encounter) => {
    if (e.dead) return <span className="tag dead">💀 tot</span>;
    if (e.failed?.A || e.failed?.B) return <span className="tag dead">❌ verpasst</span>;
    if (e.A && e.B) return <span className="tag ok">🔗 verlinkt</span>;
    const p = e.pending?.A || e.pending?.B;
    if (p) return <span className="tag warn">⚔️ Kampf läuft: {p.species}</span>;
    return <span className="tag">wartet</span>;
  };
  return (
    <div>
      <table className="links">
        <thead><tr><th>Gebiet</th><th>{playerName(run, you)} (du)</th><th>{playerName(run, partner)}</th><th>Status</th><th /></tr></thead>
        <tbody>
          {encs.map((e) => (
            <tr key={e.locationId} className={e.dead || e.failed?.A || e.failed?.B ? 'dim' : ''}>
              <td>{e.location}</td>
              <td>{e.failed?.[you] ? <span className="muted">verpasst</span> : <MonChip m={e[you]} dead={!!e.dead} />}</td>
              <td>{e.failed?.[partner] ? <span className="muted">verpasst</span> : <MonChip m={e[partner]} dead={!!e.dead} />}</td>
              <td>{status(e)}{e.dead && <div className="small muted">{e.dead.reason}</div>}</td>
              <td className="actions">
                {!e.dead ? <button className="small danger" onClick={() => act({ type: 'kill', locationId: e.locationId })}>Tot markieren</button>
                  : <button className="small secondary" onClick={() => act({ type: 'revive', locationId: e.locationId })}>Tod zurücknehmen</button>}
                {!e[you] && !e.failed?.[you] && <button className="small secondary" onClick={() => act({ type: 'fail', locationId: e.locationId })}>Ich hab's verpasst</button>}
                {e.failed?.[you] && <button className="small secondary" onClick={() => act({ type: 'unfail', locationId: e.locationId })}>Doch nicht verpasst</button>}
                {e[you] && <button className="small secondary" title="Falls die Zuordnung falsch ist" onClick={() => act({ type: 'clear', locationId: e.locationId })}>Zuordnung lösen</button>}
              </td>
            </tr>
          ))}
          {!encs.length && <tr><td colSpan={5} className="muted">Noch keine Begegnungen. Ladet einen Spielstand hoch oder speichert im Spiel.</td></tr>}
        </tbody>
      </table>
      <MissedForm act={act} />
      {run.extras.length > 0 && (
        <p className="small muted">Zusatzfänge (zählen nicht): {run.extras.map((x) => `${x.species} (${playerName(run, x.slot)}, ${x.location})`).join(', ')}</p>
      )}
    </div>
  );
}

// Verpasste Begegnung auf einem Gebiet eintragen, auf dem noch niemand etwas gefangen hat
function MissedForm({ act }: { act: (a: Action) => void }) {
  const [id, setId] = useState('');
  const options = useMemo(() => {
    const o: { id: number; name: string }[] = [];
    for (let r = 1; r <= 25; r++) o.push({ id: 0x64 + r, name: `Route ${r}` });
    o.push({ id: 0x7e, name: 'Vertania-Wald' }, { id: 0x7f, name: 'Mondberg' }, { id: 0x83, name: 'Digda-Höhle' }, { id: 0x8a, name: 'Felstunnel' }, { id: 0x8c, name: 'Pokémon-Turm' }, { id: 0x88, name: 'Safari-Zone' }, { id: 0x8e, name: 'Kraftwerk' }, { id: 0x8b, name: 'Seeschauminseln' }, { id: 0x87, name: 'Pokémon-Villa' }, { id: 0x84, name: 'Siegesstraße' });
    return o;
  }, []);
  return (
    <div className="row small">
      <span className="muted">Begegnung verpasst (geflohen/besiegt)?</span>
      <select value={id} onChange={(e) => setId(e.target.value)}>
        <option value="">Gebiet wählen…</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      <button className="small secondary" disabled={!id} onClick={() => { const o = options.find((x) => x.id === +id)!; act({ type: 'fail', locationId: o.id, location: o.name }); setId(''); }}>Eintragen</button>
    </div>
  );
}

function Teams({ run, you }: { run: RunState; you: Slot }) {
  return (
    <div className="teams">
      {[you, other(you)].map((s) => {
        const save = run.players[s]?.save;
        return (
          <div key={s} className="team">
            <h3>{playerName(run, s)}{s === you ? ' (du)' : ''}</h3>
            {!save ? <p className="muted">Noch kein Spielstand.</p> : (
              <>
                <p className="small muted">
                  Trainer {save.trainer.name} (ID {String(save.trainer.id).padStart(5, '0')}) · Spielzeit {save.playTime.h}:{String(save.playTime.m).padStart(2, '0')} · {save.money} ₽ · Orden {save.badges.filter(Boolean).length}/8 · Pokédex {save.dexOwned} gefangen / {save.dexSeen} gesehen
                  {run.rules.levelCap && <> · Level-Cap {LEVEL_CAPS[Math.min(save.badges.filter(Boolean).length, 8)]} ({CAP_NAMES[Math.min(save.badges.filter(Boolean).length, 8)]})</>}
                </p>
                {save.team.map((m) => <MonCard key={m.pid} m={m} />)}
                {save.boxes.length > 0 && <p className="small muted">Boxen: {save.boxes.map((m) => m.nickname).join(', ')}</p>}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

function MonCard({ m }: { m: Mon }) {
  const st = m.stats;
  return (
    <div className={`card ${m.fainted ? 'dead' : ''}`}>
      <img src={sprite(m.dex, m.shiny)} alt="" />
      <div>
        <b>{m.nickname}</b> {m.shiny && '✨'} <span className="muted">{m.species} · Lv {m.level} · {m.types.join('/')} · {m.nature}</span>
        {st && <div className="hp"><div style={{ width: `${(100 * (m.hp ?? 0)) / st.maxHp}%` }} /></div>}
        {st && <div className="small">KP {m.hp}/{st.maxHp} · Ang {st.atk} · Vert {st.def} · SpAng {st.spa} · SpVert {st.spd} · Init {st.spe}</div>}
        <div className="small muted">DVs {m.ivs.hp}/{m.ivs.atk}/{m.ivs.def}/{m.ivs.spa}/{m.ivs.spd}/{m.ivs.spe} · Fundort {m.metLocation} (Lv {m.metLevel})</div>
        <div className="small">{m.moves.join(' · ')}</div>
      </div>
    </div>
  );
}

function RulesPanel({ run, act }: { run: RunState; act: (a: Action) => void }) {
  const r = run.rules;
  const toggle = (k: keyof typeof r, label: string, desc: string) => (
    <label className="rule"><input type="checkbox" checked={r[k]} onChange={(e) => act({ type: 'rules', rules: { [k]: e.target.checked } })} /><span><b>{label}</b><br /><span className="small muted">{desc}</span></span></label>
  );
  return (
    <div className="rules">
      <h3>Grundregeln (immer aktiv)</h3>
      <ol className="small">
        <li>Pro Gebiet zählt nur die <b>erste Begegnung</b>. Was ihr dort fangt, ist miteinander <b>seelenverlinkt</b>.</li>
        <li>Wird ein Pokémon besiegt, ist es <b>tot</b> – und sein Seelenpartner stirbt mit. Beide kommen dauerhaft in die Box.</li>
        <li>Verpasst einer die Begegnung (geflohen, besiegt, nicht gefangen), ist das Gebiet <b>für beide</b> verloren.</li>
        <li>Verlinkte Paare kommen nur <b>gemeinsam</b> ins Team oder in die Box.</li>
        <li>Ein Team-Wipe bei einem Spieler beendet den Run für beide.</li>
      </ol>
      <h3>Optionale Regeln</h3>
      {toggle('primaryTypeClause', 'Primärtyp-Klausel', 'Kein Primärtyp darf in beiden Teams zusammen doppelt vorkommen.')}
      {toggle('levelCap', 'Level-Cap', 'Kein Pokémon über dem höchsten Level des nächsten Arenaleiters.')}
      {toggle('needBalls', 'Erst ab Pokébällen', 'Begegnungen zählen erst, wenn man Pokébälle in der Tasche hat (wird live erkannt).')}
      {toggle('nicknames', 'Spitznamen-Pflicht', 'Jedes Pokémon bekommt einen Spitznamen.')}
      {toggle('dupesClause', 'Dupes-Klausel', 'Bereits gefangene Entwicklungsreihen dürfen neu begegnet werden (manuell entscheiden).')}
      {toggle('shinyClause', 'Shiny-Klausel', 'Shinys dürfen immer gefangen werden und zählen nicht als Begegnung.')}
      <p className="small muted">Erkennung: Die App liest nach jedem Speichern im Spiel Team und Boxen aus. Fundort = Gebiet. Läuft das Spiel im Emulator der App, liest sie zusätzlich alle 2 Sekunden den Arbeitsspeicher: K.O.s zählen sofort als Tod, die erste wilde Begegnung pro Gebiet wird erkannt, und wird sie nicht gefangen (nächster Kampf oder Speichern), ist das Gebiet verpasst. Falsch erkannt? Mit „Doch nicht verpasst“ bzw. „Tod zurücknehmen“ korrigieren.</p>
      <button className="danger" onClick={() => confirm('Wirklich einen neuen Run starten? Alle Links werden gelöscht.') && act({ type: 'reset' })}>Neuen Run starten</button>
    </div>
  );
}
