// Soullink-Logik (Nuzlocke Soullink Duo). Läuft auf dem Server, wird aber auch im Client für Typen genutzt.
import type { Mon, SaveSummary } from './save';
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
  order: number;
}

export interface Rules {
  primaryTypeClause: boolean; // kein Primärtyp doppelt in beiden Teams zusammen
  levelCap: boolean;
  nicknames: boolean;
  dupesClause: boolean;
  shinyClause: boolean;
}

export interface PlayerState {
  name: string;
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
}

export const DEFAULT_RULES: Rules = { primaryTypeClause: true, levelCap: true, nicknames: true, dupesClause: true, shinyClause: true };

// Höchstes Level des nächsten Arenaleiters / der Top 4 in FeuerRot/BlattGrün
export const LEVEL_CAPS = [14, 21, 24, 29, 43, 43, 47, 50, 63];
export const CAP_NAMES = ['Rocko', 'Misty', 'Major Bob', 'Erika', 'Koga', 'Sabrina', 'Pyro', 'Giovanni', 'Top 4 & Champ'];

// Orte, die keine "Route" sind (Geschenke/Tausch) – zählen nicht als Begegnung
const NOT_A_ROUTE = new Set([0xfd, 0xfe, 0xff]);

export function newRun(room: string): RunState {
  return { room, createdAt: Date.now(), rules: { ...DEFAULT_RULES }, players: {}, encounters: {}, extras: [], log: [], warnings: [] };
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

/** Neuer Spielstand eines Spielers: Begegnungen zuordnen, Tode erkennen, Regeln prüfen. */
export function applySave(run: RunState, slot: Slot, save: SaveSummary) {
  const p = (run.players[slot] ??= { name: '', online: true });
  p.save = save;
  p.lastSaveAt = Date.now();

  const mons = [...save.team, ...save.boxes].filter((m) => !m.isEgg);
  const seen = new Set<number>();
  const knownPids = new Map<number, Encounter>();
  for (const e of Object.values(run.encounters)) if (e[slot]) knownPids.set(e[slot]!.pid, e);

  for (const m of mons) {
    seen.add(m.pid);
    const known = knownPids.get(m.pid);
    if (known) {
      const before = known[slot]!;
      if (before.species !== m.species) log(run, `${playerName(run, slot)}: ${before.nickname || before.species} hat sich zu ${m.species} entwickelt!`);
      known[slot] = ref(m);
    } else if (!run.extras.some((x) => x.slot === slot && x.pid === m.pid)) {
      if (NOT_A_ROUTE.has(m.metLocationId)) continue; // Tausch/Ei/Event zählen nicht als Routen-Begegnung
      const enc = (run.encounters[m.metLocationId] ??= { locationId: m.metLocationId, location: locationName(m.metLocationId), order: Object.keys(run.encounters).length });
      if (!enc[slot] && !enc.failed?.[slot]) {
        enc[slot] = ref(m);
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
  // Freigelassene Pokémon
  for (const e of Object.values(run.encounters)) if (e[slot] && !seen.has(e[slot]!.pid)) e[slot]!.where = 'weg';

  // Tode: KP 0 im Team
  for (const m of save.team) {
    if (!m.fainted) continue;
    const e = knownPidsAfter(run, slot).get(m.pid);
    if (e && !e.dead) killEncounter(run, e, slot, `${m.nickname} ist besiegt worden`);
  }
  // Wipe: ganzes Team besiegt
  if (save.team.length > 0 && save.team.every((m) => m.fainted) && !run.over) {
    run.over = { at: Date.now(), reason: `${playerName(run, slot)} hatte einen Team-Wipe.` };
    log(run, `💀 Run vorbei: ${run.over.reason}`);
  }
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
      const enc = (run.encounters[a.locationId] ??= { locationId: a.locationId, location: a.location || locationName(a.locationId), order: Object.keys(run.encounters).length });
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

/** Regelprüfung -> Warnungen */
export function evaluate(run: RunState) {
  const w: Warning[] = [];
  const encs = Object.values(run.encounters);
  const bySlotPid = (s: Slot) => new Map(encs.filter((e) => e[s]).map((e) => [e[s]!.pid, e]));

  for (const s of ['A', 'B'] as Slot[]) {
    const save = run.players[s]?.save;
    if (!save) continue;
    const name = playerName(run, s);
    const map = bySlotPid(s);
    for (const m of save.team) {
      if (m.isEgg) continue;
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
      const badges = save.badges.filter(Boolean).length;
      const cap = LEVEL_CAPS[Math.min(badges, LEVEL_CAPS.length - 1)];
      for (const m of save.team) if (m.level > cap) w.push({ level: 'fehler', slot: s, text: `${name}: ${m.nickname} (Lv ${m.level}) ist über dem Level-Cap ${cap} (${CAP_NAMES[Math.min(badges, CAP_NAMES.length - 1)]}).` });
    }
  }

  if (run.rules.primaryTypeClause) {
    const owners = new Map<string, string[]>();
    for (const s of ['A', 'B'] as Slot[])
      for (const m of run.players[s]?.save?.team ?? []) {
        const t = m.types[0];
        if (!t || m.isEgg) continue;
        owners.set(t, [...(owners.get(t) ?? []), `${m.nickname} (${playerName(run, s)})`]);
      }
    for (const [t, list] of owners) if (list.length > 1) w.push({ level: 'fehler', text: `Primärtyp ${t} ist doppelt: ${list.join(', ')}.` });
  }
  if (run.over) w.unshift({ level: 'fehler', text: `Run vorbei: ${run.over.reason}` });
  run.warnings = w;
}
