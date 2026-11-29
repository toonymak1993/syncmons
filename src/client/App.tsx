import { useEffect, useMemo, useRef, useState } from 'react';
import { Connection, PeerLink } from './net';
import { getFile, putFile, delFile, listKeys } from './storage';
import { parseSave, type Mon, type SaveSummary } from '../shared/save';
import { randomizeRom, romFingerprint, type RandomizerOptions } from '../shared/randomizer';
import { addToParty, memoryFromState, partyMonBytes, readLive, readPos, removeFromParty, type LiveSnapshot, type PlayerPos } from '../shared/live';
import { locationName } from '../shared/locations';
import { CAP_NAMES, LEVEL_CAPS, currentTeam, newSeed, playerName, type Action, type Encounter, type MonRef, type RunState, type Slot } from '../shared/run';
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
  const [myPos, setMyPos] = useState<PlayerPos | null>(null);
  const [partnerPos, setPartnerPos] = useState<{ pos: PlayerPos | null; at: number } | null>(null);
  const ice = useRef<RTCIceServer[] | undefined>(undefined);
  const restoreRef = useRef<((pid: number) => Promise<string>) | null>(null);
  const [graves, setGraves] = useState<number[]>([]);
  const refreshGraves = () => listKeys().then((k) => setGraves(k.filter((x) => x.startsWith('grave-')).map((x) => Number(x.slice(6)))));
  useEffect(() => { refreshGraves(); }, []);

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
      else if (m.t === 'pos') setPartnerPos({ pos: m.pos, at: Date.now() });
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
      <NewVersionBanner />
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
          <h3>Dein Bildschirm <BattleBadge run={run} slot={you} /> <WhereBadge me={myPos} other={partnerPos?.pos ?? null} name={playerName(run, partner)} /></h3>
          <DeathOverlay run={run} />
          <EmulatorPane overlay={<GhostLayer viewer={myPos} ghost={partnerPos?.pos ?? null} name={playerName(run, partner)} color="b" />}
            onPos={(p) => { setMyPos(p); conn.current?.send({ t: 'pos', pos: p }); }}
            onSave={sendSave} onLive={sendLive} onStream={onStream} knownPids={currentTeam(run, you).map((m) => m.pid)}
            eventCount={run.log.length} random={run.rules.random} onRom={(hash, name) => conn.current?.send({ t: 'rom', hash, name })}
            deadPids={Object.values(run.encounters).filter((e) => e.dead && e[you]).map((e) => e[you]!.pid)}
            autoRemove={run.rules.autoRemove !== false} act={act} restoreRef={restoreRef} onGravesChanged={refreshGraves} />
        </section>
        <section className="screen">
          <h3>Bildschirm von {playerName(run, partner)} <BattleBadge run={run} slot={partner} />{partnerPos?.pos && <span className="tag">📍 {locationName(partnerPos.pos.mapsec)}</span>}</h3>
          <DeathOverlay run={run} />
          <PartnerScreen overlay={<GhostLayer viewer={partnerPos?.pos ?? null} ghost={myPos} name={playerName(run, you)} color="a" />} stream={remote} frame={frameUrl} online={!!run.players[partner]?.online} />
        </section>
      </div>

      <Warnings run={run} you={you} />

      <nav className="tabs">
        {([['links', 'Seelenlinks'], ['teams', 'Teams'], ['rules', 'Regeln'], ['log', 'Verlauf']] as const).map(([k, l]) => (
          <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </nav>
      {tab === 'links' && <Links run={run} you={you} act={act} graves={graves} restore={async (pid) => { const r = await (restoreRef.current?.(pid) ?? Promise.resolve('Emulator läuft nicht.')); if (r) alert(r); }} />}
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

interface EmuProps {
  overlay: React.ReactNode;
  onPos: (p: PlayerPos | null) => void;
  eventCount: number;
  random?: RandomizerOptions & { enabled: boolean };
  onRom: (hash: string, name: string) => void;
  onSave: (s: SaveSummary) => void; onLive: (l: LiveSnapshot) => void; onStream: (s: MediaStream) => void; knownPids: number[];
  deadPids: number[]; autoRemove: boolean; act: (a: Action) => void;
  restoreRef: React.RefObject<((pid: number) => Promise<string>) | null>; onGravesChanged: () => void;
}
function EmulatorPane({ overlay, onPos, eventCount, random, onRom, onSave, onLive, onStream, knownPids, deadPids, autoRemove, act, restoreRef, onGravesChanged }: EmuProps) {
  // Aktuelle Props für die Intervall-Callbacks
  const props = useRef({ deadPids, autoRemove, act, onGravesChanged });
  props.current = { deadPids, autoRemove, act, onGravesChanged };
  // Ist die Kampf-Erkennung (gMain.inBattle) verlässlich? Wird beim ersten Kampf geprüft.
  const battleFlag = useRef<{ trusted?: boolean; lastEnemy?: number; checks: number }>({ checks: 0 });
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
  const [liveStatus, setLiveStatus] = useState('');
  const [pad, setPad] = useState('');
  const [randInfo, setRandInfo] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);
  const lastHash = useRef(0);

  const [resume, setResume] = useState<{ at: number; rom: string } | null>(null);
  const [useResume, setUseResume] = useState(true);
  useEffect(() => {
    getFile('rom').then((r) => r && setRom(r));
    getFile('sav').then((s) => s && setSav(s));
    getFile('state').then((st) => { if (st) { const [rom, at] = st.name.split('|'); setResume({ rom, at: Number(at) }); } });
  }, []);

  // Automatische Sicherung des kompletten Spielzustands (Savestate): alle 30 s, bei jedem Ereignis im Run
  // und wenn der Tab in den Hintergrund geht. Nach F5 geht es genau dort weiter.
  const romName = useRef('');
  // Name des tatsächlich gespielten Spiels (mit Seed, falls randomisiert) – daran hängen Sicherungen
  const playName = rom ? (random?.enabled ? `${rom.name}#${random.seed}` : rom.name) : '';
  romName.current = playName;
  const snapshot = () => {
    const w = frame.current?.contentWindow as (Window & { getState?: () => Uint8Array | null }) | null;
    const st = w?.getState?.();
    if (!st) return;
    const at = Date.now();
    putFile('state', { name: `${romName.current}|${at}`, data: st.slice().buffer });
    setLastAuto(at);
  };
  const [lastAuto, setLastAuto] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(snapshot, 30_000);
    const onHide = () => { if (document.visibilityState === 'hidden') snapshot(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', snapshot);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', snapshot); };
  }, [running]);
  useEffect(() => { if (running) { const t = setTimeout(snapshot, 1500); return () => clearTimeout(t); } }, [eventCount]);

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
      if (!st) { setLiveStatus('Live: Emulator liefert noch keinen Speicher'); return; }
      const mem = memoryFromState(st);
      if (!mem) { setLiveStatus(`Live: unbekanntes Savestate-Format (${st.length} Byte)`); return; }
      const live = readLive(mem, { knownPids: known.current, watchPids: recentWild.current, playerOtId: otId.current });
      setLiveStatus(live.team.length
        ? `Live: ${live.team.length} Pokémon im Team erkannt${live.enemy ? ` · ${live.wild ? 'wilder' : 'Trainer-'}Gegner ${live.enemy.species}` : ''}${live.hasBalls === false ? ' · keine Pokébälle' : ''}`
        : 'Live: noch kein Team im Speicher gefunden');
      if (live.playerOtId !== undefined) otId.current = live.playerOtId;
      if (live.enemy && live.wild && !recentWild.current.includes(live.enemy.pid)) recentWild.current = [live.enemy.pid, ...recentWild.current].slice(0, 6);
      const sig = JSON.stringify([live.team.map((m) => [m.pid, m.hp, m.level, m.species, m.nickname, m.moves]), live.enemy && [live.enemy.pid, live.enemy.hp], live.wild, live.found.map((m) => m.pid), live.hasBalls]);
      // Kampf-Flag prüfen: Nach einem neuen Gegner muss "im Kampf" innerhalb weniger Sekunden gesetzt sein
      const bf = battleFlag.current;
      if (live.enemy && live.enemy.pid !== bf.lastEnemy) { bf.lastEnemy = live.enemy.pid; bf.checks = 4; }
      if (bf.checks > 0) {
        if (live.inBattle) { bf.trusted = true; bf.checks = 0; }
        else if (--bf.checks === 0 && !bf.trusted) bf.trusted = false;
      }
      // Tote Pokémon (eigene und Seelenpartner) automatisch aus dem Team nehmen – nie während eines Kampfes
      const { deadPids: dead, autoRemove: auto } = props.current;
      const doomed = live.team.filter((m) => dead.includes(m.pid));
      if (doomed.length && auto && !live.inBattle) {
        if (bf.trusted === false) setLiveStatus((x) => x + ' · Kampf-Erkennung passt nicht zu deiner Spielversion – tote Pokémon bitte selbst in die Box legen');
        else if (bf.trusted !== true) setLiveStatus((x) => x + ' · Tote werden entfernt, sobald der erste Kampf erkannt wurde');
        else {
          const st2 = w?.getState?.();
          if (st2) {
            for (const m of doomed) { const b = partyMonBytes(st2, m.pid); if (b) putFile(`grave-${m.pid}`, { name: m.nickname, data: b.slice().buffer }); }
            const res = removeFromParty(st2, doomed.map((m) => m.pid));
            if (res.ok) {
              (w as unknown as { loadState: (b: Uint8Array) => void }).loadState(res.state);
              props.current.act({ type: 'removed', names: res.changed.map((m) => `${m.nickname} (${m.species})`) });
              props.current.onGravesChanged();
              lastLive.current = '';
              return;
            }
            setLiveStatus((x) => `${x} · Entfernen nicht möglich: ${res.reason}`);
          }
        }
      }
      if (sig === lastLive.current) return;
      lastLive.current = sig;
      onLiveRef.current(live);
    }, 2000);
    return () => clearInterval(id);
  }, [running]);

  // Position 4x pro Sekunde (für den Geist beim Partner); nur Änderungen senden
  const onPosRef = useRef(onPos);
  onPosRef.current = onPos;
  useEffect(() => {
    if (!running) return;
    let last = '';
    const id = setInterval(() => {
      const w = frame.current?.contentWindow as (Window & { getState?: () => Uint8Array | null }) | null;
      const st = w?.getState?.();
      const mem = st && memoryFromState(st);
      const pos = mem ? readPos(mem) : null;
      const sig = JSON.stringify(pos);
      if (sig !== last) { last = sig; onPosRef.current(pos); }
    }, 250);
    return () => clearInterval(id);
  }, [running]);

  // Gesichertes Pokémon zurück ins Team holen
  useEffect(() => {
    restoreRef.current = async (pid: number) => {
      const w = frame.current?.contentWindow as (Window & { getState?: () => Uint8Array | null; loadState?: (b: Uint8Array) => void }) | null;
      if (!running || !w?.getState) return 'Starte zuerst das Spiel im Emulator.';
      const g = await getFile(`grave-${pid}`);
      if (!g) return 'Keine Sicherung gefunden.';
      const st = w.getState();
      if (!st) return 'Emulator liefert keinen Speicher.';
      const res = addToParty(st, new Uint8Array(g.data));
      if (!res.ok) return `Geht gerade nicht: ${res.reason}`;
      w.loadState!(res.state);
      await delFile(`grave-${pid}`);
      props.current.onGravesChanged();
      props.current.act({ type: 'removed', names: [g.name], restored: true });
      return '';
    };
    return () => { restoreRef.current = null; };
  }, [running, restoreRef]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type === 'gamepad') { setPad(e.data.connected ? String(e.data.id).replace(/\(.*\)/, '').trim() || 'Controller' : ''); return; }
      if (e.data?.type !== 'emu-started') return;
      setStatus('Spiel läuft. Speichere im Spiel, damit dein Team synchronisiert wird.');
      const w = frame.current?.contentWindow as (Window & { getCanvas?: () => HTMLCanvasElement | null; loadState?: (b: Uint8Array) => void }) | null;
      // Automatische Sicherung fortsetzen
      if (resumeRef.current) {
        getFile('state').then((st) => {
          if (!st || !st.name.startsWith(romName.current + '|')) return;
          try { w?.loadState?.(new Uint8Array(st.data)); setStatus(`Weitergespielt ab der Sicherung von ${new Date(Number(st.name.split('|')[1])).toLocaleTimeString('de-DE')}.`); }
          catch { setStatus('Sicherung konnte nicht geladen werden – Start mit dem Spielstand.'); }
        });
      }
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
    // Neuer Spielstand oder neue ROM: alte automatische Sicherung nicht mehr verwenden
    if (!running) { await delFile('state'); setResume(null); }
    if (kind === 'rom') setRom(v); else { setSav(v); lastHash.current = 0; pushSave(new Uint8Array(v.data), 'Hochgeladen'); }
  };

  const resumeRef = useRef(false);
  const start = () => {
    if (!rom) return;
    resumeRef.current = useResume && !!resume && resume.rom === playName;
    romFingerprint(rom.data).then((h) => onRom(h, rom.name));
    let data = rom.data;
    if (random?.enabled) {
      try {
        const res = randomizeRom(rom.data, random);
        data = res.rom.buffer as ArrayBuffer;
        setRandInfo(`🎲 Randomizer aktiv (Seed ${random.seed}): ${res.report.wildAreas} Gebiete, ${res.report.trainers} Trainer${res.report.starters.length ? ', Starter gewürfelt' : ''}${res.report.warnings.length ? ' · ' + res.report.warnings.join(' ') : ''}`);
      } catch (e) {
        setRandInfo(`⚠️ Randomizer fehlgeschlagen: ${(e as Error).message} – Spiel startet original.`);
      }
    }
    setRunning(true);
    setStatus('Emulator lädt …');
    const f = frame.current!;
    const boot = () => (f.contentWindow as Window & { startGame: (r: ArrayBuffer, s?: ArrayBuffer, n?: string) => void }).startGame(data, sav?.data, playName);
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
      <div className={running ? 'screenbox' : 'screenbox hidden'}>
        <iframe ref={frame} src="/emu.html" title="Emulator" allow="gamepad; fullscreen" />
        {running && overlay}
      </div>
      {!running && (
        <div className="setup">
          <label className="file">ROM (.gba){rom ? <b>✓ {rom.name}</b> : <span className="muted">nicht gewählt</span>}<input type="file" accept=".gba,.zip,.7z" onChange={(e) => pick(e, 'rom')} /></label>
          <label className="file">Spielstand (.sav, optional){sav ? <b>✓ {sav.name}</b> : <span className="muted">neues Spiel</span>}<input type="file" accept=".sav,.srm" onChange={(e) => pick(e, 'sav')} /></label>
          <div className="row">
            <button disabled={!rom} onClick={start}>▶ {resume && useResume && playName === resume.rom ? 'Weiterspielen' : 'Spiel starten'}</button>
            {sav && <button className="secondary" onClick={() => { delFile('sav'); setSav(null); }}>Spielstand vergessen</button>}
          </div>
          {random?.enabled && <p className="small">🎲 Randomizer an (Seed {random.seed}): wilde Pokémon, Starter und Trainer werden beim Start gewürfelt – bei euch beiden gleich.</p>}
          {resume && playName === resume.rom && (
            <label className="row small"><input type="checkbox" checked={useResume} onChange={(e) => setUseResume(e.target.checked)} />
              Automatische Sicherung von {new Date(resume.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })} fortsetzen</label>
          )}
          <p className="muted small">Die Dateien werden nur in deinem Browser gespeichert. Du kannst auch ohne Emulator spielen und nur den Spielstand hochladen.</p>
        </div>
      )}
      <div className="status">
        <span className="muted small">{status}{running && liveStatus ? <><br />{liveStatus}</> : null}{running && lastAuto ? <><br />Automatisch gesichert: {new Date(lastAuto).toLocaleTimeString('de-DE')}</> : null}{running && pad ? <><br />🎮 {pad} verbunden</> : null}{running && randInfo ? <><br />{randInfo}</> : null}</span>
        {running && <button className="secondary small" onClick={download}>Spielstand herunterladen</button>}
        {running && <label className="secondary small filebtn">Spielstand prüfen<input type="file" accept=".sav" onChange={(e) => pick(e, 'sav')} /></label>}
      </div>
    </div>
  );
}

function PartnerScreen({ overlay, stream, frame, online }: { overlay: React.ReactNode; stream: MediaStream | null; frame: { url: string; at: number } | null; online: boolean }) {
  const v = useRef<HTMLVideoElement>(null);
  const [, tick] = useState(0);
  useEffect(() => { if (v.current) v.current.srcObject = stream; }, [stream]);
  useEffect(() => { const id = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(id); }, []);
  const relay = frame && Date.now() - frame.at < 3000;
  return (
    <div className="emu">
      {relay || stream ? (
        <div className="screenbox">
          {relay ? <img className="relay" src={frame.url} alt="Bildschirm des Partners" title="Über den Server übertragen (direkte Verbindung nicht möglich)" /> : <video ref={v} autoPlay playsInline muted />}
          {overlay}
        </div>
      ) : <div className="placeholder">{online ? 'Partner ist da, Spiel läuft noch nicht.' : 'Partner ist nicht verbunden.'}</div>}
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

function Links({ run, you, act, graves, restore }: { run: RunState; you: Slot; act: (a: Action) => void; graves: number[]; restore: (pid: number) => void }) {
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
                {!e.dead && e[you] && e[you]!.where !== 'team' && graves.includes(e[you]!.pid) && <button className="small" onClick={() => restore(e[you]!.pid)}>Zurück ins Team holen</button>}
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
  const toggle = (k: Exclude<keyof typeof r, 'random'>, label: string, desc: string) => (
    <label className="rule"><input type="checkbox" checked={r[k] !== false} onChange={(e) => act({ type: 'rules', rules: { [k]: e.target.checked } })} /><span><b>{label}</b><br /><span className="small muted">{desc}</span></span></label>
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
      <RandomizerPanel run={run} act={act} />
      <h3>Optionale Regeln</h3>
      {toggle('primaryTypeClause', 'Primärtyp-Klausel', 'Kein Primärtyp darf in beiden Teams zusammen doppelt vorkommen.')}
      {toggle('levelCap', 'Level-Cap', 'Kein Pokémon über dem höchsten Level des nächsten Arenaleiters.')}
      {toggle('needBalls', 'Erst ab Pokébällen', 'Begegnungen zählen erst, wenn man Pokébälle in der Tasche hat (wird live erkannt).')}
      {toggle('autoRemove', 'Tote automatisch entfernen', 'Stirbt ein Pokémon oder sein Seelenpartner, nimmt die App es nach dem Kampf aus deinem Team im Emulator. Eine Sicherung bleibt in deinem Browser („Zurück ins Team holen“).')}
      {toggle('nicknames', 'Spitznamen-Pflicht', 'Jedes Pokémon bekommt einen Spitznamen.')}
      {toggle('dupesClause', 'Dupes-Klausel', 'Bereits gefangene Entwicklungsreihen dürfen neu begegnet werden (manuell entscheiden).')}
      {toggle('shinyClause', 'Shiny-Klausel', 'Shinys dürfen immer gefangen werden und zählen nicht als Begegnung.')}
      <p className="small muted">Erkennung: Die App liest nach jedem Speichern im Spiel Team und Boxen aus. Fundort = Gebiet. Läuft das Spiel im Emulator der App, liest sie zusätzlich alle 2 Sekunden den Arbeitsspeicher: K.O.s zählen sofort als Tod, die erste wilde Begegnung pro Gebiet wird erkannt, und wird sie nicht gefangen (nächster Kampf oder Speichern), ist das Gebiet verpasst. Stirbt ein Paar, zeigt die App das bei euch beiden groß im Bild und nimmt die toten Pokémon nach dem Kampf aus dem Team (Sicherung bleibt im Browser). Der komplette Spielzustand wird alle 30 Sekunden und bei jedem Ereignis automatisch gesichert. Falsch erkannt? Mit „Doch nicht verpasst“, „Tod zurücknehmen“ und „Zurück ins Team holen“ korrigieren.</p>
      <button className="danger" onClick={() => confirm('Wirklich einen neuen Run starten? Alle Links werden gelöscht.') && act({ type: 'reset' })}>Neuen Run starten</button>
    </div>
  );
}

// Hinweis, wenn eine neue Version online ist (Seite wurde vor dem Update geöffnet)
function NewVersionBanner() {
  const [outdated, setOutdated] = useState(false);
  useEffect(() => {
    const mine = [...document.scripts].map((x) => x.src.match(/assets\/index-[^/]+\.js/)?.[0]).find(Boolean);
    if (!mine) return;
    const id = setInterval(async () => {
      try {
        const html = await fetch('/?v=' + Date.now(), { cache: 'no-store' }).then((r) => r.text());
        const now = html.match(/assets\/index-[^/"]+\.js/)?.[0];
        if (now && now !== mine) setOutdated(true);
      } catch { /* offline */ }
    }, 60_000);
    return () => clearInterval(id);
  }, []);
  if (!outdated) return null;
  return <div className="warnings"><span>🔄 Eine neue Version der App ist online. <button className="small" onClick={() => location.reload()}>Jetzt neu laden</button> (vorher im Spiel speichern)</span></div>;
}

// Großer Hinweis im Bildschirm, wenn ein Seelen-Paar stirbt (bei beiden Spielern)
function DeathOverlay({ run }: { run: RunState }) {
  const seen = useRef<Set<number> | null>(null);
  const [msg, setMsg] = useState<{ title: string; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    const dead = Object.values(run.encounters).filter((e) => e.dead);
    if (!seen.current) { seen.current = new Set(dead.map((e) => e.locationId)); return; }
    for (const e of dead) {
      if (seen.current.has(e.locationId)) continue;
      seen.current.add(e.locationId);
      const by = e.dead!.by, victim = e[by], partner = e[by === 'A' ? 'B' : 'A'];
      setMsg({
        title: `💀 ${victim?.nickname ?? 'Ein Pokémon'} ist gefallen`,
        text: partner ? `${partner.nickname} (${playerName(run, by === 'A' ? 'B' : 'A')}) stirbt mit, weil sein Seelenpartner tot ist.` : `${e.location} – kein Seelenpartner betroffen.`,
      });
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setMsg(null), 10000);
    }
  }, [run]);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!msg) return null;
  return <div className="death" onClick={() => setMsg(null)}><b>{msg.title}</b><span>{msg.text}</span></div>;
}

function RandomizerPanel({ run, act }: { run: RunState; act: (a: Action) => void }) {
  const cfg = run.rules.random ?? { enabled: false, seed: newSeed(), wild: true, starters: true, trainers: true, noLegendaries: true, similarStrength: true };
  const set = (patch: Partial<typeof cfg>) => act({ type: 'rules', rules: { random: { ...cfg, ...patch } } });
  const box = (k: 'wild' | 'starters' | 'trainers' | 'noLegendaries' | 'similarStrength', label: string) => (
    <label className="row small"><input type="checkbox" disabled={!cfg.enabled} checked={cfg[k]} onChange={(e) => set({ [k]: e.target.checked })} />{label}</label>
  );
  return (
    <>
      <h3>🎲 Randomizer</h3>
      <label className="rule"><input type="checkbox" checked={cfg.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <span><b>Spiel beim Start randomisieren</b><br /><span className="small muted">Läuft in eurem Browser. Gleicher Seed + gleiche Original-ROM = bei euch beiden exakt dasselbe Spiel. Nur vor dem Start ändern – danach müssen beide neu starten.</span></span></label>
      <div className="row">{box('wild', 'Wilde Pokémon')}{box('starters', 'Starter')}{box('trainers', 'Trainer-Teams')}{box('noLegendaries', 'Keine Legendären')}{box('similarStrength', 'Ähnliche Stärke')}</div>
      <div className="row small"><span>Seed: <b>{cfg.seed}</b></span><button className="small secondary" disabled={!cfg.enabled} onClick={() => confirm('Neuen Seed würfeln? Das ergibt ein ganz anderes Spiel – nur vor dem Start machen.') && set({ seed: newSeed() })}>Neu würfeln</button></div>
    </>
  );
}

// Geist des anderen Spielers im Spielbild. Die Kamera folgt im Spiel immer dem Spieler:
// Dessen Figur (16x32) steht auf dem GBA-Bildschirm (240x160) bei x=112, y=64.
function GhostLayer({ viewer, ghost, name, color }: { viewer: PlayerPos | null; ghost: PlayerPos | null; name: string; color: 'a' | 'b' }) {
  if (!viewer || !ghost || viewer.inBattle || ghost.inBattle) return null;
  if (viewer.group !== ghost.group || viewer.num !== ghost.num) return null;
  const x = 112 + (ghost.x - viewer.x) * 16, y = 64 + (ghost.y - viewer.y) * 16;
  if (x < -16 || x > 240 || y < -32 || y > 160) return null;
  const flip = ghost.facing === 4 ? 'scaleX(-1)' : undefined;
  return (
    <div className={`ghost ghost-${color}`} style={{ left: `${(x / 240) * 100}%`, top: `${(y / 160) * 100}%`, width: `${(16 / 240) * 100}%`, height: `${(32 / 160) * 100}%` }}>
      <span className="ghost-name">{name}</span>
      <svg viewBox="0 0 16 32" style={{ transform: flip }} aria-hidden="true">
        {/* Trainer-Silhouette: Mütze, Kopf, Körper, Beine */}
        <path d="M4 9h8v-2h-1v-1h-6v1h-1z M3 10h10v2h-1v4h-8v-4h-1z M4 16h8v1h1v6h-1v3h-3v-3h-2v3h-3v-3h-1v-6h1z" />
        {ghost.facing === 1 && <path d="M6 13h1v1h-1z M9 13h1v1h-1z" className="eyes" />}
        {ghost.facing === 3 || ghost.facing === 4 ? <path d="M5 13h1v1h-1z" className="eyes" /> : null}
      </svg>
    </div>
  );
}

function WhereBadge({ me, other, name }: { me: PlayerPos | null; other: PlayerPos | null; name: string }) {
  if (!other) return null;
  const same = me && me.group === other.group && me.num === other.num;
  return <span className="tag">{same ? `👻 ${name} ist hier` : `📍 ${name}: ${locationName(other.mapsec)}`}</span>;
}
