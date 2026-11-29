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

export interface LiveSnapshot {
  team: Mon[];
  enemy?: Mon; // erstes gegnerisches Pokémon (Kampf läuft oder lief zuletzt)
  wild: boolean; // gegnerisches Pokémon ist wild (OT = Spieler)
  hasBalls?: boolean; // undefined = unbekannt
  found: Mon[]; // gesuchte Pokémon (z. B. gerade gefangen und in die Box geschickt)
  playerOtId?: number;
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
  let team = readParty(ewram, partyOffset);
  if (!team.length && opts.knownPids?.length) {
    const found = locateParty(ewram, opts.knownPids);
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
  return { team, enemy, wild: !!enemy && playerOtId !== undefined && enemy.otId === playerOtId, hasBalls, found, playerOtId };
}
