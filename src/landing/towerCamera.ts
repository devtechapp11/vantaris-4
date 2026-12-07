import * as THREE from 'three'
import { CAM_DAMP, CAM_LEASH, damp } from './towerFeel.ts'

/**
 * The landing camera. 1 unit = 1 metre. One continuous move from the first frame to the last: no hard cut, no
 * black frame, and (checked by scripts/check-camera.mjs) never inside a wall.
 *
 *  1. Approach (t 0 → 0.322): one centripetal CatmullRom through KF1 … KF4 (the rooftop), then out again
 *     through the crown's south portal (|x| < 8, under the penthouse slab, over the glass railing) to the glass
 *     cabin waiting at the top of its rail.
 *  2. Rail (0.322 → 0.805): the panoramic elevator. On each floor the camera stands outside the south facade
 *     (z ≈ 35) and looks into the trading floor; between floors it rides with the cabin, swinging out west to
 *     frame it: the lit cabin, the brushed-steel facade streaming past, the golden city beyond.
 *  3. Penthouse (0.805 → 1): up past the crown's band, in through the open glass door of the penthouse
 *     (x ≈ −3), around the MD to face him.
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
  // out through the portal, over the trio's heads and the railing, turning east to the waiting cabin
  X1: { pos: [-6.6, 574.6, 19.4], target: [4, 571.8, 52] },
  X2: { pos: [-3.6, 575.4, 28.5], target: [14, 572.5, 42] },
  X3: { pos: [-2, 574.8, 37], target: [CABIN_AT.x, 574.65, CABIN_AT.z] },
  // Penthouse (floor 580): in through the door, around the MD, who faces the camera from the south glass.
  P0: { pos: [-1.5, 582.3, 37], target: MD_CHEST },
  P1: { pos: [-3, 581.95, 28.5], target: MD_CHEST },
  P2: { pos: [-3, 581.8, 20.2], target: MD_CHEST },
  P3: { pos: [0.4, 581.7, 13.8], target: MD_CHEST },
  KF5a: { pos: [3.45, 581.6, 14.1], target: [3, 581.2, 20.6] },
  KF5: { pos: [3.35, 581.55, 15.3], target: [3, 581.2, 20.6] },
} as const satisfies Record<string, Pose>

/** Focal lengths (mm, full-frame equivalent) per screen shape. */
export const LENSES = {
  // kf4 / kf5 are wide because Vale is framed whole, at a few metres, with the city behind him.
  wide: { kf1: 35, kf1b: 50, crash: 85, kf4: 55, floor: 50, transit: 62, kf5: 35 },
  narrow: { kf1: 21, kf1b: 30, crash: 51, kf4: 34, floor: 24, transit: 36, kf5: 28 },
  phone: { kf1: 18, kf1b: 24, crash: 40, kf4: 24, floor: 18, transit: 26, kf5: 22 },
} as const
type Lens = keyof (typeof LENSES)['wide']

const railPose = (floorY: number): Pose => ({ pos: [-1, floorY + 1.7, 35], target: [5, floorY + 1.3, 22] })
/** The end of a floor's hold: 1.8 m closer, a touch to the right (the slow dolly). */
const railHold = (floorY: number): Pose => ({ pos: [-0.2, floorY + 1.66, 33.4], target: [5, floorY + 1.3, 22] })

// Approach: time (0–1) → curve parameter u. Every hold still moves (a tenth of the next segment).
const APPROACH = ['KF1', 'KF1b', 'KF2', 'KF3', 'KF3b', 'KF3c', 'KF3d', 'KF4', 'KF4h', 'X1', 'X2', 'X3'] as const
const N = APPROACH.length - 1
const U = (i: number) => i / N
const DRIFT = 0.1 / N
const CURVE_MAP: readonly (readonly [number, number])[] = [
  [0.0, U(0)], [0.03, U(0) + DRIFT],    // KF1, drifting (the hook)
  [0.06, U(1)], [0.08, U(1) + DRIFT],   // KF1b (the reveal)
  [0.12, U(2)], [0.18, U(2) + DRIFT * 0.5], // KF2 (the dive; the crash zoom happens on the way in)
  [0.196, U(3)],                        // KF3 (climb)
  [0.206, U(4)],                        // KF3b (before the portal)
  [0.214, U(5)],                        // KF3c (in the portal)
  [0.23, U(6)],                         // KF3d (the look sweeps west)
  [0.25, U(7)], [0.3, U(8)],            // KF4 → KF4h (the rooftop)
  [0.31, U(9)], [0.316, U(10)], [0.322, U(11)], // out through the portal to the cabin
]
export const RAIL_FROM = 0.322
export const PENT_FROM = 0.805

// Rail: (t, pose, lens). Between entries: smoothstep (the cabin accelerates and brakes); vertical runs swing
// out to frame the cabin (transit, below).
const RAIL: readonly (readonly [number, Pose, Lens])[] = [
  [RAIL_FROM, KF.X3, 'floor'],
  [0.36, railPose(FLOOR_Y['01']), 'floor'], [0.46, railHold(FLOOR_Y['01']), 'floor'],
  [0.52, railPose(FLOOR_Y['02']), 'floor'], [0.62, railHold(FLOOR_Y['02']), 'floor'],
  [0.68, railPose(FLOOR_Y['03']), 'floor'], [0.78, railHold(FLOOR_Y['03']), 'floor'],
  [PENT_FROM, KF.P0, 'floor'],
]

// Penthouse: time → parameter of its own curve (P0 … KF5), then the slow dolly toward the MD.
const PENT = ['P0', 'P1', 'P2', 'P3', 'KF5a', 'KF5'] as const
const PU = (i: number) => i / (PENT.length - 1)
const PENT_MAP: readonly (readonly [number, number])[] = [
  [PENT_FROM, PU(0)], [0.815, PU(1)], [0.826, PU(2)], [0.836, PU(3)], [0.845, PU(4)], [1.0, PU(5)],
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
const _c = new THREE.Vector3()
const _e = new THREE.Vector3()
const _dir = new THREE.Vector3()
const _q = new THREE.Quaternion()
const _id = new THREE.Quaternion()
const setV = (out: THREE.Vector3, p: V3) => out.set(p[0], p[1], p[2])

/** dir ← slerp(a, b, k) for unit vectors. */
function slerpDir(a: THREE.Vector3, b: THREE.Vector3, k: number, out: THREE.Vector3) {
  _q.setFromUnitVectors(a, b)
  return out.copy(a).applyQuaternion(_id.identity().slerp(_q, k))
}

export type CameraSample = { pos: THREE.Vector3; target: THREE.Vector3; fov: number; onRail: boolean; cabinY: number }

/** Where the cabin waits before the descent and after the last climb: level with the camera there, so it
 *  never jumps when the rail takes over or hands back. */
const CABIN_TOP = KF.X3.pos[1] - 1.7
const CABIN_PENT = KF.P0.pos[1] - 1.7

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
    else fov = THREE.MathUtils.lerp(fovIn(L, 'kf4'), fovIn(L, 'floor'), smooth((u - U(8)) / (U(11) - U(8))))
    out.fov = fov
    out.onRail = false
    out.cabinY = CABIN_TOP
    return out
  }
  if (t >= PENT_FROM) {
    const u = piecewise(t, PENT_MAP)
    PENT_CURVE.pos.getPoint(u, out.pos)
    PENT_CURVE.target.getPoint(u, out.target)
    out.fov = THREE.MathUtils.lerp(fovIn(L, 'floor'), fovIn(L, 'kf5'), smooth(Math.min(1, u / PU(3))))
    out.onRail = false
    out.cabinY = CABIN_PENT
    return out
  }
  let i = 1
  while (i < RAIL.length - 1 && t > RAIL[i]![0]) i++
  const [t0, a, la] = RAIL[i - 1]!
  const [t1, b, lb] = RAIL[i]!
  const k = smooth(THREE.MathUtils.clamp((t - t0) / Math.max(t1 - t0, 1e-6), 0, 1))
  setV(out.pos, a.pos).lerp(setV(_e, b.pos), k)
  // look directions slerp (targets lerped across a big turn would pass close to the camera)
  const dirA = setV(_a, a.target).sub(setV(_c, a.pos)).normalize()
  const dirB = setV(_b, b.target).sub(setV(_c, b.pos)).normalize()
  const dir = slerpDir(dirA, dirB, k, _dir)
  const cabinEye = out.pos.y - 1.7
  // vertical run: swing out west of the cabin and frame it (the cabin rides level with the camera)
  const run = Math.abs(a.pos[1] - b.pos[1]) > 20
  const w = run ? Math.pow(Math.sin(Math.PI * k), 0.55) : 0
  let fov = THREE.MathUtils.lerp(fovIn(L, la), fovIn(L, lb), k)
  if (w > 0) {
    _c.set(-7.5, out.pos.y + 0.9, 41.5)
    out.pos.lerp(_c, w)
    const toCabin = _a.set(CABIN_AT.x, cabinEye + 1.55, CABIN_AT.z).sub(out.pos).normalize()
    slerpDir(dir, toCabin, w, dir)
    fov = THREE.MathUtils.lerp(fov, fovIn(L, 'transit'), w)
  }
  out.target.copy(out.pos).addScaledVector(dir, 30)
  out.fov = fov
  out.onRail = true
  out.cabinY = cabinEye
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
  if (reduced || t < 0.24 || t > 0.3) return out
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
