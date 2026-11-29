// Live-Auslesen des Arbeitsspeichers aus einem mGBA-Savestate (EmulatorJS getState()).
// Aufbau (geprüft): optionaler RetroArch-Kopf "RASTATE" + Block "MEM ", darin der mGBA-Zustand:
//   0x19000 IWRAM (32 KB), 0x21000 EWRAM (256 KB).
// Adressen FeuerRot/BlattGrün (pret/pokefirered), werden vor der Nutzung geprüft.
import { parseMon, type Mon } from './save';

const MGBA_IWRAM = 0x19000;
const MGBA_EWRAM = 0x21000;
const PLAYER_PARTY = 0x24284; // gPlayerParty (EWRAM-Offset)
const ENEMY_PARTY = 0x2402c; // gEnemyParty = gPlayerParty - 600
const SB1_PTR = 0x5008; // gSaveBlock1Ptr (IWRAM-Offset)
const SB2_PTR = 0x500c; // gSaveBlock2Ptr
const PARTY_COUNT = 0x24029; // gPlayerPartyCount (EWRAM-Offset)
const MAIN_IN_BATTLE = 0x30f0 + 0x439; // gMain.inBattle (Bit 1), IWRAM-Offset

export interface LiveSnapshot {
  team: Mon[];
  enemy?: Mon; // erstes gegnerisches Pokémon (Kampf läuft oder lief zuletzt)
  wild: boolean; // gegnerisches Pokémon ist wild (OT = Spieler)
  hasBalls?: boolean; // undefined = unbekannt
  found: Mon[]; // gesuchte Pokémon (z. B. gerade gefangen und in die Box geschickt)
  playerOtId?: number;
  inBattle?: boolean;
}

export interface Memory {
  ewram: Uint8Array;
  iwram: Uint8Array;
}

export function memoryFromState(state: Uint8Array): Memory | null {
  let base = 0;
  const tag = (o: number) => String.fromCharCode(...state.subarray(o, o + 4));
  if (String.fromCharCode(...state.subarray(0, 7)) === 'RASTATE') {
    // Blöcke ab 8: [tag(4)][größe(4)][daten…], 8-Byte-ausgerichtet
    let o = 8;
    base = -1;
    while (o + 8 <= state.length) {
      const size = new DataView(state.buffer, state.byteOffset + o + 4, 4).getUint32(0, true);
      if (tag(o) === 'MEM ') { base = o + 8; break; }
      o += 8 + ((size + 7) & ~7);
    }
    if (base < 0) return null;
  }
  if (state.length < base + MGBA_EWRAM + 0x40000) return null;
  return { iwram: state.subarray(base + MGBA_IWRAM, base + MGBA_IWRAM + 0x8000), ewram: state.subarray(base + MGBA_EWRAM, base + MGBA_EWRAM + 0x40000) };
}

let partyOffset = PLAYER_PARTY;
let scanTick = 0;

// Sucht ein Team: Kette gültiger 100-Byte-Strukturen, davor (600 Byte) das gegnerische Team oder Nullen.
function scanParty(ewram: Uint8Array): number | null {
  const dv = new DataView(ewram.buffer, ewram.byteOffset, ewram.byteLength);
  for (let o = 600; o + 100 <= ewram.length; o += 4) {
    if (!dv.getUint32(o, true) || !dv.getUint32(o + 4, true)) continue;
    const t = readParty(ewram, o);
    if (!t.length) continue;
    if (o >= 100 && readParty(ewram, o - 100).length) continue; // nicht der Anfang
    const before = ewram.subarray(o - 600, o - 500);
    if (before.every((b) => b === 0) || parseMon(ewram, o - 600, true, 'team', 0)) return o;
  }
  return null;
}

function readParty(ewram: Uint8Array, off: number): Mon[] {
  const out: Mon[] = [];
  for (let i = 0; i < 6; i++) {
    const m = parseMon(ewram, off + i * 100, true, 'team', i);
    if (!m) break;
    if (m.level < 1 || m.level > 100 || !m.stats?.maxHp || (m.hp ?? 0) > m.stats.maxHp) return [];
    out.push(m);
  }
  return out;
}

// Falls die Adresse nicht passt (andere Version/ROM-Hack): Team über bekannte PIDs im Speicher suchen
function locateParty(ewram: Uint8Array, knownPids: number[]): number | null {
  const dv = new DataView(ewram.buffer, ewram.byteOffset, ewram.byteLength);
  const want = new Set(knownPids);
  for (let o = 0; o + 600 <= ewram.length; o += 4) {
    if (!want.has(dv.getUint32(o, true))) continue;
    const t = readParty(ewram, o);
    if (t.length) {
      // auf den Anfang des Teams zurückgehen
      let start = o;
      while (start >= 100 && readParty(ewram, start - 100).length) start -= 100;
      return start;
    }
  }
  return null;
}

function ptr(iwram: Uint8Array, off: number): number | null {
  const v = new DataView(iwram.buffer, iwram.byteOffset + off, 4).getUint32(0, true);
  return v >= 0x02000000 && v < 0x02040000 - 0x1000 ? v - 0x02000000 : null;
}

/** Sucht ein Box-Pokémon (80 Byte) mit dieser PID irgendwo im EWRAM (PC-Speicher liegt dort). */
export function findBoxMon(ewram: Uint8Array, pid: number, exclude: number[] = []): Mon | null {
  const dv = new DataView(ewram.buffer, ewram.byteOffset, ewram.byteLength);
  for (let o = 0; o + 80 <= ewram.length; o += 4) {
    if (dv.getUint32(o, true) !== pid || exclude.some((x) => o >= x && o < x + 600)) continue;
    const m = parseMon(ewram, o, false, 'box', 0);
    if (m) return m;
  }
  return null;
}

export function readLive(mem: Memory, opts: { knownPids?: number[]; watchPids?: number[]; playerOtId?: number } = {}): LiveSnapshot {
  const { ewram, iwram } = mem;
  // Zuerst immer die bekannte Adresse, dann eine früher gefundene
  let team = readParty(ewram, PLAYER_PARTY);
  if (team.length) partyOffset = PLAYER_PARTY;
  else if (partyOffset !== PLAYER_PARTY) team = readParty(ewram, partyOffset);
  if (!team.length && opts.knownPids?.length) {
    const found = locateParty(ewram, opts.knownPids);
    if (found !== null) { partyOffset = found; team = readParty(ewram, found); }
  }
  // Letzter Rückfall (andere Version/Revision): gültige Team-Struktur ohne bekannte PIDs suchen, selten
  if (!team.length && ++scanTick % 10 === 0) {
    const found = scanParty(ewram);
    if (found !== null) { partyOffset = found; team = readParty(ewram, found); }
  }
  const enemyOff = partyOffset - 600;
  const enemy = enemyOff >= 0 ? parseMon(ewram, enemyOff, true, 'team', 0) ?? undefined : undefined;

  // SaveBlock2 (Trainer-ID, Sicherheitsschlüssel) – nur nutzen, wenn die Trainer-ID zum Team passt
  let playerOtId = opts.playerOtId;
  let hasBalls: boolean | undefined;
  const sb1 = ptr(iwram, SB1_PTR), sb2 = ptr(iwram, SB2_PTR);
  if (sb2 !== null) {
    const dv2 = new DataView(ewram.buffer, ewram.byteOffset + sb2, 0xf24);
    const ot = dv2.getUint32(0x0a, true);
    const trusted = team.length ? team.some((m) => m.otId === ot) : playerOtId === undefined || playerOtId === ot;
    if (trusted) {
      playerOtId = ot;
      if (sb1 !== null) {
        const key = dv2.getUint32(0xf20, true) & 0xffff;
        const dv1 = new DataView(ewram.buffer, ewram.byteOffset + sb1, 0x500);
        let balls = 0, sane = true;
        for (let i = 0; i < 13; i++) {
          const id = dv1.getUint16(0x430 + i * 4, true);
          if (!id) continue;
          if (id > 12) sane = false; // Ball-Items haben IDs 1–12
          balls += dv1.getUint16(0x432 + i * 4, true) ^ key;
        }
        if (sane) hasBalls = balls > 0;
      }
    }
  }
  if (playerOtId === undefined && team.length) playerOtId = team[0].otId;

  const found: Mon[] = [];
  for (const pid of opts.watchPids ?? []) {
    if (team.some((m) => m.pid === pid)) continue;
    const m = findBoxMon(ewram, pid, [enemyOff]);
    if (m) found.push(m);
  }
  return { team, enemy, wild: !!enemy && playerOtId !== undefined && enemy.otId === playerOtId, hasBalls, found, playerOtId, inBattle: isInBattle(mem) };
}

export function isInBattle(mem: Memory): boolean {
  return (mem.iwram[MAIN_IN_BATTLE] & 2) !== 0;
}

export type EditResult = { ok: true; state: Uint8Array; changed: Mon[] } | { ok: false; reason: string };

/** Entfernt Pokémon (per PID) aus dem Team im Savestate. Nur außerhalb von Kämpfen und an der bekannten Adresse. */
export function removeFromParty(state: Uint8Array, pids: number[]): EditResult {
  const mem = memoryFromState(state);
  if (!mem) return { ok: false, reason: 'Savestate-Format unbekannt' };
  if (partyOffset !== PLAYER_PARTY) return { ok: false, reason: 'Team liegt nicht an der bekannten Adresse' };
  if (isInBattle(mem)) return { ok: false, reason: 'Kampf läuft' };
  const team = readParty(mem.ewram, PLAYER_PARTY);
  if (mem.ewram[PARTY_COUNT] !== team.length) return { ok: false, reason: 'Teamgröße passt nicht' };
  const keep = team.filter((m) => !pids.includes(m.pid));
  const gone = team.filter((m) => pids.includes(m.pid));
  if (!gone.length) return { ok: false, reason: 'nichts zu entfernen' };
  if (!keep.length) return { ok: false, reason: 'Das letzte Pokémon im Team kann nicht entfernt werden' };
  const bytes = keep.map((m) => mem.ewram.slice(PLAYER_PARTY + m.slot * 100, PLAYER_PARTY + m.slot * 100 + 100));
  mem.ewram.fill(0, PLAYER_PARTY, PLAYER_PARTY + 600);
  bytes.forEach((b, i) => mem.ewram.set(b, PLAYER_PARTY + i * 100));
  mem.ewram[PARTY_COUNT] = keep.length;
  return { ok: true, state, changed: gone };
}

/** Rohdaten (100 Byte) eines Team-Pokémon, z. B. als Sicherung vor dem Entfernen. */
export function partyMonBytes(state: Uint8Array, pid: number): Uint8Array | null {
  const mem = memoryFromState(state);
  if (!mem) return null;
  const team = readParty(mem.ewram, partyOffset);
  const m = team.find((x) => x.pid === pid);
  return m ? mem.ewram.slice(partyOffset + m.slot * 100, partyOffset + m.slot * 100 + 100) : null;
}

/** Hängt ein gesichertes Pokémon wieder ans Team an (z. B. nach "Tod zurücknehmen"). */
export function addToParty(state: Uint8Array, monBytes: Uint8Array): EditResult {
  const mem = memoryFromState(state);
  if (!mem) return { ok: false, reason: 'Savestate-Format unbekannt' };
  if (partyOffset !== PLAYER_PARTY) return { ok: false, reason: 'Team liegt nicht an der bekannten Adresse' };
  if (isInBattle(mem)) return { ok: false, reason: 'Kampf läuft' };
  const team = readParty(mem.ewram, PLAYER_PARTY);
  if (mem.ewram[PARTY_COUNT] !== team.length) return { ok: false, reason: 'Teamgröße passt nicht' };
  if (team.length >= 6) return { ok: false, reason: 'Team ist voll' };
  mem.ewram.set(monBytes, PLAYER_PARTY + team.length * 100);
  mem.ewram[PARTY_COUNT] = team.length + 1;
  const back = readParty(mem.ewram, PLAYER_PARTY);
  return back.length === team.length + 1 ? { ok: true, state, changed: [back[team.length]] } : { ok: false, reason: 'Daten ungültig' };
}

// --- Position des Spielers (für den Geist des Partners) ---
const OBJECT_EVENTS = 0x36e38; // gObjectEvents (EWRAM-Offset), je 0x24 Byte
const PLAYER_AVATAR = 0x37078; // gPlayerAvatar, objectEventId bei +5
const MAP_HEADER = 0x36dfc; // gMapHeader, regionMapSectionId bei +0x14

export interface PlayerPos {
  group: number;
  num: number;
  x: number; // Kartenkoordinaten (Felder)
  y: number;
  facing: number; // 1 runter, 2 hoch, 3 links, 4 rechts
  mapsec: number;
  inBattle: boolean;
}

// gMain.callback2 im Overworld (CB2_Overworld, FR 1.1). Titelbild, Kampf und Vollbild-Menüs haben andere Werte.
const OVERWORLD_CB2 = 0x080565c9;
const MAIN_CB2 = 0x30f4;
// Der Rückblick „Previously on your quest…“ läuft mit demselben Callback. Gemessen (FR 1.1):
// gQuestLogState (0x31748) ist dort 2/3, und kurz vor dem Ende ist nur noch 0x2184c = 0x80 gesetzt.
const QUEST_LOG_STATE = 0x31748;
const QUEST_LOG_FLAG = 0x2184c;

export function readPos(mem: Memory): PlayerPos | null {
  const { ewram, iwram } = mem;
  const cb2 = new DataView(iwram.buffer, iwram.byteOffset, iwram.byteLength).getUint32(MAIN_CB2, true);
  const sb1 = ptr(iwram, SB1_PTR);
  if (sb1 === null) return null;
  const id = ewram[PLAYER_AVATAR + 5];
  if (id > 15) return null;
  const e = new DataView(ewram.buffer, ewram.byteOffset, ewram.byteLength);
  const obj = OBJECT_EVENTS + id * 0x24;
  const x = e.getInt16(obj + 0x10, true) - 7, y = e.getInt16(obj + 0x12, true) - 7;
  // Plausibilität: Koordinaten im SaveBlock1 liegen höchstens ein Feld daneben
  const sx = e.getInt16(sb1, true), sy = e.getInt16(sb1 + 2, true);
  if (Math.abs(sx - x) > 1 || Math.abs(sy - y) > 1) return null;
  const pos = { group: e.getInt8(sb1 + 4), num: e.getInt8(sb1 + 5), x, y, facing: ewram[obj + 0x18] & 0xf, mapsec: ewram[MAP_HEADER + 0x14], inBattle: isInBattle(mem) };
  const ql = ewram[QUEST_LOG_STATE];
  if (ql === 2 || ql === 3 || ewram[QUEST_LOG_FLAG] === 0x80) return null;
  return cb2 === OVERWORLD_CB2 ? pos : null;
}
