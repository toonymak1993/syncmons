// Fundorte (Kartenabschnitte) in FeuerRot/BlattGrün, Index = "met location" im Spielstand.
const KANTO: string[] = [
  'Alabastia', 'Vertania City', 'Marmoria City', 'Azuria City', 'Lavandia', 'Orania City', 'Prismania City', 'Fuchsania City',
  'Zinnoberinsel', 'Indigo Plateau', 'Saffronia City', 'Route 4 (Pokécenter)', 'Route 10 (Pokécenter)',
];
const AFTER_ROUTES: string[] = [
  'Vertania-Wald', 'Mondberg', 'M.S. Anne', 'Tunnelpfad', 'Tunnelpfad 2', 'Digda-Höhle', 'Siegesstraße', 'Rocket-Versteck',
  'Silph Co.', 'Pokémon-Villa', 'Safari-Zone', 'Pokémon-Liga', 'Felstunnel', 'Seeschauminseln', 'Pokémon-Turm', 'Azuria-Höhle',
  'Kraftwerk', 'Eiland Eins', 'Eiland Zwei', 'Eiland Drei', 'Eiland Vier', 'Eiland Fünf', 'Eiland Sieben', 'Eiland Sechs',
  'Feuerweg', 'Schatzstrand', 'Kap Klippe', 'Bindebrücke', 'Eiland-Drei-Hafen', 'Sevii 6', 'Sevii 7', 'Sevii 8', 'Sevii 9',
  'Prachtresort', 'Wasserlabyrinth', 'Eiland-Fünf-Wiese', 'Gedenksäule', 'Ausgestoßeneninsel', 'Grünpfad', 'Wasserpfad',
  'Ruinental', 'Trainerturm', 'Schluchteingang', 'Siebtschlucht', 'Tanoby-Ruinen', 'Sevii 22', 'Sevii 23', 'Sevii 24',
  'Nabelfels', 'Glutberg', 'Beerenwald', 'Eisfallhöhle', 'Rocket-Lager', 'Trainerturm 2', 'Punktloch', 'Verlorene Höhle',
  'Musterbusch', 'Wechselhöhle', 'Tanoby-Kammern', 'Eiland-Drei-Pfad', 'Tanoby-Schlüssel', 'Geburtsinsel',
];
const NAMES: Record<number, string> = {};
KANTO.forEach((n, i) => (NAMES[0x58 + i] = n));
for (let r = 1; r <= 25; r++) NAMES[0x64 + r] = `Route ${r}`;
AFTER_ROUTES.forEach((n, i) => (NAMES[0x7e + i] = n));
NAMES[0xfd] = 'Ei (Geschenk)';
NAMES[0xfe] = 'Tausch (im Spiel)';
NAMES[0xff] = 'Schicksalhafte Begegnung';

export function locationName(id: number): string {
  return NAMES[id] ?? `Ort #${id}`;
}
