// Randomizer für FeuerRot/BlattGrün (läuft im Browser, ROM verlässt den PC nicht).
// Gleicher Seed + gleiche Original-ROM => bei beiden Spielern exakt dasselbe Spiel.
// Tabellen werden in der ROM gesucht und geprüft (keine festen Adressen nötig).
import gamedata from './gamedata.json';

export interface RandomizerOptions {
  seed: string;
  wild: boolean;
  starters: boolean;
  trainers: boolean;
  noLegendaries: boolean;
  similarStrength: boolean; // ähnliche Basiswerte-Summe wie das Original
}

export const DEFAULT_RANDOMIZER: Omit<RandomizerOptions, 'seed'> = { wild: true, starters: true, trainers: true, noLegendaries: true, similarStrength: true };

export interface RandomizerReport {
  wildAreas: number;
  wildSlots: number;
  trainers: number;
  starters: string[];
  warnings: string[];
}

const ROM_BASE = 0x08000000;
const LEGENDARY_DEX = new Set([144, 145, 146, 150, 151, 243, 244, 245, 249, 250, 251, 377, 378, 379, 380, 381, 382, 383, 384, 385, 386]);

// --- Zufall (deterministisch) ---
function hashSeed(s: string) {
  let h = 1779033703 ^ s.length;
  for (let i = 0; i < s.length; i++) { h = Math.imul(h ^ s.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return h >>> 0;
}
function rng(seed: string) {
  let a = hashSeed(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Rom {
  dv: DataView;
  constructor(public b: Uint8Array) { this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength); }
  u8(o: number) { return this.b[o]; }
  u16(o: number) { return this.dv.getUint16(o, true); }
  u32(o: number) { return this.dv.getUint32(o, true); }
  set16(o: number, v: number) { this.dv.setUint16(o, v, true); }
  isPtr(v: number) { return v >= ROM_BASE && v < ROM_BASE + this.b.length; }
  off(p: number) { return p - ROM_BASE; }
}

// --- Tabellen finden ---
function wildInfoOk(r: Rom, p: number, n: number) {
  const o = r.off(p);
  if (o + 8 > r.b.length) return false;
  const rate = r.u8(o), wp = r.u32(o + 4);
  if (!r.isPtr(wp) || rate === 0 || rate > 100) return false;
  const w = r.off(wp);
  if (w + n * 4 > r.b.length) return false;
  for (let i = 0; i < n; i++) {
    const mn = r.u8(w + i * 4), mx = r.u8(w + i * 4 + 1), sp = r.u16(w + i * 4 + 2);
    if (!(mn >= 1 && mn <= mx && mx <= 100 && sp >= 1 && sp <= 411)) return false;
  }
  return true;
}
function countWildHeaders(r: Rom, o: number) {
  let n = 0;
  for (let q = o; q + 20 <= r.b.length; q += 20) {
    if (r.u8(q) === 0xff && r.u8(q + 1) === 0xff) return n;
    const ptrs = [r.u32(q + 4), r.u32(q + 8), r.u32(q + 12), r.u32(q + 16)];
    if (!ptrs.every((p) => p === 0 || r.isPtr(p)) || ptrs.every((p) => p === 0)) return n;
    if (ptrs[0] && !wildInfoOk(r, ptrs[0], 12)) return n;
    n++;
  }
  return n;
}
function findWildHeaders(r: Rom): number | null {
  for (const o of [0x3c9d28, 0x3c9cb8]) if (countWildHeaders(r, o) > 50) return o;
  for (let o = 0; o + 200 < r.b.length; o += 4) {
    const p = r.u32(o + 4);
    if (!r.isPtr(p) || r.u8(o + 2) !== 0 || r.u8(o + 3) !== 0) continue;
    if (countWildHeaders(r, o) > 50) return o;
  }
  return null;
}

function trainerOk(r: Rom, o: number) {
  const flags = r.u8(o), size = r.u8(o + 32), p = r.u32(o + 36);
  if (flags > 3 || size < 1 || size > 6 || !r.isPtr(p)) return false;
  const st = flags & 1 ? 16 : 8, q = r.off(p);
  for (let i = 0; i < size; i++) {
    const lvl = r.u8(q + i * st + 2), sp = r.u16(q + i * st + 4);
    if (!(lvl >= 1 && lvl <= 100 && sp >= 1 && sp <= 411)) return false;
  }
  return true;
}
function findTrainers(r: Rom): { start: number; count: number } | null {
  const count = (o: number) => { let n = 0; while (trainerOk(r, o + 40 + n * 40)) n++; return n; };
  for (const o of [0x23eb38, 0x23eac8]) { const n = count(o); if (n > 300) return { start: o, count: n }; }
  for (let o = 0x100000; o + 40 * 400 < r.b.length; o += 4) {
    if (!trainerOk(r, o + 40)) continue;
    const n = count(o);
    if (n > 300) return { start: o, count: n };
  }
  return null;
}

function findPattern(r: Rom, pat: number[], from = 0): number {
  const first = pat[0];
  outer: for (let i = r.b.indexOf(first, from); i >= 0 && i + pat.length <= r.b.length; i = r.b.indexOf(first, i + 1)) {
    for (let k = 1; k < pat.length; k++) if (r.b[i + k] !== pat[k]) continue outer;
    return i;
  }
  return -1;
}
function findTable(r: Rom, pat: number[], entryOffset: number): number | null {
  const i = findPattern(r, pat);
  return i < 0 ? null : i - entryOffset;
}

// --- Artdaten ---
const internalToNational = gamedata.internalToNational as Record<string, number>;
const nationalToInternal: Record<number, number> = {};
for (const [i, n] of Object.entries(internalToNational)) nationalToInternal[n] = Number(i);
const speciesName = (internal: number) => (gamedata.species as Record<string, { de: string }>)[internalToNational[internal]]?.de ?? `#${internal}`;

export function randomizeRom(input: ArrayBuffer | Uint8Array, opts: RandomizerOptions): { rom: Uint8Array; report: RandomizerReport } {
  const b = new Uint8Array(input instanceof Uint8Array ? input : new Uint8Array(input)).slice();
  const r = new Rom(b);
  const code = String.fromCharCode(...b.subarray(0xac, 0xb0));
  if (code !== 'BPRE' && code !== 'BPGE') throw new Error(`Der Randomizer unterstützt nur FeuerRot/BlattGrün (Spielcode ${code}).`);
  const report: RandomizerReport = { wildAreas: 0, wildSlots: 0, trainers: 0, starters: [], warnings: [] };
  const rand = rng(opts.seed);
  const pick = <T,>(arr: T[]) => arr[Math.floor(rand() * arr.length)];

  // Basiswerte (für "ähnliche Stärke") und Entwicklungen aus der ROM
  const stats = findTable(r, [45, 49, 49, 45, 65, 65, 12, 3], 28); // Bisasam
  const evo = findTable(r, [4, 0, 16, 0, 2, 0, 0, 0], 40); // Bisasam -> Bisaknosp (Lv 16)
  const bst = (sp: number) => {
    if (stats === null) return 300;
    const o = stats + sp * 28;
    return b[o] + b[o + 1] + b[o + 2] + b[o + 3] + b[o + 4] + b[o + 5];
  };
  const evolutionsOf = (sp: number): number[] => {
    if (evo === null) return [];
    const out: number[] = [];
    for (let i = 0; i < 5; i++) {
      const o = evo + sp * 40 + i * 8;
      const method = r.u16(o), target = r.u16(o + 4);
      if (method && target >= 1 && target <= 411) out.push(target);
    }
    return out;
  };

  // Pool: alle echten Arten (intern), ohne Platzhalter 252–276, optional ohne Legendäre
  const pool: number[] = [];
  for (const [i, n] of Object.entries(internalToNational)) {
    if (opts.noLegendaries && LEGENDARY_DEX.has(n)) continue;
    pool.push(Number(i));
  }
  const evolvesInto = new Set<number>();
  for (const sp of pool) for (const t of evolutionsOf(sp)) evolvesInto.add(t);

  const similar = (orig: number, exclude?: Set<number>) => {
    const candidates = (tol: number) => {
      const target = bst(orig);
      return pool.filter((s) => !exclude?.has(s) && (!opts.similarStrength || Math.abs(bst(s) - target) <= target * tol));
    };
    let c = candidates(0.1);
    if (c.length < 5) c = candidates(0.2);
    if (c.length < 5) c = candidates(1);
    return pick(c);
  };

  // --- Starter ---
  // Jede der drei Ball-Szenen in Professor Eichs Labor setzt: 0x4001 = Ball, 0x4002 = Spieler-Art, 0x4003 = Rivalen-Art
  const lineMap = new Map<number, number>(); // alte Art (Starter-Linien) -> neue Art
  if (opts.starters) {
    const balls = [
      { pat: [0x16, 0x01, 0x40, 0, 0, 0x16, 0x02, 0x40, 1, 0, 0x16, 0x03, 0x40, 4, 0], player: 1, rival: 4 },
      { pat: [0x16, 0x01, 0x40, 1, 0, 0x16, 0x02, 0x40, 7, 0, 0x16, 0x03, 0x40, 1, 0], player: 7, rival: 1 },
      { pat: [0x16, 0x01, 0x40, 2, 0, 0x16, 0x02, 0x40, 4, 0, 0x16, 0x03, 0x40, 7, 0], player: 4, rival: 7 },
    ];
    const found = balls.map((x) => findPattern(r, x.pat, 0x100000));
    if (found.some((o) => o < 0)) report.warnings.push('Starter-Skript nicht gefunden – Starter bleiben original.');
    else {
      // Grundstufen mit mindestens einer Entwicklung
      const basics = pool.filter((s) => !evolvesInto.has(s) && evolutionsOf(s).length > 0);
      const chosen = new Set<number>();
      const newStarter: Record<number, number> = {};
      for (const old of [1, 4, 7]) {
        let s = pick(basics);
        while (chosen.has(s)) s = pick(basics);
        chosen.add(s);
        newStarter[old] = s;
      }
      balls.forEach((x, i) => {
        r.set16(found[i] + 8, newStarter[x.player]);
        r.set16(found[i] + 13, newStarter[x.rival]);
      });
      // Entwicklungsstufen zuordnen, damit der Rivale später die passende Entwicklung hat
      for (const old of [1, 4, 7]) {
        let o = old, n = newStarter[old];
        for (let stage = 0; stage < 3; stage++) {
          lineMap.set(o, n);
          const next = evolutionsOf(n);
          const oldNext = evolutionsOf(o);
          if (!oldNext.length) break;
          o = oldNext[0];
          if (next.length) n = next[0];
        }
      }
      report.starters = [1, 4, 7].map((s) => speciesName(newStarter[s]));
    }
  }

  // --- Wilde Pokémon (pro Gebiet 1:1: gleiche Art im Gebiet -> gleiche neue Art) ---
  if (opts.wild) {
    const headers = findWildHeaders(r);
    if (headers === null) report.warnings.push('Tabelle der wilden Pokémon nicht gefunden.');
    else {
      const sizes = [12, 5, 5, 10];
      for (let q = headers; !(b[q] === 0xff && b[q + 1] === 0xff); q += 20) {
        for (let k = 0; k < 4; k++) {
          const p = r.u32(q + 4 + k * 4);
          if (!p || !wildInfoOk(r, p, sizes[k])) continue;
          const w = r.off(r.u32(r.off(p) + 4));
          const map = new Map<number, number>();
          const used = new Set<number>();
          for (let i = 0; i < sizes[k]; i++) {
            const o = w + i * 4 + 2, orig = r.u16(o);
            if (!map.has(orig)) { const n = similar(orig, used); used.add(n); map.set(orig, n); }
            r.set16(o, map.get(orig)!);
            report.wildSlots++;
          }
          report.wildAreas++;
        }
      }
    }
  }

  // --- Trainer ---
  if (opts.trainers || lineMap.size) {
    const t = findTrainers(r);
    if (t === null) report.warnings.push('Trainer-Tabelle nicht gefunden.');
    else {
      const done = new Set<number>(); // manche Trainer teilen sich Team-Daten
      for (let i = 1; i <= t.count; i++) {
        const o = t.start + i * 40;
        const flags = b[o], size = b[o + 32], st = flags & 1 ? 16 : 8, q = r.off(r.u32(o + 36));
        if (done.has(q)) continue;
        done.add(q);
        for (let m = 0; m < size; m++) {
          const so = q + m * st + 4, orig = r.u16(so);
          if (lineMap.has(orig)) r.set16(so, lineMap.get(orig)!); // Rivale behält "seinen" Starter
          else if (opts.trainers) r.set16(so, similar(orig));
        }
        report.trainers++;
      }
    }
  }
  return { rom: b, report };
}

/** SHA-1-Fingerabdruck der ROM (zum Abgleich zwischen den Spielern). */
export async function romFingerprint(data: ArrayBuffer): Promise<string> {
  const h = await crypto.subtle.digest('SHA-1', data);
  return Array.from(new Uint8Array(h), (x) => x.toString(16).padStart(2, '0')).join('');
}
