// Erzeugt src/shared/gamedata.json aus PokeAPI-CSVs (Ordner als Argument).
import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const csv = (f) => fs.readFileSync(path.join(dir, f + '.csv'), 'utf8').trim().split('\n').slice(1).map((l) => l.split(','));
const DE = '6', EN = '9';

const speciesNames = {};
for (const [id, lang, name] of csv('pokemon_species_names')) {
  if (+id > 386) continue;
  speciesNames[id] ??= {};
  if (lang === DE) speciesNames[id].de = name;
  if (lang === EN) speciesNames[id].en = name;
}
// Gen-3-interne Indizes 277..411 (Hoenn-Reihenfolge), Rest 1..251 = National Dex
const hoenn = `Treecko Grovyle Sceptile Torchic Combusken Blaziken Mudkip Marshtomp Swampert Poochyena Mightyena Zigzagoon Linoone Wurmple Silcoon Beautifly Cascoon Dustox Lotad Lombre Ludicolo Seedot Nuzleaf Shiftry Nincada Ninjask Shedinja Taillow Swellow Shroomish Breloom Spinda Wingull Pelipper Surskit Masquerain Wailmer Wailord Skitty Delcatty Kecleon Baltoy Claydol Nosepass Torkoal Sableye Barboach Whiscash Luvdisc Corphish Crawdaunt Feebas Milotic Carvanha Sharpedo Trapinch Vibrava Flygon Makuhita Hariyama Electrike Manectric Numel Camerupt Spheal Sealeo Walrein Cacnea Cacturne Snorunt Glalie Lunatone Solrock Azurill Spoink Grumpig Plusle Minun Mawile Meditite Medicham Swablu Altaria Wynaut Duskull Dusclops Roselia Slakoth Vigoroth Slaking Gulpin Swalot Tropius Whismur Loudred Exploud Clamperl Huntail Gorebyss Absol Shuppet Banette Seviper Zangoose Relicanth Aron Lairon Aggron Castform Volbeat Illumise Lileep Cradily Anorith Armaldo Ralts Kirlia Gardevoir Bagon Shelgon Salamence Beldum Metang Metagross Regirock Regice Registeel Kyogre Groudon Rayquaza Latias Latios Jirachi Deoxys Chimecho`.split(' ');
const byEn = Object.fromEntries(Object.entries(speciesNames).map(([id, n]) => [n.en, +id]));
const internalToNational = {};
for (let i = 1; i <= 251; i++) internalToNational[i] = i;
hoenn.forEach((n, k) => {
  if (!byEn[n]) throw new Error('unknown ' + n);
  internalToNational[277 + k] = byEn[n];
});
if (hoenn.length !== 135) throw new Error('hoenn len ' + hoenn.length);

// Typen (Gen 3: vergangene Typen bis Gen 5 berücksichtigen, Fee gab es nicht)
const typeNames = {};
for (const [id, lang, name] of csv('type_names')) {
  typeNames[id] ??= {};
  if (lang === DE) typeNames[id].de = name;
  if (lang === EN) typeNames[id].en = name;
}
const types = {};
for (const [pid, tid, slot] of csv('pokemon_types')) if (+pid <= 386) (types[pid] ??= [])[+slot - 1] = +tid;
const past = {};
for (const [pid, gen, tid, slot] of csv('pokemon_types_past')) if (+pid <= 386 && +gen >= 3) ((past[pid] ??= {})[gen] ??= [])[+slot - 1] = +tid;
for (const [pid, gens] of Object.entries(past)) types[pid] = gens[Math.min(...Object.keys(gens).map(Number))].filter(Boolean);

const species = {};
for (const [id, n] of Object.entries(speciesNames)) species[id] = { de: n.de, en: n.en, types: types[id].filter(Boolean).map((t) => typeNames[t].de) };

const moves = {};
for (const [id, lang, name] of csv('move_names')) {
  if (+id > 354) continue;
  moves[id] ??= {};
  if (lang === DE) moves[id].de = name;
  if (lang === EN) moves[id].en = name;
}
const moveDe = {};
for (const [id, n] of Object.entries(moves)) moveDe[id] = n.de || n.en;

const natureOrder = 'Hardy Lonely Brave Adamant Naughty Bold Docile Relaxed Impish Lax Timid Hasty Serious Jolly Naive Modest Mild Quiet Bashful Rash Calm Gentle Sassy Careful Quirky'.split(' ');
const natById = {};
for (const [id, lang, name] of csv('nature_names')) {
  natById[id] ??= {};
  if (lang === DE) natById[id].de = name;
  if (lang === EN) natById[id].en = name;
}
const natEn = Object.fromEntries(Object.values(natById).map((n) => [n.en, n.de]));
const natures = natureOrder.map((n) => natEn[n] || n);

fs.writeFileSync(new URL('../src/shared/gamedata.json', import.meta.url), JSON.stringify({ internalToNational, species, moves: moveDe, natures }));
console.log('ok', Object.keys(species).length, 'species', Object.keys(moveDe).length, 'moves');
