// Parser für Gen-3-Spielstände (FireRed/LeafGreen, 128 KB .sav).
// Aufbau: 2 Speicher-Slots à 14 Sektionen (je 4 KB). Der Slot mit dem höheren
// Speicherzähler ist der aktuelle.
import gamedata from './gamedata.json';
import { locationName } from './locations';

const SECTION_SIZE = 0x1000;
const SECTION_DATA = 0xf80;
const SIGNATURE = 0x08012025;

export interface Mon {
  pid: number;
  otId: number;
  speciesIndex: number; // Gen-3-intern
  dex: number; // National Dex
  species: string; // deutscher Name
  types: string[];
  nickname: string;
  otName: string;
  level: number;
  exp: number;
  item: number;
  moves: string[];
  nature: string;
  shiny: boolean;
  gender: 'm' | 'w' | '?';
  metLocationId: number;
  metLocation: string;
  metLevel: number;
  ivs: Stats;
  evs: Stats;
  // nur im Team vorhanden:
  hp?: number;
  stats?: Stats & { maxHp: number };
  status?: number;
  fainted?: boolean;
  isEgg: boolean;
  where: 'team' | 'box';
  box?: number;
  slot: number;
}

export interface Stats {
  hp: number;
  atk: number;
  def: number;
  spe: number;
  spa: number;
  spd: number;
}

export interface SaveSummary {
  game: 'FRLG' | 'RSE' | 'unbekannt';
  trainer: { name: string; id: number; secretId: number; gender: 'm' | 'w' };
  playTime: { h: number; m: number; s: number };
  money: number;
  badges: boolean[];
  dexOwned: number;
  dexSeen: number;
  balls: number; // Pokébälle in der Tasche (FRLG)
  team: Mon[];
  boxes: Mon[];
  saveCounter: number;
}

// --- Zeichensatz (westliche Versionen) ---
const CHARMAP: Record<number, string> = { 0x00: ' ', 0xab: '!', 0xac: '?', 0xad: '.', 0xae: '-', 0xb0: '…', 0xb1: '“', 0xb2: '”', 0xb3: '‘', 0xb4: '’', 0xb5: '♂', 0xb6: '♀', 0xb8: ',', 0xba: '/', 0xf0: ':', 0xf1: 'Ä', 0xf2: 'Ö', 0xf3: 'Ü', 0xf4: 'ä', 0xf5: 'ö', 0xf6: 'ü', 0x1b: 'é', 0x5c: '(', 0x5d: ')' };
for (let i = 0; i < 10; i++) CHARMAP[0xa1 + i] = String(i);
for (let i = 0; i < 26; i++) {
  CHARMAP[0xbb + i] = String.fromCharCode(65 + i);
  CHARMAP[0xd5 + i] = String.fromCharCode(97 + i);
}
export function decodeText(b: Uint8Array): string {
  let s = '';
  for (const c of b) {
    if (c === 0xff) break;
    s += CHARMAP[c] ?? '';
  }
  return s.trim();
}

// Reihenfolge der 4 Unterstrukturen (G=Wachstum, A=Attacken, E=EVs, M=Sonstiges) nach PID % 24
const ORDERS = 'GAEM GAME GEAM GEMA GMAE GMEA AGEM AGME AEGM AEMG AMGE AMEG EGAM EGMA EAGM EAMG EMGA EMAG MGAE MGEA MAGE MAEG MEGA MEAG'.split(' ');

export function parseMon(buf: Uint8Array, off: number, party: boolean, where: Mon['where'], slot: number, box?: number): Mon | null {
  const dv = new DataView(buf.buffer, buf.byteOffset + off, party ? 100 : 80);
  const pid = dv.getUint32(0, true);
  const otId = dv.getUint32(4, true);
  if (pid === 0 && otId === 0) return null;
  const key = (pid ^ otId) >>> 0;
  const dec = new DataView(new ArrayBuffer(48));
  for (let i = 0; i < 48; i += 4) dec.setUint32(i, (dv.getUint32(0x20 + i, true) ^ key) >>> 0, true);
  // Prüfsumme
  let sum = 0;
  for (let i = 0; i < 48; i += 2) sum = (sum + dec.getUint16(i, true)) & 0xffff;
  if (sum !== dv.getUint16(0x1c, true)) return null;

  const order = ORDERS[pid % 24];
  const sub = (c: string) => order.indexOf(c) * 12;
  const g = sub('G'), a = sub('A'), e = sub('E'), m = sub('M');

  const speciesIndex = dec.getUint16(g, true);
  if (speciesIndex === 0 || speciesIndex > 411) return null;
  const dex = (gamedata.internalToNational as Record<string, number>)[speciesIndex] ?? 0;
  const sp = (gamedata.species as Record<string, { de: string; types: string[] }>)[dex];
  const item = dec.getUint16(g + 2, true);
  const exp = dec.getUint32(g + 4, true);
  const moves: string[] = [];
  for (let i = 0; i < 4; i++) {
    const mv = dec.getUint16(a + i * 2, true);
    if (mv) moves.push((gamedata.moves as Record<string, string>)[mv] ?? `#${mv}`);
  }
  const evs: Stats = { hp: dec.getUint8(e), atk: dec.getUint8(e + 1), def: dec.getUint8(e + 2), spe: dec.getUint8(e + 3), spa: dec.getUint8(e + 4), spd: dec.getUint8(e + 5) };
  const metLocationId = dec.getUint8(m + 1);
  const origins = dec.getUint16(m + 2, true);
  const ivw = dec.getUint32(m + 4, true);
  const iv = (n: number) => (ivw >>> (n * 5)) & 31;
  const ivs: Stats = { hp: iv(0), atk: iv(1), def: iv(2), spe: iv(3), spa: iv(4), spd: iv(5) };
  const isEgg = ((ivw >>> 30) & 1) === 1;

  const tid = otId & 0xffff, sid = otId >>> 16;
  const shiny = (tid ^ sid ^ (pid & 0xffff) ^ (pid >>> 16)) < 8;
  // Geschlecht hängt von der Art ab; ohne Geschlechterquote-Tabelle nur grob – bewusst offen gelassen
  const mon: Mon = {
    pid, otId, speciesIndex, dex,
    species: sp?.de ?? `#${speciesIndex}`,
    types: sp?.types ?? [],
    nickname: decodeText(buf.subarray(off + 8, off + 18)),
    otName: decodeText(buf.subarray(off + 0x14, off + 0x1b)),
    level: party ? dv.getUint8(0x54) : levelFromExp(exp),
    exp, item, moves,
    nature: gamedata.natures[pid % 25],
    shiny, gender: '?',
    metLocationId, metLocation: locationName(metLocationId),
    metLevel: origins & 0x7f,
    ivs, evs, isEgg, where, box, slot,
  };
  if (party) {
    mon.status = dv.getUint32(0x50, true);
    mon.hp = dv.getUint16(0x56, true);
    mon.stats = { maxHp: dv.getUint16(0x58, true), hp: dv.getUint16(0x58, true), atk: dv.getUint16(0x5a, true), def: dv.getUint16(0x5c, true), spe: dv.getUint16(0x5e, true), spa: dv.getUint16(0x60, true), spd: dv.getUint16(0x62, true) };
    mon.fainted = mon.hp === 0;
  }
  return mon;
}

// Box-Pokémon haben kein gespeichertes Level: grob über die "Mittel-schnell"-Kurve (n³) schätzen.
function levelFromExp(exp: number) {
  let l = 1;
  while (l < 100 && (l + 1) ** 3 <= exp) l++;
  return l;
}

export function parseSave(input: ArrayBuffer | Uint8Array): SaveSummary {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (buf.length < 0x1c000) throw new Error('Datei zu klein – erwartet wird ein 128-KB-Spielstand (.sav).');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // Aktuellen Slot finden
  let best = -1, bestCounter = -1;
  for (let s = 0; s < 2; s++) {
    const base = s * 14 * SECTION_SIZE;
    const sig = dv.getUint32(base + 0xff8, true);
    const counter = dv.getUint32(base + 0xffc, true);
    if (sig === SIGNATURE && counter >= bestCounter) {
      best = s;
      bestCounter = counter;
    }
  }
  if (best < 0) throw new Error('Kein gültiger Gen-3-Spielstand gefunden. Hast du im Spiel schon gespeichert?');

  const sections: Record<number, Uint8Array> = {};
  for (let i = 0; i < 14; i++) {
    const base = (best * 14 + i) * SECTION_SIZE;
    const id = dv.getUint16(base + 0xff4, true);
    sections[id] = buf.subarray(base, base + SECTION_DATA);
  }
  const s0 = sections[0];
  const s0v = new DataView(s0.buffer, s0.byteOffset, s0.byteLength);
  const gameCode = s0v.getUint32(0xac, true);
  const game: SaveSummary['game'] = gameCode === 1 ? 'FRLG' : gameCode === 0 ? 'RSE' : 'RSE';
  const frlg = game === 'FRLG';
  const securityKey = frlg ? s0v.getUint32(0xf20, true) : gameCode;

  const otFull = s0v.getUint32(0x0a, true);
  const trainer = {
    name: decodeText(s0.subarray(0, 8)),
    id: otFull & 0xffff,
    secretId: otFull >>> 16,
    gender: (s0[0x08] ? 'w' : 'm') as 'm' | 'w',
  };
  const playTime = { h: s0v.getUint16(0x0e, true), m: s0[0x10], s: s0[0x11] };
  const countBits = (o: number) => {
    let n = 0;
    for (let i = 0; i < 49; i++) for (let b = 0; b < 8; b++) if ((s0[o + i] >> b) & 1 && i * 8 + b < 386) n++;
    return n;
  };

  // SaveBlock1 = Sektionen 1–4 hintereinander
  const sb1 = new Uint8Array(SECTION_DATA * 4);
  for (let i = 1; i <= 4; i++) sb1.set(sections[i], (i - 1) * SECTION_DATA);
  const sb1v = new DataView(sb1.buffer);
  const teamOff = frlg ? 0x34 : 0x234;
  const teamSize = Math.min(6, sb1v.getUint32(teamOff, true));
  const team: Mon[] = [];
  for (let i = 0; i < teamSize; i++) {
    const mon = parseMon(sb1, teamOff + 4 + i * 100, true, 'team', i);
    if (mon) team.push(mon);
  }
  const money = (sb1v.getUint32(frlg ? 0x290 : 0x490, true) ^ (frlg ? securityKey : 0)) >>> 0;

  // Ball-Tasche (FRLG: 13 Plätze ab 0x430, Anzahl mit Sicherheitsschlüssel verschlüsselt)
  let balls = 0;
  if (frlg) for (let i = 0; i < 13; i++) if (sb1v.getUint16(0x430 + i * 4, true)) balls += sb1v.getUint16(0x432 + i * 4, true) ^ (securityKey & 0xffff);

  // Orden: Flags 0x820–0x827 (FRLG: Flag-Array ab 0xEE0, RSE: ab 0x1270, Orden 0x807)
  const flagBase = frlg ? 0xee0 : 0x1270;
  const badgeFlag = frlg ? 0x820 : 0x807;
  const badges = Array.from({ length: 8 }, (_, i) => {
    const f = badgeFlag + i;
    return ((sb1[flagBase + (f >> 3)] >> (f & 7)) & 1) === 1;
  });

  // PC-Boxen: Sektionen 5–13
  const pc = new Uint8Array(SECTION_DATA * 9);
  for (let i = 5; i <= 13; i++) pc.set(sections[i], (i - 5) * SECTION_DATA);
  const boxes: Mon[] = [];
  for (let b = 0; b < 14; b++)
    for (let s = 0; s < 30; s++) {
      const mon = parseMon(pc, 4 + (b * 30 + s) * 80, false, 'box', s, b);
      if (mon) boxes.push(mon);
    }

  return { game, trainer, playTime, money, badges, dexOwned: countBits(0x28), dexSeen: countBits(0x5c), balls, team, boxes, saveCounter: bestCounter };
}
