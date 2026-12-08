import * as THREE from 'three'
import { CAM_DAMP, CAM_LEASH, damp } from './towerFeel.ts'

/**
 * The landing camera. 1 unit = 1 metre. One continuous move from the first frame to the last: no hard cut, no
 * black frame, and (checked by scripts/check-camera.mjs) never inside a wall.
 *
 * Four acts, one rhythm (igloo.inc): dense, every step of the trackpad moves the image.
 *  1. Skyline (t 0 → 0.18): the tower alone against the sunset, the manifesto, the dive and the climb to the crown.
 *  2. Rooftop (0.18 → 0.42): in through the crown's south portal (|x| < 8, under the penthouse slab, over the
 *     glass railing) to the trio at the railing, then out again, east along the open corridor between the crown's
 *     blades and the rail (z ≈ 25), and in through the panoramic cabin's door (its tower side).
 *  3. Elevator (0.42 → 0.78): the camera rides INSIDE the cabin, locked to it (the cabin follows the camera,
 *     never the reverse, so a fast flick can't put a pane through the lens). Its glass frame is always in shot:
 *     between floors it looks out through the front glass at the city rushing past; on each trading floor it
 *     turns to the floor's Vale, through the side glass and the facade's clear panel.
 *  4. Penthouse (0.78 → 1): out through the cabin's door at the summit, west along the corridor, in through the
 *     penthouse's open glass door (x ≈ −3), around the MD to face him.
 * Nothing stands still: every act is a slow dolly, so each scroll step moves the image.
 * Three lens sets by aspect (wide ≥ 1.5; narrow 0.65–1.5: tablets, 4:3; phone < 0.65).
 */
export const focalToFov = (mm: number) => THREE.MathUtils.radToDeg(2 * Math.atan(12 / mm))

type V3 = readonly [number, number, number]
type Pose = { pos: V3; target: V3 }

/** The rooftop trio at the railing (x from the MD to the Analyst), and the MD's penthouse mark. */
export const ROOF_VALES = { xs: [-9.2, -7.2, -5.2] as const, z: 20.8 } as const
export const PENTHOUSE = { y: 580, height: 6, glassZ: 22.6, md: [3, 580, 20.6] as const, door: { x0: -4.35, x1: -1.65 } }
/** The top faces the Vales stand on: the terrace's polished stone (2 cm proud of the crown's base line, 570) and
 *  the penthouse's polished floor (its plane sits 5 mm under the slab line, 580). */
export const DECK_TOP = 570.02
export const PENT_FLOOR_TOP = 579.995
/** Floor plates (y of the floor). */
export const FLOOR_Y = { '01': 150, '02': 300, '03': 450, PH: 570 } as const
/** The panoramic cabin: centre of its floor in x/z (y rides). */
export const CABIN_AT = { x: 12, z: 28.1, h: 3.2 } as const
/** The cabin's door: on its tower side (z = CABIN_AT.z − 1.5), x from 10.54 to 11.75 (cabin-local −1.46 … −0.25),
 *  2.3 m high. The camera's eye in the cabin: 1.7 m over its floor, near the door. */
export const CABIN_DOOR = { x0: CABIN_AT.x - 1.46, x1: CABIN_AT.x - 0.25, h: 2.3, z: CABIN_AT.z - 1.5 } as const
const EYE = { x: CABIN_AT.x - 0.72, y: 1.7, z: CABIN_AT.z - 0.15 } as const
/** Where each floor's Vale stands: in front of the desks, near the cabin's side of the room, turned to it. */
export const FLOOR_VALE = { x: 10.1, back: 2, turn: 0.55, dx: { '01': 0, '02': -0.55, '03': 0 } } as const
/** A floor Vale's x: in the cabin door's line of sight, clear of the façade's mullions. */
export const floorValeX = (f: '01' | '02' | '03') => FLOOR_VALE.x + FLOOR_VALE.dx[f]

const MD_CHEST: V3 = [3, 581.25, 20.6]

export const KF = {
  KF1: { pos: [0, 180, 1600], target: [0, 300, 0] },        // act 1a: the sunset hook, 35 mm
  KF1b: { pos: [25, 290, 1100], target: [0, 360, 0] },      // act 1b: the reveal, 50 mm
  KF2: { pos: [60, 420, 650], target: [0, 450, 0] },        // act 2: the tower locked after the crash zoom, 85 mm
  KF3: { pos: [40, 556, 210], target: [0, 578, 20] },       // climbing to the crown, still outside
  KF3b: { pos: [-2, 579, 42], target: [-4, 576, 10] },      // facing the south portal, 12 m out
  KF3c: { pos: [-4, 577, 24], target: [-14, 571, -20] },    // in the portal, above the railing
  KF3d: { pos: [-10, 574.5, 15], target: [-60, 569, 26] },  // the look sweeps west, across the city
  // Rooftop: 3/4 behind, on the open terrace under the penthouse slab (deck 570, slab 577.8–580), the three
  // Vales together at the railing, facing the river and the far bank.
  KF4: { pos: [-13, 572.3, 9], target: [6, 571.4, 48] },
  KF4h: { pos: [-11.9, 572.25, 10.6], target: [6, 571.3, 48] }, // the rooftop's slow dolly toward the railing
  // out through the portal, over the trio's heads and the railing, east along the corridor in front of the
  // crown (its blades end at z 23.8, the rail starts at 26.4), through the cabin's door, then the city ahead
  X1: { pos: [-6.6, 574.6, 19.4], target: [4, 571.8, 52] },
  X2: { pos: [-2.6, 574.9, 25.2], target: [14, 573.5, 30] },
  X3: { pos: [6.2, 574.45, 24.9], target: [EYE.x, 574.3, CABIN_AT.z] },
  X4: { pos: [EYE.x, 574.32, 25.15], target: [EYE.x - 0.4, 574.1, 34] },
  X5: { pos: [EYE.x, 574.3, EYE.z], target: [EYE.x - 9, 571, 60] },
  // Penthouse (floor 580): out of the cabin's door, west along the corridor, in through the penthouse's door,
  // around the MD, who faces the camera from the south glass.
  P0: { pos: [EYE.x, 582.3, EYE.z], target: [EYE.x - 0.3, 582.2, 18] },
  P0b: { pos: [EYE.x - 0.1, 582.3, 25.1], target: [-2, 582.1, 24] },
  P0c: { pos: [3.5, 582.2, 25.0], target: [-3, 581.9, 21] },
  P1: { pos: [-3, 581.95, 25.3], target: MD_CHEST },
  P2: { pos: [-3, 581.8, 20.2], target: MD_CHEST },
  P3: { pos: [0.4, 581.7, 13.8], target: MD_CHEST },
  KF5a: { pos: [3.45, 581.6, 14.1], target: [3, 581.2, 20.6] },
  KF5: { pos: [3.35, 581.55, 15.3], target: [3, 581.2, 20.6] },
} as const satisfies Record<string, Pose>

/** Focal lengths (mm, full-frame equivalent) per screen shape. */
export const LENSES = {
  // kf4 / kf5 are wide because Vale is framed whole, at a few metres, with the city behind him.
  // cabin: wide enough that the cabin's own posts, transom and ceiling frame the shot; floor: through its glass
  wide: { kf1: 35, kf1b: 50, crash: 85, kf4: 55, cabin: 26, floor: 36, kf5: 35 },
  narrow: { kf1: 21, kf1b: 30, crash: 51, kf4: 34, cabin: 19, floor: 24, kf5: 28 },
  phone: { kf1: 18, kf1b: 24, crash: 40, kf4: 24, cabin: 15, floor: 18, kf5: 22 },
} as const
type Lens = keyof (typeof LENSES)['wide']

/** A floor's face (the volume's half size) and where its Vale's chest is. */
const FACE: Record<'01' | '02' | '03', number> = { '01': 25, '02': 24, '03': 23 }
const valeChest = (f: '01' | '02' | '03', out: THREE.Vector3) => out.set(floorValeX(f), FLOOR_Y[f] + 1.15, FACE[f] - FLOOR_VALE.back)

// Approach: time (0–1) → curve parameter u. Every hold still moves (a tenth of the next segment).
const APPROACH = ['KF1', 'KF1b', 'KF2', 'KF3', 'KF3b', 'KF3c', 'KF3d', 'KF4', 'KF4h', 'X1', 'X2', 'X3', 'X4', 'X5'] as const
const N = APPROACH.length - 1
const U = (i: number) => i / N
const DRIFT = 0.1 / N
const CURVE_MAP: readonly (readonly [number, number])[] = [
  [0.0, U(0)], [0.025, U(0) + DRIFT],   // KF1, drifting (the hook: the tower alone in the sunset)
  [0.045, U(1)], [0.065, U(1) + DRIFT], // KF1b (the reveal: the manifesto)
  [0.1, U(2)], [0.15, U(2) + DRIFT * 0.5], // KF2 (the dive; the crash zoom happens on the way in)
  [0.165, U(3)],                        // KF3 (climb)
  [0.175, U(4)],                        // KF3b (before the portal)
  [0.183, U(5)],                        // KF3c (in the portal)
  [0.198, U(6)],                        // KF3d (the look sweeps west)
  [0.218, U(7)], [0.385, U(8)],         // KF4 → KF4h (the rooftop's long, slow dolly)
  [0.393, U(9)], [0.401, U(10)],        // out through the portal
  [0.41, U(11)], [0.415, U(12)], [0.42, U(13)], // along the corridor, through the cabin's door
]
export const RAIL_FROM = 0.42
export const PENT_FROM = 0.78

type Stop = '01' | '02' | '03'
/** The ride: (t, the cabin's floor level, what the camera looks at). 'out': the city, through the front glass. */
const RIDE: readonly (readonly [number, number, Stop | 'out' | 'door'])[] = [
  [RAIL_FROM, KF.X5.pos[1] - EYE.y, 'out'],
  [0.465, FLOOR_Y['01'], '01'], [0.545, FLOOR_Y['01'], '01'],
  [0.575, FLOOR_Y['02'], '02'], [0.65, FLOOR_Y['02'], '02'],
  [0.68, FLOOR_Y['03'], '03'], [0.755, FLOOR_Y['03'], '03'],
  [PENT_FROM, KF.P0.pos[1] - EYE.y, 'door'],
]

// Penthouse: time → parameter of its own curve (P0 … KF5), then the slow dolly toward the MD.
const PENT = ['P0', 'P0b', 'P0c', 'P1', 'P2', 'P3', 'KF5a', 'KF5'] as const
const PU = (i: number) => i / (PENT.length - 1)
const PENT_MAP: readonly (readonly [number, number])[] = [
  [PENT_FROM, PU(0)], [0.788, PU(1)], [0.798, PU(2)], [0.808, PU(3)], [0.82, PU(4)], [0.83, PU(5)], [0.84, PU(6)], [1.0, PU(7)],
]

const v = (a: V3) => new THREE.Vector3(a[0], a[1], a[2])
const curveOf = (names: readonly (keyof typeof KF)[]) => ({
  pos: new THREE.CatmullRomCurve3(names.map((n) => v(KF[n].pos)), false, 'centripetal', 0.5),
  target: new THREE.CatmullRomCurve3(names.map((n) => v(KF[n].target)), false, 'centripetal', 0.5),
})
const APPROACH_CURVE = curveOf(APPROACH)
const PENT_CURVE = curveOf(PENT)

const fovIn = (L: Record<Lens, number>, lens: Lens) => focalToFov(L[lens])

function piecewise(t: number, table: readonly (readonly [number, number])[]): number {
  if (t <= table[0]![0]) return table[0]![1]
  for (let i = 1; i < table.length; i++) {
    const [t1, u1] = table[i]!
    const [t0, u0] = table[i - 1]!
    if (t <= t1) return u0 + (u1 - u0) * ((t - t0) / Math.max(t1 - t0, 1e-6))
  }
  return table[table.length - 1]![1]
}

const smooth = (x: number) => x * x * (3 - 2 * x)
// Scratch objects: sampleCamera runs every frame and allocates nothing (no garbage, no collector pauses mid-scroll).
const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _e = new THREE.Vector3()
const _dir = new THREE.Vector3()
const _q = new THREE.Quaternion()
const _id = new THREE.Quaternion()

/** dir ← slerp(a, b, k) for unit vectors. */
function slerpDir(a: THREE.Vector3, b: THREE.Vector3, k: number, out: THREE.Vector3) {
  _q.setFromUnitVectors(a, b)
  return out.copy(a).applyQuaternion(_id.identity().slerp(_q, k))
}

/** leash: how far (m) the damped camera may trail this sample: CAM_LEASH in the open, 10 cm through the cabin's
 *  1 m door (a trailing camera would cut the corner through the panel beside it). */
export type CameraSample = { pos: THREE.Vector3; target: THREE.Vector3; fov: number; onRail: boolean; cabinY: number; leash: number }
const DOOR_LEASH = 0.1
const _door = new THREE.Vector3()
/** The leash shrinks with the distance to the cabin's door (parked at the top or at the penthouse): 2 m in the
 *  open, 10 cm on the threshold, continuously (a leash that switched would make the camera jump). */
function doorLeash(p: THREE.Vector3, cabinY: number) {
  _door.set((CABIN_DOOR.x0 + CABIN_DOOR.x1) / 2, cabinY + 1.2, CABIN_DOOR.z)
  return Math.min(CAM_LEASH, DOOR_LEASH + 0.45 * p.distanceTo(_door))
}

/** Where the cabin waits before the descent and after the last climb: level with the camera there, so it
 *  never jumps when the rail takes over or hands back. */
const CABIN_TOP = KF.X5.pos[1] - EYE.y
const CABIN_PENT = KF.P0.pos[1] - EYE.y
/** The look out of the cabin between floors: the city to the south-west, a little down. And the door. */
const OUT_DIR = new THREE.Vector3(-0.38, -0.13, 1).normalize()
const DOOR_DIR = new THREE.Vector3(-0.02, -0.01, -1).normalize()

/**
 * Samples the camera. `crash` (0–1) is towerState.crash (a 0.35 s tween in time, not scroll).
 */
export function sampleCamera(t: number, crash: number, aspect: number, out: CameraSample): CameraSample {
  const L = LENSES[aspect < 0.65 ? 'phone' : aspect < 1.5 ? 'narrow' : 'wide']
  if (t < RAIL_FROM) {
    const u = piecewise(t, CURVE_MAP)
    APPROACH_CURVE.pos.getPoint(u, out.pos)
    APPROACH_CURVE.target.getPoint(u, out.target)
    let fov: number
    if (u <= U(1)) fov = THREE.MathUtils.lerp(fovIn(L, 'kf1'), fovIn(L, 'kf1b'), u / U(1))
    else if (u <= U(2)) fov = THREE.MathUtils.lerp(fovIn(L, 'kf1b'), fovIn(L, 'crash'), crash) // the one crash zoom
    else if (u <= U(3)) fov = fovIn(L, 'crash')
    else if (u <= U(7)) fov = THREE.MathUtils.lerp(fovIn(L, 'crash'), fovIn(L, 'kf4'), (u - U(3)) / (U(7) - U(3)))
    else if (u <= U(8)) fov = fovIn(L, 'kf4')
    else fov = THREE.MathUtils.lerp(fovIn(L, 'kf4'), fovIn(L, 'cabin'), smooth((u - U(8)) / (U(13) - U(8))))
    out.fov = fov
    out.onRail = false
    out.cabinY = CABIN_TOP
    out.leash = doorLeash(out.pos, CABIN_TOP)
    return out
  }
  if (t >= PENT_FROM) {
    const u = piecewise(t, PENT_MAP)
    PENT_CURVE.pos.getPoint(u, out.pos)
    PENT_CURVE.target.getPoint(u, out.target)
    out.fov = THREE.MathUtils.lerp(fovIn(L, 'cabin'), fovIn(L, 'kf5'), smooth(Math.min(1, u / PU(4))))
    out.onRail = false
    out.cabinY = CABIN_PENT
    out.leash = doorLeash(out.pos, CABIN_PENT)
    return out
  }
  let i = 1
  while (i < RIDE.length - 1 && t > RIDE[i]![0]) i++
  const [t0, y0, a] = RIDE[i - 1]!
  const [t1, y1, b] = RIDE[i]!
  const k = THREE.MathUtils.clamp((t - t0) / Math.max(t1 - t0, 1e-6), 0, 1)
  // the cabin accelerates and brakes (smoothstep); the camera is its passenger
  const cabinY = y0 + (y1 - y0) * smooth(k)
  out.pos.set(EYE.x, cabinY + EYE.y, EYE.z)
  // the look: out at the city while the cabin moves, turning to the floor's Vale as it brakes (the last 40 %),
  // and back out as it leaves (the first 40 %); on a hold, a slow pan across the floor (the image never stops)
  const look = (what: Stop | 'out' | 'door', dst: THREE.Vector3, pan: number) => {
    if (what === 'out') return dst.copy(OUT_DIR)
    if (what === 'door') return dst.copy(DOOR_DIR)
    valeChest(what, _e)
    _e.x += 0.35 - pan * 0.7
    return dst.subVectors(_e, out.pos).normalize()
  }
  const hold = a === b
  look(a, _a, hold ? k : 1)
  look(b, _b, hold ? k : 0)
  const w = hold ? k : b === 'out' ? smooth(THREE.MathUtils.clamp(k / 0.4, 0, 1)) : a === 'out' ? smooth(THREE.MathUtils.clamp((k - 0.6) / 0.4, 0, 1)) : k
  let dir: THREE.Vector3
  if (hold) dir = _dir.copy(_b)
  else if (a !== 'out' && b !== 'out') {
    // floor to floor: out at the city in the middle of the run, then in to the next floor
    dir = k < 0.5 ? slerpDir(_a, OUT_DIR, smooth(Math.min(1, k / 0.4)), _dir) : slerpDir(OUT_DIR, _b, smooth(Math.max(0, (k - 0.6) / 0.4)), _dir)
  } else dir = slerpDir(_a, _b, w, _dir)
  out.target.copy(out.pos).addScaledVector(dir, 30)
  // the lens follows the look: wide on the city (the cabin's frame in shot), longer on a Vale
  const onFloor = 1 - Math.abs(dir.dot(OUT_DIR)) ** 4
  out.fov = THREE.MathUtils.lerp(fovIn(L, 'cabin'), fovIn(L, 'floor'), THREE.MathUtils.clamp(onFloor * 1.2, 0, 1) * (a === 'door' || b === 'door' ? 0 : 1))
  out.onRail = true
  out.cabinY = cabinY
  out.leash = CAM_LEASH // only y moves: the cabin rides with the camera
  return out
}

/** Pointer parallax amplitude at a given camera → target distance (m of lateral travel, capped near walls). */
export function parallaxReach(dist: number) {
  return Math.min(dist * 0.03, 1.6)
}

/** Shoulder micro-instability (0.1–0.3°), on the rooftop only; 0 under reduced motion. Written into `out`. */
export function rooftopShake(t: number, time: number, reduced: boolean, out: { pitch: number; yaw: number }) {
  out.pitch = 0
  out.yaw = 0
  if (reduced || t < 0.21 || t > 0.385) return out
  const amp = THREE.MathUtils.degToRad(0.1 + 0.2 * (0.5 + 0.5 * Math.sin(time * 0.37)))
  out.pitch = amp * Math.sin(time * 1.3) * Math.sin(time * 0.71)
  out.yaw = amp * Math.sin(time * 0.9 + 1.7) * Math.cos(time * 0.53)
  return out
}


const _lag = new THREE.Vector3()
/** cam ← damp(cam, goal) at CAM_DAMP, held within `leash` metres of goal (towerFeel.ts). Allocates nothing. */
export function followCamera(cam: THREE.Vector3, goal: THREE.Vector3, dt: number, leash = CAM_LEASH) {
  cam.x = damp(cam.x, goal.x, CAM_DAMP, dt)
  cam.y = damp(cam.y, goal.y, CAM_DAMP, dt)
  cam.z = damp(cam.z, goal.z, CAM_DAMP, dt)
  const lag = _lag.subVectors(cam, goal)
  const d = lag.length()
  if (d > leash) cam.copy(goal).addScaledVector(lag, leash / d)
  return cam
}
