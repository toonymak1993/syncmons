// Kopiert EmulatorJS + mGBA-Core aus node_modules nach public/emulatorjs (wird mitgehostet, kein CDN nötig).
import fs from 'node:fs';
const dst = new URL('../public/emulatorjs/data/', import.meta.url);
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(new URL('../node_modules/@emulatorjs/emulatorjs/data/', import.meta.url), dst, { recursive: true });
const core = new URL('../node_modules/@emulatorjs/core-mgba/', import.meta.url);
for (const f of fs.readdirSync(core)) {
  if (f.endsWith('.data')) fs.copyFileSync(new URL(f, core), new URL('cores/' + f, dst));
}
fs.cpSync(new URL('reports/', core), new URL('cores/reports/', dst), { recursive: true });
console.log('EmulatorJS nach public/emulatorjs kopiert');
