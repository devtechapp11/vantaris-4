// Samples the landing camera along the whole scroll (t 0 → 1, 4000 steps, three aspect ratios) and fails if it
// ever enters the tower, clips a Vale or crosses a railing. The path is one continuous shot (no cuts), so every
// sample counts. Outside the crown, the tower and its exoskeleton fill |x|, |z| < 30 up to y = 602.
// The crown is entered and left only through openings:
//   the south portal under the penthouse slab (|x| < 8, 570 < y < 577.5): the terrace, in and out, above the
//   railing (its handrail tops out at 571.1, the camera stays above 571.5 where it crosses the deck's edge);
//   the penthouse's open door in the south glass (x in [-4.35, -1.65], 580 < y < 584.6), after PENT_FROM.
//   node scripts/check-camera.mjs
import { sampleCamera, PENTHOUSE, ROOF_VALES, FLOOR_Y, PENT_FROM } from '../src/landing/towerCamera.ts'
import * as THREE from 'three'

const ENVELOPE = 30, TOP = 602, CROWN = { y0: 570, half: 23, portal: 8, slab: 577.5 }
const RAIL_TOP = 571.5
const DOOR = { x0: PENTHOUSE.door.x0 + 0.25, x1: PENTHOUSE.door.x1 - 0.25, y0: PENTHOUSE.y + 0.4, y1: PENTHOUSE.y + 4.6 }
// a Vale is a 0.45 m cylinder from its feet to 2 m: the camera never comes inside it
const VALES = [
  ...ROOF_VALES.xs.map((x) => [x, FLOOR_Y.PH, ROOF_VALES.z]),
  PENTHOUSE.md,
]
const s = { pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 0, onRail: false, cabinY: 0 }
const bad = []
let prev = null
for (const aspect of [1.6, 1.0, 0.46]) {
  prev = null
  for (let i = 0; i <= 4000; i++) {
    const t = i / 4000
    const { x, y, z } = sampleCamera(t, 1, aspect, s).pos
    const at = `aspect ${aspect} t ${t.toFixed(4)} → (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})`
    for (const [vx, vy, vz] of VALES) {
      if (Math.hypot(x - vx, z - vz) < 0.45 && y > vy - 0.1 && y < vy + 2) bad.push(`${at}: inside a Vale`)
    }
    // the deck's south edge (railing) at z = 23: crossed only above the handrail
    if (prev && (prev.z - CROWN.half) * (z - CROWN.half) <= 0 && Math.abs(x) < CROWN.portal && y < CROWN.slab && y < RAIL_TOP) {
      bad.push(`${at}: through the terrace railing`)
    }
    // the penthouse's south glass at z = 22.6: crossed only through the door
    const gz = PENTHOUSE.glassZ
    if (prev && (prev.z - gz) * (z - gz) <= 0 && y > PENTHOUSE.y && y < PENTHOUSE.y + PENTHOUSE.height) {
      const inDoor = x > DOOR.x0 && x < DOOR.x1 && y > DOOR.y0 && y < DOOR.y1
      if (!inDoor) bad.push(`${at}: through the penthouse glass, not its door`)
    }
    prev = { x, y, z }
    const inEnvelope = Math.abs(x) < ENVELOPE && Math.abs(z) < ENVELOPE && y < TOP
    if (!inEnvelope) continue
    const inCrownVolume = Math.abs(x) < CROWN.half && Math.abs(z) < CROWN.half && y > CROWN.y0
    const onTerrace = inCrownVolume && y > CROWN.y0 + 0.5 && y < CROWN.slab
    const inPenthouse = t > PENT_FROM && inCrownVolume && y > PENTHOUSE.y + 0.5 && y < PENTHOUSE.y + PENTHOUSE.height - 0.3 && z < gz + 0.5
    // open air in front of the crown (z 23 → 30), above the deck: the portal's mouth and the door's porch
    const inFront = Math.abs(x) < CROWN.portal && z >= CROWN.half - 0.5 && y > CROWN.y0 + 0.5
    if (!(onTerrace || inPenthouse || inFront)) bad.push(`${at}: inside the tower`)
  }
}
if (bad.length) {
  console.error(`check-camera: ${bad.length} bad samples, first:\n  ${bad.slice(0, 10).join('\n  ')}`)
  process.exit(1)
}
console.log('check-camera: one continuous shot, never inside the tower, a Vale or a railing (3 aspect ratios × 4001 samples).')
