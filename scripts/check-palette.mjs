// Palette guard: fails the build when a colour outside the « Prism Chrome »
// palette appears in src/. Hex, rgb()/rgba() and hsl()/hsla() literals are
// checked; CSS variables and color-mix() of variables are always fine.
// The four prism hues (the dispersion of light) may only be written in
// src/styles/tokens.css: everywhere else they are used through var(--prism-*).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../src/', import.meta.url));
const EXT = new Set(['.js', '.jsx', '.ts', '.tsx', '.css', '.frag', '.vert', '.glsl']);

const ALLOWED = [
  // void and steel
  '05070B', '0A0D13', '12161D', '1C222B', '2A3039', '5B6470', '9AA3AE',
  // chrome
  'FFFFFF', 'F8FAFC', 'E6E9EE', 'C9CED6', '8A929D', '7C848F',
  // right / wrong answers only, always with an icon
  '7FB89A', 'C98A8A',
  // pure black
  '000000',
];
// Vantaris Tower (landing): sky, windows, cloth and ticket paper, declared in tokens.css only.
// Golden hour (sky gradient FFB980 → E89A6B → C9B8C4 → 1E3B66, sun key, hemisphere ground), the masts' beacons.
const TOWER = ['0B1220', '0E1A2E', '1E3B66', '1A2740', 'C9B8C4', 'E89A6B', 'E6EDF5', 'C9D6E3', '2A2E35', 'DCE3EA', '1B2433', '22262D', 'EDEBE6', 'FFB980', 'FFD6B0', '132238', '2A3B55', 'E0453A'];
// Prism: edges and reflections only, and only declared in tokens.css.
const PRISM = ['A8E6F0', 'C7BEFF', 'FFD8C7', 'D9F7E0'];
const TOKENS = 'styles/tokens.css';
const allowed = new Set(ALLOWED);
const prism = new Set([...PRISM, ...TOWER]);
const triplet = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join(',');
const rgbAllowed = new Set(ALLOWED.map(triplet));
const rgbPrism = new Set([...PRISM, ...TOWER].map(triplet));

const HEX = /#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const RGB = /rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/g;
const HSL = /hsla?\(/g;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (EXT.has(extname(p))) out.push(p);
  }
  return out;
}

const norm = (h) => {
  const v = h.length <= 4 ? h.slice(0, 3).split('').map((c) => c + c).join('') : h.slice(0, 6);
  return v.toUpperCase();
};

const problems = [];
for (const file of walk(ROOT)) {
  const inTokens = relative(ROOT, file).split('\\').join('/') === TOKENS;
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    const at = `${relative(process.cwd(), file)}:${i + 1}`;
    for (const m of line.matchAll(HEX)) {
      const h = norm(m[1]);
      if (allowed.has(h) || (inTokens && prism.has(h))) continue;
      problems.push(`${at}  ${m[0]}${prism.has(h) ? '  (prism: use var(--prism-*) outside tokens.css)' : ''}`);
    }
    for (const m of line.matchAll(RGB)) {
      const t = `${+m[1]},${+m[2]},${+m[3]}`;
      if (rgbAllowed.has(t) || (inTokens && rgbPrism.has(t))) continue;
      problems.push(`${at}  ${m[0]}…)`);
    }
    for (const m of line.matchAll(HSL)) problems.push(`${at}  ${m[0]}…)`);
  });
}

// Gold exists only as a linear vec3 in src/vale/midas.ts (promotions and the
// landing demo): never in CSS, never anywhere else.
const GOLD = '0.766, 0.336';
for (const file of walk(ROOT)) {
  if (relative(ROOT, file).split('\\').join('/') === 'vale/midas.ts') continue;
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (line.includes(GOLD)) problems.push(`${relative(process.cwd(), file)}:${i + 1}  gold outside src/vale/midas.ts`);
  });
}

// The landing's 3D code reads every colour from tokens.css (readTokenColor): no hex at all in src/landing.
for (const file of walk(join(ROOT, 'landing'))) {
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    for (const m of line.matchAll(HEX)) problems.push(`${relative(process.cwd(), file)}:${i + 1}  ${m[0]}  (hex in src/landing: use a token)`);
  });
}

// The golden-hour light stays light: its tokens may be read by the landing's 3D scene (sky, lights, shaders,
// the Vales' materials) and declared in tokens.css, nowhere else. No warm/gold interface on the landing: its
// CSS and its DOM components never use them (gold UI is reserved for the /app promotions, src/vale/midas.ts).
const SUNSET_TOKENS = ['--sunset-warm', '--sunset-gold', '--sun-key', '--prism-peach'];
const SUNSET_OK = new Set([
  TOKENS,
  'landing/cityMaterials.ts', 'landing/TowerScene.tsx', 'landing/TowerModel.tsx', 'landing/TowerVales.tsx', 'landing/ValeFigure.tsx',
]);
const PEACH_OK = /^(?!landing\/)|^landing\/(cityMaterials|TowerScene|TowerModel|TowerVales|ValeFigure)\.tsx?$/; // the prism peach keeps its edge uses outside the landing
for (const file of walk(ROOT)) {
  const rel = relative(ROOT, file).split('\\').join('/');
  if (SUNSET_OK.has(rel)) continue;
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    for (const tok of SUNSET_TOKENS) {
      if (!line.includes(tok)) continue;
      if (tok === '--prism-peach' && PEACH_OK.test(rel)) continue;
      problems.push(`${relative(process.cwd(), file)}:${i + 1}  ${tok}: golden-hour light, allowed in tokens.css and the landing's 3D files only`);
    }
  });
}

if (problems.length) {
  console.error(`check-palette: ${problems.length} colour(s) outside the Prism Chrome palette:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('check-palette: every colour is on palette.');
