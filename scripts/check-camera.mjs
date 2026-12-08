// Samples the landing camera along the whole scroll (t 0 → 1, 4000 steps, three aspect ratios) and fails if it
// ever enters the tower, clips a Vale or crosses a railing. The path is one continuous shot (no cuts), so every
// sample counts. Outside the crown, the tower and its exoskeleton fill |x|, |z| < 30 up to y = 602.
// The crown is entered and left only through openings:
//   the south portal under the penthouse slab (|x| < 8, 570 < y < 577.5): the terrace, in and out, above the
//   railing (its handrail tops out at 571.1, the camera stays above 571.5 where it crosses the deck's edge);
//   the penthouse's open door in the south glass (x in [-4.35, -1.65], 580 < y < 584.6), after PENT_FROM.
// The open corridor in front of the crown (−8 < x < 12, z 24.2 → 26.5: past the blades' 23.8, short of the rail's
// 26.45) joins the portal to the panoramic cabin. The cabin (3 × 3 m, glass on three sides) is entered and left
// only through its 1 m door on the tower side; on the rail the camera stays inside it.
//   node scripts/check-camera.mjs
import { sampleCamera, followCamera, PENTHOUSE, ROOF_VALES, FLOOR_Y, PENT_FROM, CABIN_AT, CABIN_DOOR, FLOOR_VALE, floorValeX } from '../src/landing/towerCamera.ts'
import { TOWER_T_DAMP, LENIS_LERP } from '../src/landing/towerFeel.ts'
import * as THREE from 'three'

const ENVELOPE = 30, TOP = 602, CROWN = { y0: 570, half: 23, portal: 8, slab: 577.5 }
const RAIL_TOP = 571.5
const DOOR = { x0: PENTHOUSE.door.x0 + 0.25, x1: PENTHOUSE.door.x1 - 0.25, y0: PENTHOUSE.y + 0.4, y1: PENTHOUSE.y + 4.6 }
// a Vale is a 0.45 m cylinder from its feet to 2 m: the camera never comes inside it
const VALES = [
  ...ROOF_VALES.xs.map((x) => [x, FLOOR_Y.PH, ROOF_VALES.z]),
  PENTHOUSE.md,
  ...[['01', 25], ['02', 24], ['03', 23]].map(([f, face]) => [floorValeX(f), FLOOR_Y[f], face - FLOOR_VALE.back]),
]
const CAB = { x0: CABIN_AT.x - 1.5, x1: CABIN_AT.x + 1.5, z0: CABIN_AT.z - 1.5, z1: CABIN_AT.z + 1.5, h: CABIN_AT.h }
const s = { pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 0, onRail: false, cabinY: 0, leash: 2 }
const bad = []
let prev = null
/** Checks one camera position (t: the scroll progress it belongs to; prev: the previous position, or null). */
function check(t, x, y, z, label, cabinY) {
    const at = `${label} t ${t.toFixed(4)} → (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})`
    // the cabin: its faces are crossed only through the door; on the rail the camera is inside it
    const inCabinY = y > cabinY + 0.3 && y < cabinY + CAB.h - 0.2
    const inCabin = x > CAB.x0 + 0.12 && x < CAB.x1 - 0.12 && z > CAB.z0 + 0.12 && z < CAB.z1 - 0.12 && inCabinY
    if (prev && inCabinY) {
      const crosses = (a, b, v) => (a - v) * (b - v) <= 0 && a !== b
      if (crosses(prev.z, z, CAB.z0) && x > CAB.x0 && x < CAB.x1) {
        const inDoor = x > CABIN_DOOR.x0 + 0.12 && x < CABIN_DOOR.x1 - 0.12 && y < cabinY + CABIN_DOOR.h - 0.15
        if (!inDoor) bad.push(`${at}: through the cabin's back wall, not its door`)
      }
      if (crosses(prev.z, z, CAB.z1) && x > CAB.x0 && x < CAB.x1) bad.push(`${at}: through the cabin's front glass`)
      if ((crosses(prev.x, x, CAB.x0) || crosses(prev.x, x, CAB.x1)) && z > CAB.z0 && z < CAB.z1) bad.push(`${at}: through the cabin's side glass`)
    }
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
    if (!inEnvelope) return
    const inCrownVolume = Math.abs(x) < CROWN.half && Math.abs(z) < CROWN.half && y > CROWN.y0
    const onTerrace = inCrownVolume && y > CROWN.y0 + 0.5 && y < CROWN.slab
    const inPenthouse = t > PENT_FROM && inCrownVolume && y > PENTHOUSE.y + 0.5 && y < PENTHOUSE.y + PENTHOUSE.height - 0.3 && z < gz + 0.5
    // open air in front of the crown (z 23 → 30), above the deck: the portal's mouth and the door's porch
    const inFront = Math.abs(x) < CROWN.portal && z >= CROWN.half - 0.5 && y > CROWN.y0 + 0.5
    const inCorridor = x > -CROWN.portal && x < CAB.x0 + 1.5 && z > 24.2 && z < 26.5 && y > CROWN.y0 + 0.5 && y < 590
    const inDoorway = x > CABIN_DOOR.x0 + 0.12 && x < CABIN_DOOR.x1 - 0.12 && z >= 26.4 && z <= CAB.z0 + 0.2 && y > cabinY + 0.3 && y < cabinY + CABIN_DOOR.h - 0.15
    if (!(onTerrace || inPenthouse || inFront || inCorridor || inCabin || inDoorway)) bad.push(`${at}: inside the tower`)
}

// 1. The path itself (what a still scroll shows)
for (const aspect of [1.6, 1.0, 0.46]) {
  prev = null
  for (let i = 0; i <= 4000; i++) {
    const t = i / 4000
    const { x, y, z } = sampleCamera(t, 1, aspect, s).pos
    check(t, x, y, z, `aspect ${aspect}`, s.cabinY)
  }
}
const pathBad = bad.length

// 2. The camera in motion: the runtime's whole chain at 60 fps. The page scrolls at a steady speed (a full
// descent, then a climb back, in `secs`), Lenis smooths it (lerp), t follows (TOWER_T_DAMP), then the camera's
// position follows its sample (CAM_DAMP, held to CAM_LEASH metres). A damped camera cuts corners: this is where
// it would go through a wall.
const dt = 1 / 60
for (const secs of [2.5, 5, 10, 25]) {
  for (const aspect of [1.6, 0.46]) {
    prev = null
    let scroll = 0, t = 0
    const cam = new THREE.Vector3()
    let first = true
    const frames = Math.round(secs / dt)
    for (let f = 0; f <= frames * 2 + 120; f++) {
      const goal = f <= frames ? f / frames : Math.max(0, 1 - (f - frames - 60) / frames)
      scroll = THREE.MathUtils.damp(scroll, goal, LENIS_LERP * 60, dt)
      t = THREE.MathUtils.damp(t, scroll, TOWER_T_DAMP, dt)
      sampleCamera(t, 1, aspect, s)
      if (first) cam.copy(s.pos)
      else followCamera(cam, s.pos, dt, s.leash)
      first = false
      // as at runtime: on the rail the cabin rides with the camera
      check(t, cam.x, cam.y, cam.z, `moving (${secs} s, aspect ${aspect})`, s.onRail ? cam.y - (s.pos.y - s.cabinY) : s.cabinY)
    }
  }
}
if (bad.length) {
  console.error(`check-camera: ${pathBad} bad samples on the path, ${bad.length - pathBad} in motion; first:\n  ${bad.slice(0, 10).join('\n  ')}`)
  process.exit(1)
}
console.log('check-camera: one continuous shot, never inside the tower, a Vale or a railing (the path: 3 aspect ratios × 4001 samples; in motion: descents of 2.5 to 25 s, damped as at runtime).')
