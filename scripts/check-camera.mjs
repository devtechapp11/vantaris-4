// Samples the landing camera along the whole scroll (t 0 → 1, 4000 steps, three aspect ratios) and fails if it
// ever enters the tower. Outside the crown, the tower and its exoskeleton fill |x|, |z| < 30 up to y = 602.
// The camera may enter the crown only through the south portal (|x| < 8, under the penthouse slab, whose
// underside is at 577.8), and stay inside it only on the terrace (570.5 < y < 577.5) or, after the penthouse cut, in the penthouse.
//   node scripts/check-camera.mjs
import { sampleCamera, PENT_CUT_AT, ROOF_CUT_AT, PENTHOUSE } from '../src/landing/towerCamera.ts'
import * as THREE from 'three'

const ENVELOPE = 30, TOP = 602, CROWN = { y0: 570, half: 23, portal: 8, slab: 577.5 }
const s = { pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 0, onRail: false }
const bad = []
for (const aspect of [1.6, 1.0, 0.46]) {
  for (let i = 0; i <= 4000; i++) {
    const t = i / 4000
    // the two hard cuts are a single frame: never drawn in between
    if (Math.abs(t - ROOF_CUT_AT) < 0.0003 || Math.abs(t - PENT_CUT_AT) < 0.0012) continue
    const { x, y, z } = sampleCamera(t, 1, aspect, s).pos
    const inEnvelope = Math.abs(x) < ENVELOPE && Math.abs(z) < ENVELOPE && y < TOP
    if (!inEnvelope) continue
    const inCrownVolume = Math.abs(x) < CROWN.half && Math.abs(z) < CROWN.half && y > CROWN.y0
    const inPortal = Math.abs(x) < CROWN.portal && z >= CROWN.half - 0.5 && y > CROWN.y0 + 0.5 && y < CROWN.slab
    const onTerrace = inCrownVolume && y > CROWN.y0 + 0.5 && y < CROWN.slab
    const inPenthouse = t > PENT_CUT_AT && inCrownVolume && y > PENTHOUSE.y + 0.5 && y < PENTHOUSE.y + PENTHOUSE.height - 0.3 && z < PENTHOUSE.glassZ - 0.3
    // the approach between the portal and the envelope edge (z 23 → 30) is open air in front of the crown
    const inFront = Math.abs(x) < CROWN.portal && z >= CROWN.half && y > CROWN.y0 + 0.5
    if (!(onTerrace || inPortal || inPenthouse || inFront)) bad.push(`aspect ${aspect} t ${t.toFixed(4)} → (${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)})`)
  }
}
if (bad.length) {
  console.error(`check-camera: ${bad.length} samples inside the tower, first:\n  ${bad.slice(0, 8).join('\n  ')}`)
  process.exit(1)
}
console.log('check-camera: the camera never enters the tower (3 aspect ratios × 4001 samples).')
