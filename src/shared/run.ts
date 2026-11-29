// Soullink-Logik (Nuzlocke Soullink Duo). Läuft auf dem Server, wird aber auch im Client für Typen genutzt.
import type { Mon, SaveSummary } from './save';
import type { LiveSnapshot } from './live';
import { DEFAULT_RANDOMIZER, type RandomizerOptions } from './randomizer';
import { locationName } from './locations';

export type Slot = 'A' | 'B';

export interface MonRef {
  pid: number;
  species: string;
  dex: number;
  nickname: string;
  level: number;
  types: string[];
  where: 'team' | 'box' | 'weg';
  hp?: number;
  maxHp?: number;
  shiny: boolean;
}

export interface Encounter {
  locationId: number;
  location: string;
  A?: MonRef;
  B?: MonRef;
  // 'verpasst' = Begegnung geflohen/besiegt/nicht gefangen: Route ist für beide verloren
  failed?: Partial<Record<Slot, boolean>>;
  dead?: { by: Slot; reason: string; at: number };
  // Laufender Kampf gegen die erste Begegnung (noch nicht gefangen)
  pending?: Partial<Record<Slot, { pid: number; species: string; dex: number; shiny: boolean; level: number }>>;
  order: number;
}

export interface Rules {
  primaryTypeClause: boolean; // kein Primärtyp doppelt in beiden Teams zusammen
  levelCap: boolean;
  needBalls: boolean; // Begegnungen zählen erst, wenn man Pokébälle hat
  autoRemove?: boolean; // tote Pokémon automatisch aus dem Team entfernen (Standard: an)
  random?: RandomizerOptions & { enabled: boolean };
  nicknames: boolean;
  dupesClause: boolean;
  shinyClause: boolean;
}

export interface PlayerState {
  name: string;
  rom?: { hash: string; name: string };
  online: boolean;
  save?: SaveSummary;
  lastSaveAt?: number;
}

export interface Warning {
  level: 'fehler' | 'hinweis';
  text: string;
  slot?: Slot;
}

export interface RunState {
  room: string;
  createdAt: number;
  rules: Rules;
  players: Partial<Record<Slot, PlayerState>>;
  encounters: Record<number, Encounter>;
  extras: { slot: Slot; pid: number; species: string; location: string; allowed?: boolean }[];
  log: { at: number; text: string }[];
  over?: { at: number; reason: string };
  warnings: Warning[];
  lastWild?: Partial<Record<Slot, number>>;
  inBattle?: Partial<Record<Slot, boolean>>;
  live?: Partial<Record<Slot, { at: number; team: MonRef[]; battle?: { species: string; dex: number; level: number; hp?: number; maxHp?: number; wild: boolean; shiny: boolean } }>>;
}

export const DEFAULT_RULES: Rules = { primaryTypeClause: true, levelCap: true, needBalls: true, autoRemove: true, nicknames: true, dupesClause: true, shinyClause: true };

// Höchstes Level des nächsten Arenaleiters / der Top 4 in FeuerRot/BlattGrün
export const LEVEL_CAPS = [14, 21, 24, 29, 43, 43, 47, 50, 63];
export const CAP_NAMES = ['Rocko', 'Misty', 'Major Bob', 'Erika', 'Koga', 'Sabrina', 'Pyro', 'Giovanni', 'Top 4 & Champ'];

// Orte, die keine "Route" sind (Geschenke/Tausch) – zählen nicht als Begegnung
const NOT_A_ROUTE = new Set([0xfd, 0xfe, 0xff]);

export const newSeed = () => Math.random().toString(36).slice(2, 10).toUpperCase();

export function newRun(room: string): RunState {
  return { room, createdAt: Date.now(), rules: { ...DEFAULT_RULES, random: { enabled: true, seed: newSeed(), ...DEFAULT_RANDOMIZER } }, players: {}, encounters: {}, extras: [], log: [], warnings: [] };
}

const other = (s: Slot): Slot => (s === 'A' ? 'B' : 'A');

function ref(m: Mon, where: MonRef['where'] = m.where): MonRef {
  return { pid: m.pid, species: m.species, dex: m.dex, nickname: m.nickname, level: m.level, types: m.types, where, hp: m.hp, maxHp: m.stats?.maxHp, shiny: m.shiny };
}

function log(run: RunState, text: string) {
  run.log.unshift({ at: Date.now(), text });
  run.log.length = Math.min(run.log.length, 200);
}

export function playerName(run: RunState, s: Slot) {
  return run.players[s]?.name || `Spieler ${s}`;
}

/** Pokémon einem Gebiet zuordnen bzw. bekannte aktualisieren. */
function ingest(run: RunState, slot: Slot, mons: Mon[]) {
  const knownPids = knownPidsAfter(run, slot);
  for (const m of mons) {
    if (m.isEgg) continue;
    const known = knownPids.get(m.pid);
    if (known) {
      const before = known[slot]!;
      if (before.species !== m.species) log(run, `${playerName(run, slot)}: ${before.nickname || before.species} hat sich zu ${m.species} entwickelt!`);
      known[slot] = ref(m);
      continue;
    }
    if (run.extras.some((x) => x.slot === slot && x.pid === m.pid)) continue;
    if (NOT_A_ROUTE.has(m.metLocationId)) continue; // Tausch/Ei/Event zählen nicht als Routen-Begegnung
    const enc = encounterAt(run, m.metLocationId);
    if (enc.pending?.[slot]?.pid === m.pid) delete enc.pending[slot];
    if (!enc[slot] && !enc.failed?.[slot]) {
      enc[slot] = ref(m);
      knownPids.set(m.pid, enc);
      log(run, `${playerName(run, slot)} fängt ${m.nickname} (${m.species}) auf ${enc.location}.`);
      const partner = enc[other(slot)];
      if (partner) log(run, `🔗 Seelenlink: ${m.nickname} ⇄ ${partner.nickname} (${enc.location})`);
    } else if (run.rules.shinyClause && m.shiny) {
      log(run, `✨ ${playerName(run, slot)} hat ein Shiny gefangen: ${m.species} – zählt dank Shiny-Klausel nicht als Begegnung.`);
      run.extras.push({ slot, pid: m.pid, species: m.species + ' ✨', location: enc.location, allowed: true });
    } else {
      run.extras.push({ slot, pid: m.pid, species: m.species, location: enc.location });
      log(run, `⚠️ ${playerName(run, slot)}: zusätzlicher Fang ${m.species} auf ${enc.location} (nur die erste Begegnung zählt).`);
    }
  }
}

function encounterAt(run: RunState, id: number, name?: string): Encounter {
  return (run.encounters[id] ??= { locationId: id, location: name || locationName(id), order: Object.keys(run.encounters).length });
}

function checkFaints(run: RunState, slot: Slot, team: Mon[]) {
  const map = knownPidsAfter(run, slot);
  for (const m of team) {
    if (!m.fainted) continue;
    const e = map.get(m.pid);
    if (e && !e.dead) killEncounter(run, e, slot, `${m.nickname} ist besiegt worden`);
  }
  if (team.length > 0 && team.every((m) => m.fainted) && !run.over) {
    run.over = { at: Date.now(), reason: `${playerName(run, slot)} hatte einen Team-Wipe.` };
    log(run, `💀 Run vorbei: ${run.over.reason}`);
  }
}

/** Kampf ist vorbei: offene Begegnungen, die nicht gefangen wurden, gelten als verpasst. */
function resolvePending(run: RunState, slot: Slot, caught: Set<number>) {
  for (const e of Object.values(run.encounters)) {
    const p = e.pending?.[slot];
    if (!p) continue;
    delete e.pending![slot];
    if (caught.has(p.pid) || e[slot]?.pid === p.pid) continue;
    if (p.shiny && run.rules.shinyClause) continue;
    if (e[slot]) continue;
    (e.failed ??= {})[slot] = true;
    log(run, `❌ ${playerName(run, slot)}: ${p.species} auf ${e.location} wurde nicht gefangen – das Gebiet ist für beide verloren. (Falls falsch: „Doch nicht verpasst“.)`);
  }
}

/** Neuer Spielstand eines Spielers: Begegnungen zuordnen, Tode erkennen, Regeln prüfen. */
export function applySave(run: RunState, slot: Slot, save: SaveSummary) {
  const p = (run.players[slot] ??= { name: '', online: true });
  p.save = save;
  p.lastSaveAt = Date.now();
  const mons = [...save.team, ...save.boxes].filter((m) => !m.isEgg);
  ingest(run, slot, mons);
  // Im Kampf kann man nicht speichern -> offene Begegnungen sind vorbei
  resolvePending(run, slot, new Set(mons.map((m) => m.pid)));
  const seen = new Set(mons.map((m) => m.pid));
  for (const e of Object.values(run.encounters)) if (e[slot] && !seen.has(e[slot]!.pid)) e[slot]!.where = 'weg';
  checkFaints(run, slot, save.team);
  evaluate(run);
}

/** Live-Daten aus dem Emulator (alle paar Sekunden). */
export function applyLive(run: RunState, slot: Slot, live: LiveSnapshot) {
  const mons = [...live.team, ...live.found];
  ingest(run, slot, mons);
  const enemy = live.enemy;
  const lastWild = (run.lastWild ??= {});
  if (enemy && live.wild && enemy.pid !== lastWild[slot]) {
    // neuer wilder Kampf -> der vorherige ist vorbei
    resolvePending(run, slot, new Set(mons.map((m) => m.pid)));
    lastWild[slot] = enemy.pid;
    const loc = enemy.metLocationId;
    const ballsOk = !run.rules.needBalls || live.hasBalls !== false;
    if (!NOT_A_ROUTE.has(loc) && ballsOk) {
      const e = encounterAt(run, loc);
      if (!e[slot] && !e.failed?.[slot]) {
        (e.pending ??= {})[slot] = { pid: enemy.pid, species: enemy.species, dex: enemy.dex, shiny: enemy.shiny, level: enemy.level };
        log(run, `⚔️ ${playerName(run, slot)} trifft auf ${enemy.shiny ? 'ein schillerndes ' : ''}${enemy.species} (Lv ${enemy.level}) – erste Begegnung auf ${e.location}!`);
      }
    }
  }
  // Kampf vorbei (Flag wechselt von "im Kampf" auf "nicht im Kampf"): offene Begegnung sofort auflösen
  const wasInBattle = run.inBattle?.[slot];
  if (live.inBattle !== undefined) (run.inBattle ??= {})[slot] = live.inBattle;
  if (wasInBattle && live.inBattle === false) resolvePending(run, slot, new Set(mons.map((m) => m.pid)));
  (run.live ??= {})[slot] = {
    at: Date.now(),
    team: live.team.map((m) => ref(m)),
    battle: enemy ? { species: enemy.species, dex: enemy.dex, level: enemy.level, hp: enemy.hp, maxHp: enemy.stats?.maxHp, wild: live.wild, shiny: enemy.shiny } : undefined,
  };
  // Team-Status in die Begegnungen übernehmen
  const map = knownPidsAfter(run, slot);
  for (const e of Object.values(run.encounters)) if (e[slot]?.where === 'team' && !live.team.some((m) => m.pid === e[slot]!.pid)) e[slot]!.where = 'box';
  for (const m of live.team) { const e = map.get(m.pid); if (e) e[slot] = ref(m, 'team'); }
  checkFaints(run, slot, live.team);
  evaluate(run);
}

function knownPidsAfter(run: RunState, slot: Slot) {
  const map = new Map<number, Encounter>();
  for (const e of Object.values(run.encounters)) if (e[slot]) map.set(e[slot]!.pid, e);
  return map;
}

export function killEncounter(run: RunState, e: Encounter, by: Slot, reason: string) {
  e.dead = { by, reason, at: Date.now() };
  const partner = e[other(by)];
  log(run, `💀 ${reason} (${e.location})${partner ? ` – Seelenpartner ${partner.nickname} stirbt mit.` : ''}`);
}

export type Action =
  | { type: 'rules'; rules: Partial<Rules> }
  | { type: 'kill'; locationId: number; reason?: string }
  | { type: 'revive'; locationId: number }
  | { type: 'fail'; locationId: number; location?: string } // Begegnung verpasst
  | { type: 'unfail'; locationId: number }
  | { type: 'clear'; locationId: number } // Zuordnung löschen (falls falsch)
  | { type: 'removed'; names: string[]; restored?: boolean }
  | { type: 'reset' };

export function applyAction(run: RunState, slot: Slot, a: Action) {
  const e = 'locationId' in a ? run.encounters[a.locationId] : undefined;
  switch (a.type) {
    case 'rules':
      Object.assign(run.rules, a.rules);
      break;
    case 'kill':
      if (e && !e.dead) killEncounter(run, e, slot, a.reason || `${e[slot]?.nickname ?? 'Pokémon'} wurde als tot markiert`);
      break;
    case 'revive':
      if (e) { e.dead = undefined; log(run, `${playerName(run, slot)} hat den Tod auf ${e.location} zurückgenommen.`); }
      break;
    case 'fail': {
      const enc = encounterAt(run, a.locationId, a.location);
      (enc.failed ??= {})[slot] = true;
      log(run, `❌ ${playerName(run, slot)} hat die Begegnung auf ${enc.location} verpasst – die Route ist für beide verloren.`);
      break;
    }
    case 'unfail':
      if (e?.failed) delete e.failed[slot];
      break;
    case 'clear':
      if (e) { delete e[slot]; log(run, `${playerName(run, slot)} hat die Zuordnung auf ${e.location} gelöscht.`); }
      break;
    case 'removed':
      log(run, a.restored ? `↩️ ${a.names.join(', ')} ist zurück in ${playerName(run, slot)}s Team.` : `🪦 ${a.names.join(', ')} wurde aus ${playerName(run, slot)}s Team entfernt.`);
      break;
    case 'reset': {
      const fresh = newRun(run.room);
      fresh.players = run.players;
      for (const p of Object.values(fresh.players)) if (p) p.save = undefined;
      Object.assign(run, fresh);
      log(run, `${playerName(run, slot)} hat einen neuen Run gestartet.`);
      break;
    }
  }
  evaluate(run);
}

/** Aktuelles Team: Live-Daten, falls neuer als der letzte Spielstand. */
export function currentTeam(run: RunState, s: Slot): Pick<MonRef, 'pid' | 'nickname' | 'species' | 'level' | 'types'>[] {
  const live = run.live?.[s];
  const p = run.players[s];
  if (live && live.team.length && (!p?.lastSaveAt || live.at >= p.lastSaveAt)) return live.team;
  return (p?.save?.team ?? []).filter((m) => !m.isEgg);
}

/** Regelprüfung -> Warnungen */
export function evaluate(run: RunState) {
  const w: Warning[] = [];
  const encs = Object.values(run.encounters);
  const bySlotPid = (s: Slot) => new Map(encs.filter((e) => e[s]).map((e) => [e[s]!.pid, e]));

  for (const s of ['A', 'B'] as Slot[]) {
    const save = run.players[s]?.save;
    const team = currentTeam(run, s);
    if (!team.length) continue;
    const name = playerName(run, s);
    const map = bySlotPid(s);
    for (const m of team) {
      const e = map.get(m.pid);
      if (!e) {
        if (run.extras.some((x) => x.slot === s && x.pid === m.pid && !x.allowed)) w.push({ level: 'fehler', slot: s, text: `${name}: ${m.nickname} ist ein Zusatzfang und darf nicht ins Team.` });
        continue;
      }
      if (e.dead) w.push({ level: 'fehler', slot: s, text: `${name}: ${m.nickname} ist tot (${e.location}) und muss in die Box.` });
      const partner = e[other(s)];
      if (!partner && !e.failed?.[other(s)]) w.push({ level: 'hinweis', slot: s, text: `${name}: ${m.nickname} (${e.location}) hat noch keinen Seelenpartner.` });
      if (e.failed?.[other(s)]) w.push({ level: 'fehler', slot: s, text: `${name}: ${m.nickname} – der Partner hat ${e.location} verpasst, also ist es nicht nutzbar.` });
      if (partner && partner.where !== 'team' && !e.dead) w.push({ level: 'fehler', slot: s, text: `${name}: ${m.nickname} ist im Team, aber Seelenpartner ${partner.nickname} nicht. Verlinkte Paare müssen zusammen im Team sein.` });
      if (run.rules.nicknames && (!m.nickname || m.nickname.toUpperCase() === m.species.toUpperCase())) w.push({ level: 'hinweis', slot: s, text: `${name}: ${m.species} hat keinen Spitznamen.` });
    }
    if (run.rules.levelCap) {
      const badges = save?.badges.filter(Boolean).length ?? 0;
      const cap = LEVEL_CAPS[Math.min(badges, LEVEL_CAPS.length - 1)];
      for (const m of team) if (m.level > cap) w.push({ level: 'fehler', slot: s, text: `${name}: ${m.nickname} (Lv ${m.level}) ist über dem Level-Cap ${cap} (${CAP_NAMES[Math.min(badges, CAP_NAMES.length - 1)]}).` });
    }
  }

  if (run.rules.primaryTypeClause) {
    const owners = new Map<string, string[]>();
    for (const s of ['A', 'B'] as Slot[])
      for (const m of currentTeam(run, s)) {
        const t = m.types[0];
        if (!t) continue;
        owners.set(t, [...(owners.get(t) ?? []), `${m.nickname} (${playerName(run, s)})`]);
      }
    for (const [t, list] of owners) if (list.length > 1) w.push({ level: 'fehler', text: `Primärtyp ${t} ist doppelt: ${list.join(', ')}.` });
  }
  const ra = run.players.A?.rom, rb = run.players.B?.rom;
  if (ra && rb && ra.hash !== rb.hash) w.unshift({ level: 'fehler', text: `Ihr nutzt unterschiedliche ROMs (${playerName(run, 'A')}: ${ra.name}, ${playerName(run, 'B')}: ${rb.name}). Für den Randomizer müsst ihr beide exakt dieselbe Original-ROM haben.` });
  if (run.over) w.unshift({ level: 'fehler', text: `Run vorbei: ${run.over.reason}` });
  run.warnings = w;
}
