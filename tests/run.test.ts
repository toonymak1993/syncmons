import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyAction, applyLive, applySave, newRun } from '../src/shared/run';
import type { LiveSnapshot } from '../src/shared/live';
import { parseSave, type Mon, type SaveSummary } from '../src/shared/save';

let pidSeq = 1;
function mon(p: Partial<Mon>): Mon {
  return { pid: pidSeq++, otId: 1, speciesIndex: 1, dex: 1, species: 'Bisasam', types: ['Pflanze', 'Gift'], nickname: 'BISA', otName: 'X', level: 5, exp: 0, item: 0, moves: [], nature: 'Ernst', shiny: false, gender: '?', metLocationId: 0x65, metLocation: 'Route 1', metLevel: 3, ivs: { hp: 0, atk: 0, def: 0, spe: 0, spa: 0, spd: 0 }, evs: { hp: 0, atk: 0, def: 0, spe: 0, spa: 0, spd: 0 }, isEgg: false, where: 'team', slot: 0, hp: 10, stats: { maxHp: 10, hp: 10, atk: 1, def: 1, spe: 1, spa: 1, spd: 1 }, fainted: false, ...p };
}
function save(team: Mon[], boxes: Mon[] = []): SaveSummary {
  return { game: 'FRLG', trainer: { name: 'T', id: 1, secretId: 0, gender: 'm' }, playTime: { h: 0, m: 0, s: 0 }, money: 0, badges: Array(8).fill(false), dexOwned: 0, dexSeen: 0, balls: 5, team, boxes, saveCounter: 1 };
}

test('erste Begegnung pro Gebiet wird verlinkt, Zusatzfang markiert', () => {
  const run = newRun('T');
  const a1 = mon({ nickname: 'AAA', types: ['Wasser'] });
  const b1 = mon({ nickname: 'BBB', types: ['Feuer'] });
  applySave(run, 'A', save([a1]));
  applySave(run, 'B', save([b1]));
  const e = run.encounters[0x65];
  assert.equal(e.A?.nickname, 'AAA');
  assert.equal(e.B?.nickname, 'BBB');
  const extra = mon({ nickname: 'ZZZ', types: ['Normal'] });
  applySave(run, 'A', save([a1, extra]));
  assert.equal(run.extras.length, 1);
  assert.ok(run.warnings.some((w) => w.text.includes('Zusatzfang')));
});

test('KO im Team tötet auch den Seelenpartner', () => {
  const run = newRun('T');
  const a1 = mon({ nickname: 'AAA', types: ['Wasser'] });
  const b1 = mon({ nickname: 'BBB', types: ['Feuer'] });
  applySave(run, 'A', save([a1]));
  applySave(run, 'B', save([b1]));
  applySave(run, 'A', save([{ ...a1, hp: 0, fainted: true }]));
  assert.ok(run.encounters[0x65].dead);
  assert.ok(run.warnings.some((w) => w.slot === 'B' && w.text.includes('BBB ist tot')));
});

test('Primärtyp doppelt und getrennte Paare werden gemeldet', () => {
  const run = newRun('T');
  const a1 = mon({ nickname: 'AAA', types: ['Wasser'] });
  const b1 = mon({ nickname: 'BBB', types: ['Wasser'], where: 'box' });
  applySave(run, 'A', save([a1]));
  applySave(run, 'B', save([mon({ nickname: 'CCC', types: ['Wasser'], metLocationId: 0x66 })], [b1]));
  assert.ok(run.warnings.some((w) => w.text.startsWith('Primärtyp Wasser')));
  assert.ok(run.warnings.some((w) => w.text.includes('nicht. Verlinkte Paare')));
});

test('verpasste Begegnung sperrt das Gebiet für den Fänger', () => {
  const run = newRun('T');
  applyAction(run, 'B', { type: 'fail', locationId: 0x65 });
  applySave(run, 'A', save([mon({ nickname: 'AAA' })]));
  assert.ok(run.warnings.some((w) => w.text.includes('verpasst')));
});

const live = (team: Mon[], p: Partial<LiveSnapshot> = {}): LiveSnapshot => ({ team, wild: false, found: [], hasBalls: true, playerOtId: 1, ...p });

test('Live: wilde Begegnung, nicht gefangen -> Gebiet verpasst', () => {
  const run = newRun('T');
  const starter = mon({ nickname: 'STAR', metLocationId: 0x58, types: ['Wasser'] });
  applyLive(run, 'A', live([starter]));
  const wild = mon({ species: 'Taubsi', metLocationId: 0x65, types: ['Normal'] });
  applyLive(run, 'A', live([starter], { enemy: wild, wild: true }));
  assert.equal(run.encounters[0x65].pending?.A?.species, 'Taubsi');
  // nächster wilder Kampf woanders -> erster ist vorbei, nicht gefangen
  applyLive(run, 'A', live([starter], { enemy: mon({ metLocationId: 0x66 }), wild: true }));
  assert.ok(run.encounters[0x65].failed?.A);
  assert.ok(run.encounters[0x66].pending?.A);
});

test('Live: gefangen (in die Box) -> verlinkt, kein Fail', () => {
  const run = newRun('T');
  const starter = mon({ nickname: 'STAR', metLocationId: 0x58 });
  const wild = mon({ species: 'Rattfratz', metLocationId: 0x65 });
  applyLive(run, 'A', live([starter], { enemy: wild, wild: true }));
  applyLive(run, 'A', live([starter], { enemy: wild, wild: true, found: [{ ...wild, where: 'box', nickname: 'RATTI' }] }));
  applySave(run, 'A', save([starter], [{ ...wild, where: 'box', nickname: 'RATTI' }]));
  assert.equal(run.encounters[0x65].A?.nickname, 'RATTI');
  assert.ok(!run.encounters[0x65].failed?.A);
});

test('Live: ohne Pokébälle zählt keine Begegnung; Trainerkampf auch nicht', () => {
  const run = newRun('T');
  applyLive(run, 'A', live([mon({})], { enemy: mon({ metLocationId: 0x65 }), wild: true, hasBalls: false }));
  assert.ok(!run.encounters[0x65]?.pending?.A);
  applyLive(run, 'A', live([mon({})], { enemy: mon({ metLocationId: 0x66, otId: 999 }), wild: false }));
  assert.ok(!run.encounters[0x66]?.pending?.A);
});

test('Live: K.O. im Kampf tötet sofort', () => {
  const run = newRun('T');
  const a1 = mon({ nickname: 'AAA', types: ['Wasser'] });
  applyLive(run, 'A', live([a1]));
  applySave(run, 'B', save([mon({ nickname: 'BBB', types: ['Feuer'] })]));
  applyLive(run, 'A', live([{ ...a1, hp: 0, fainted: true }]));
  assert.ok(run.encounters[0x65].dead);
});

const fixture = process.env.SAVE_FIXTURE;
test('echter FireRed-Spielstand', { skip: !fixture || !fs.existsSync(fixture) }, () => {
  const s = parseSave(fs.readFileSync(fixture!));
  assert.equal(s.game, 'FRLG');
  assert.ok(s.team.length >= 1);
  assert.ok(s.team.every((m) => m.species && !m.species.startsWith('#')));
});

test('Live-Parser: Team und wilder Gegner aus einem Savestate', { skip: !fixture || !fs.existsSync(fixture) }, async () => {
  const { memoryFromState, readLive } = await import('../src/shared/live');
  const sav = fs.readFileSync(fixture!);
  // Team-Struktur (100 Byte) aus dem aktuellen Slot holen
  const dv = new DataView(sav.buffer, sav.byteOffset);
  const slot = dv.getUint32(0xffc, true) >= dv.getUint32(0xe000 + 0xffc, true) ? 0 : 1;
  let sec1 = 0;
  for (let i = 0; i < 14; i++) if (dv.getUint16((slot * 14 + i) * 0x1000 + 0xff4, true) === 1) sec1 = (slot * 14 + i) * 0x1000;
  const monBytes = sav.subarray(sec1 + 0x38, sec1 + 0x38 + 100);
  // Gefälschter RetroArch-Savestate: "RASTATE\1" + Block "MEM " + mGBA-Zustand
  const mgba = new Uint8Array(0x61000);
  mgba.set(monBytes, 0x21000 + 0x24284);
  mgba.set(monBytes, 0x21000 + 0x2402c);
  const state = new Uint8Array(16 + mgba.length);
  state.set(new TextEncoder().encode('RASTATE\x01MEM '), 0);
  new DataView(state.buffer).setUint32(12, mgba.length, true);
  state.set(mgba, 16);
  const mem = memoryFromState(state)!;
  const live = readLive(mem, {});
  assert.equal(live.team.length, 1);
  assert.equal(live.team[0].nickname, 'DANIELITO');
  assert.equal(live.enemy?.species, 'Schiggy');
  assert.equal(live.wild, true);
});

test('Live-Parser: findet das Team auch an anderer Adresse', { skip: !fixture || !fs.existsSync(fixture) }, async () => {
  const { readLive } = await import('../src/shared/live');
  const sav = fs.readFileSync(fixture!);
  const dv = new DataView(sav.buffer, sav.byteOffset);
  const slot = dv.getUint32(0xffc, true) >= dv.getUint32(0xe000 + 0xffc, true) ? 0 : 1;
  let sec1 = 0;
  for (let i = 0; i < 14; i++) if (dv.getUint16((slot * 14 + i) * 0x1000 + 0xff4, true) === 1) sec1 = (slot * 14 + i) * 0x1000;
  const ewram = new Uint8Array(0x40000);
  ewram.set(sav.subarray(sec1 + 0x38, sec1 + 0x38 + 100), 0x30000);
  const mem = { ewram, iwram: new Uint8Array(0x8000) };
  let live = readLive(mem, {});
  for (let i = 0; i < 10 && !live.team.length; i++) live = readLive(mem, {});
  assert.equal(live.team[0]?.nickname, 'DANIELITO');
});

// Baut ein gültiges (verschlüsseltes) Team-Pokémon
function makePartyMon(pid: number, otId: number, species: number, level: number, hp: number): Uint8Array {
  const b = new Uint8Array(100);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, pid, true); dv.setUint32(4, otId, true);
  const order = ['GAEM', 'GAME', 'GEAM', 'GEMA', 'GMAE', 'GMEA', 'AGEM', 'AGME', 'AEGM', 'AEMG', 'AMGE', 'AMEG', 'EGAM', 'EGMA', 'EAGM', 'EAMG', 'EMGA', 'EMAG', 'MGAE', 'MGEA', 'MAGE', 'MAEG', 'MEGA', 'MEAG'][pid % 24];
  const plain = new DataView(new ArrayBuffer(48));
  plain.setUint16(order.indexOf('G') * 12, species, true);
  plain.setUint8(order.indexOf('M') * 12 + 1, 0x65);
  let sum = 0;
  for (let i = 0; i < 48; i += 2) sum = (sum + plain.getUint16(i, true)) & 0xffff;
  dv.setUint16(0x1c, sum, true);
  for (let i = 0; i < 48; i += 4) dv.setUint32(0x20 + i, (plain.getUint32(i, true) ^ pid ^ otId) >>> 0, true);
  b[0x54] = level; dv.setUint16(0x56, hp, true); dv.setUint16(0x58, 20, true);
  return b;
}

test('Tote aus dem Team entfernen und wieder zurückholen', async () => {
  const { readLive, removeFromParty, addToParty, memoryFromState, partyMonBytes } = await import('../src/shared/live');
  const state = new Uint8Array(0x61000);
  const E = 0x21000;
  [makePartyMon(1000, 77, 4, 10, 20), makePartyMon(2001, 77, 1, 9, 0), makePartyMon(3002, 77, 7, 8, 15)].forEach((m, i) => state.set(m, E + 0x24284 + i * 100));
  state[E + 0x24029] = 3;
  const mem = memoryFromState(state)!;
  assert.deepEqual(readLive(mem).team.map((m) => m.species), ['Glumanda', 'Bisasam', 'Schiggy']);
  const backup = partyMonBytes(state, 2001)!;
  const res = removeFromParty(state, [2001]);
  assert.ok(res.ok);
  assert.deepEqual(readLive(memoryFromState(state)!).team.map((m) => m.species), ['Glumanda', 'Schiggy']);
  assert.equal(state[E + 0x24029], 2);
  const back = addToParty(state, backup);
  assert.ok(back.ok);
  assert.deepEqual(readLive(memoryFromState(state)!).team.map((m) => m.species), ['Glumanda', 'Schiggy', 'Bisasam']);
  // im Kampf: nichts anfassen
  state[0x19000 + 0x30f0 + 0x439] = 2;
  const blocked = removeFromParty(state, [1000]);
  assert.ok(!blocked.ok && blocked.reason === 'Kampf läuft');
  state[0x19000 + 0x30f0 + 0x439] = 0;
  // letztes Pokémon bleibt
  const all = removeFromParty(state, [1000, 3002, 2001]);
  assert.ok(!all.ok);
});

test('Live: Kampfende ohne Fang -> sofort verpasst', () => {
  const run = newRun('T');
  const starter = mon({ nickname: 'STAR', metLocationId: 0x58 });
  const wild = mon({ species: 'Isso', metLocationId: 0x65 });
  applyLive(run, 'A', live([starter], { enemy: wild, wild: true, inBattle: true }));
  assert.ok(run.encounters[0x65].pending?.A);
  applyLive(run, 'A', live([starter], { enemy: { ...wild, hp: 0 }, wild: true, inBattle: false }));
  assert.ok(run.encounters[0x65].failed?.A);
});

const romFixture = process.env.ROM_FIXTURE;
test('Randomizer: deterministisch und vollständig (echte FeuerRot-ROM)', { skip: !romFixture || !fs.existsSync(romFixture) }, async () => {
  const { randomizeRom, DEFAULT_RANDOMIZER } = await import('../src/shared/randomizer');
  const rom = fs.readFileSync(romFixture!);
  const a = randomizeRom(rom, { ...DEFAULT_RANDOMIZER, seed: 'X' });
  const b = randomizeRom(rom, { ...DEFAULT_RANDOMIZER, seed: 'X' });
  assert.deepEqual(a.report.warnings, []);
  assert.equal(a.report.starters.length, 3);
  assert.ok(a.report.wildAreas > 100 && a.report.trainers > 700);
  assert.ok(Buffer.from(a.rom).equals(Buffer.from(b.rom)));
  assert.ok(Buffer.from(a.rom.subarray(0, 0xc0)).equals(rom.subarray(0, 0xc0)));
});
