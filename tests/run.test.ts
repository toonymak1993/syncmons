import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyAction, applySave, newRun } from '../src/shared/run';
import { parseSave, type Mon, type SaveSummary } from '../src/shared/save';

let pidSeq = 1;
function mon(p: Partial<Mon>): Mon {
  return { pid: pidSeq++, otId: 1, speciesIndex: 1, dex: 1, species: 'Bisasam', types: ['Pflanze', 'Gift'], nickname: 'BISA', otName: 'X', level: 5, exp: 0, item: 0, moves: [], nature: 'Ernst', shiny: false, gender: '?', metLocationId: 0x65, metLocation: 'Route 1', metLevel: 3, ivs: { hp: 0, atk: 0, def: 0, spe: 0, spa: 0, spd: 0 }, evs: { hp: 0, atk: 0, def: 0, spe: 0, spa: 0, spd: 0 }, isEgg: false, where: 'team', slot: 0, hp: 10, stats: { maxHp: 10, hp: 10, atk: 1, def: 1, spe: 1, spa: 1, spd: 1 }, fainted: false, ...p };
}
function save(team: Mon[], boxes: Mon[] = []): SaveSummary {
  return { game: 'FRLG', trainer: { name: 'T', id: 1, secretId: 0, gender: 'm' }, playTime: { h: 0, m: 0, s: 0 }, money: 0, badges: Array(8).fill(false), dexOwned: 0, dexSeen: 0, team, boxes, saveCounter: 1 };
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

const fixture = process.env.SAVE_FIXTURE;
test('echter FireRed-Spielstand', { skip: !fixture || !fs.existsSync(fixture) }, () => {
  const s = parseSave(fs.readFileSync(fixture!));
  assert.equal(s.game, 'FRLG');
  assert.ok(s.team.length >= 1);
  assert.ok(s.team.every((m) => m.species && !m.species.startsWith('#')));
});
