// Every Vale stands ON the floor: the lowest point of each GLB (its soles) is at y = 0, to the millimetre
// (no floating, no sinking). The runtime then sets each figure on the top face of what it stands on.
//   node scripts/check-grounding.mjs
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { getBounds } from '@gltf-transform/functions'

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
const files = ['vale-analyst', 'vale-associate', 'vale-vp', 'vale-md-rooftop', 'vale-md-penthouse']
let bad = 0
for (const f of files) {
  const doc = await io.read(`public/models/${f}.glb`)
  const { min, max } = getBounds(doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0])
  const ok = Math.abs(min[1]) <= 0.001
  if (!ok) bad++
  console.log(`${ok ? 'ok ' : 'BAD'} ${f}: soles at y = ${(min[1] * 1000).toFixed(1)} mm, neck top ${max[1].toFixed(3)} m`)
}
if (bad) {
  console.error(`check-grounding: ${bad} figure(s) not standing on y = 0`)
  process.exit(1)
}
console.log('check-grounding: every Vale stands on y = 0 (±1 mm).')
