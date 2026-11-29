import fs from 'node:fs';
import { parseSave } from '../src/shared/save';
const s = parseSave(fs.readFileSync(process.argv[2]));
const fmt = (m: any) => `${m.nickname} (${m.species} ${m.types.join('/')}) Lv${m.level} ${m.hp !== undefined ? `KP ${m.hp}/${m.stats.maxHp}` : ''} | ${m.nature}${m.shiny ? ' ✨' : ''} | Fundort: ${m.metLocation} (#${m.metLocationId}, Lv${m.metLevel}) | ${m.moves.join(', ')}`;
console.log(s.game, s.trainer, s.playTime, 'Geld', s.money, 'Orden', s.badges.filter(Boolean).length, 'Dex', s.dexOwned, '/', s.dexSeen);
console.log('TEAM'); s.team.forEach((m) => console.log(' ', fmt(m)));
console.log('BOXEN', s.boxes.length); s.boxes.forEach((m) => console.log('  Box', m.box! + 1, fmt(m)));
