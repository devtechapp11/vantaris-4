// Rebuilds public/models/*.glb: Blender (headless) models the assets, gltf-transform optimises them.
//   node scripts/build-3d-assets.mjs            (BLENDER=/path/to/Blender to override the binary)
//
// Simplification is held to 0.05 % of the bounds (~1 mm on a Vale): it only drops redundant subdivision.
// Compression is quantisation (KHR_mesh_quantization), not Draco: three.js reads it with no decoder, whereas
// Draco needs a WASM decoder in a blob: worker, which the production CSP (no 'wasm-unsafe-eval', no blob:
// workers) would block. No palette merge: the runtime finds materials by name.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const blender = [
  process.env.BLENDER,
  join(homedir(), 'Applications/Blender.app/Contents/MacOS/Blender'),
  '/Applications/Blender.app/Contents/MacOS/Blender',
  'blender',
].find((p) => p && (p === 'blender' || existsSync(p)))

const raw = mkdtempSync(join(tmpdir(), 'vantaris-3d-'))
const out = 'public/models'
mkdirSync(out, { recursive: true })

execFileSync(blender, ['--background', '--factory-startup', '--python', 'scripts/build-3d-assets.py', '--', raw], { stdio: ['ignore', 'ignore', 'inherit'] })

for (const f of readdirSync(raw).filter((n) => n.endsWith('.glb'))) {
  execFileSync('npx', [
    'gltf-transform', 'optimize', join(raw, f), join(out, f),
    '--compress', 'quantize', '--simplify-error', '0.0005', '--palette', 'false', '--instance', 'false',
    '--texture-compress', 'false', '--join-named', 'false',
  ], { stdio: ['ignore', 'ignore', 'inherit'] })
  console.log(`✓ ${out}/${f} (${Math.round(statSync(join(out, f)).size / 1024)} Ko)`)
}
