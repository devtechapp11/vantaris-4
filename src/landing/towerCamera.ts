import * as THREE from 'three'

/**
 * Caméra de la landing « Vantaris Tower ». Unité : 1 = 1 mètre.
 * Actes 1–3 : CatmullRomCurve3 KF1 → KF1b → KF2 → KF3 → KF3b → KF3c → KF3d → KF4 (paramétrage uniforme par segment).
 * Règle (vérifiée par scripts/check-camera.mjs) : la caméra ne pénètre jamais l'enveloppe de la tour. Elle reste
 * hors de |x|, |z| < 30 sous la couronne, n'entre dans la couronne que par son portail sud (|x| < 8,
 * 571 < y < 592), et à l'intérieur ne descend jamais sous la terrasse ni ne touche le penthouse.
 * Actes 4–6 : rail vertical verrouillé latéralement (x = −1, z = 35), à ~13 m du Vale de chaque étage. Entre deux
 * étages, la cabine panoramique tourne le regard vers la ville (sinon : 13 m de verre sombre plein cadre, écran noir).
 * Pas de lissage ici : le scrub de ScrollTrigger lisse déjà `t`. Seul ajout : micro-instabilité sur le rooftop.
 * Trois jeux de focales selon l'aspect de l'écran (wide ≥ 1,5 ; narrow 0,65–1,5 : tablette, 4:3 ; phone < 0,65).
 * Actes 6 → 7 : coupe franche du rail extérieur vers l'intérieur du penthouse (PENT_CUT_AT).
 */
export const focalToFov = (mm: number) => THREE.MathUtils.radToDeg(2 * Math.atan(12 / mm))

type V3 = readonly [number, number, number]
type Pose = { pos: V3; target: V3 }

export const KF = {
  KF1: { pos: [0, 180, 1600], target: [0, 300, 0] },        // Acte 1a — hook sunset, 35 mm
  KF1b: { pos: [25, 290, 1100], target: [0, 360, 0] },      // Acte 1b — révélation, 50 mm
  KF2: { pos: [60, 420, 650], target: [0, 450, 0] },        // Acte 2 — tour verrouillée après le crash zoom, 85 mm
  KF3: { pos: [40, 556, 210], target: [0, 578, 20] },       // montée vers la couronne, toujours dehors, 85 mm
  KF3b: { pos: [-2, 579, 42], target: [-4, 576, 10] },      // face au portail sud, 12 m devant
  KF3c: { pos: [-4, 577, 24], target: [-14, 571, -20] },    // dans le portail (|x| < 8), au-dessus du garde-corps
  // the 180° turn toward the river sweeps west, across the city through the crown's side blades, never at the
  // dark core: the targets stay far (≥ 40 m) so the look direction turns steadily
  KF3d: { pos: [-10, 574.5, 15], target: [-60, 569, 26] },
  // Rooftop: 3/4 behind, on the open terrace under the penthouse slab (deck 570, slab 580), the three Vales
  // together at the railing, facing the river and the far bank (z 1.8–3.3 km).
  KF4: { pos: [-13, 572.3, 9], target: [6, 571.4, 48] },
  // Penthouse (y 580): the MD at the south glass, facing the camera; the skyline behind him, through the glass.
  KF5: { pos: [3.4, 581.55, 15.2], target: [3, 581.2, 20.6] },
  KF5_IN: { pos: [3.6, 581.7, 11.5], target: [3, 581.2, 20.6] },
  PH_OUT: { pos: [-2, 583.4, 46], target: [3, 582, 22] },
} as const satisfies Record<string, Pose>

/** The rooftop trio at the railing, on the camera's line of sight (x from the MD to the Analyst), and the MD's
 *  penthouse mark. */
export const ROOF_VALES = { xs: [-9.2, -7.2, -5.2] as const, z: 20.8 } as const
export const PENTHOUSE = { y: 580, height: 6, glassZ: 22.6, md: [3, 580, 20.6] as const }

/** Focales (mm, équivalent plein format) par format d'écran. */
export const LENSES = {
  // kf4 / kf5 are wide because Vale is framed whole, at a few metres, with the city behind him.
  wide: { kf1: 35, kf1b: 50, crash: 85, kf4: 55, floor: 50, kf5: 35 },
  narrow: { kf1: 21, kf1b: 30, crash: 51, kf4: 34, floor: 24, kf5: 28 },
  phone: { kf1: 18, kf1b: 24, crash: 40, kf4: 24, floor: 18, kf5: 22 },
} as const
type Lens = keyof (typeof LENSES)['wide']

/** Plateaux des étages (y du sol). */
export const FLOOR_Y = { '01': 150, '02': 300, '03': 450, PH: 570 } as const
const railPose = (floorY: number): Pose => ({ pos: [-1, floorY + 1.7, 35], target: [5, floorY + 1.3, 22] })

// Temps (0–1) → paramètre u de la courbe des actes 1–3, avec des paliers aux labels.
// u of keyframe i = i / 7 (KF1, KF1b, KF2, KF3, KF3b, KF3c, KF3d, KF4)
const U = (i: number) => i / 7
const CURVE_MAP: readonly (readonly [number, number])[] = [
  [0.0, U(0)], [0.03, U(0)],  // KF1 tenu (hook)
  [0.06, U(1)], [0.08, U(1)], // KF1b tenu (révélation)
  [0.12, U(2)], [0.18, U(2)], // KF2 tenu (plongée)
  [0.196, U(3)],              // KF3 (montée)
  [0.206, U(4)],              // KF3b (devant le portail)
  [0.214, U(5)],              // KF3c (dans le portail)
  [0.23, U(6)],               // KF3d (le regard balaie l'ouest)
  [0.25, U(7)], [0.3, U(7)],  // KF4 tenu (rooftop)
]
export const ROOF_CUT_AT = 0.33 // coupe franche (fondu 150 ms vers --void) : on sort de la couronne vers le rail
/** Second hard cut: from the rail outside, into the penthouse (the camera never crosses the glass on screen). */
export const PENT_CUT_AT = 0.811

// Rail : (t, pose, focale, regard dehors 0–1). Entre deux entrées, interpolation smoothstep. The cut from the
// rooftop lands already looking out (1); every vertical run turns out and back on its own (transit below).
const RAIL: readonly (readonly [number, Pose, Lens, number?])[] = [
  [ROOF_CUT_AT, railPose(FLOOR_Y.PH), 'floor', 1],
  [0.36, railPose(FLOOR_Y['01']), 'floor'], [0.46, railPose(FLOOR_Y['01']), 'floor'],
  [0.52, railPose(FLOOR_Y['02']), 'floor'], [0.62, railPose(FLOOR_Y['02']), 'floor'],
  [0.68, railPose(FLOOR_Y['03']), 'floor'], [0.78, railPose(FLOOR_Y['03']), 'floor'],
  [PENT_CUT_AT - 0.001, KF.PH_OUT, 'crash'],
  [PENT_CUT_AT + 0.001, KF.KF5_IN, 'kf5'],
  [0.84, KF.KF5, 'kf5'], [1.0, KF.KF5, 'kf5'],
]

const v = (a: V3) => new THREE.Vector3(a[0], a[1], a[2])
/** Out of the panoramic cabin: south, over the river to the far bank's dense centre (the turn from the floor
 *  sweeps east, across the neighbouring towers), a touch down. */
const OUT_DIR = new THREE.Vector3(0.35, -0.09, 1).normalize()
const _dir = new THREE.Vector3()
const _q = new THREE.Quaternion()
const _id = new THREE.Quaternion()
const curves = (last: Pose) => {
  const kfs: Pose[] = [KF.KF1, KF.KF1b, KF.KF2, KF.KF3, KF.KF3b, KF.KF3c, KF.KF3d, last]
  return {
    pos: new THREE.CatmullRomCurve3(kfs.map((k) => v(k.pos)), false, 'centripetal'),
    target: new THREE.CatmullRomCurve3(kfs.map((k) => v(k.target)), false, 'centripetal'),
  }
}
const CURVE = curves(KF.KF4)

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

export type CameraSample = { pos: THREE.Vector3; target: THREE.Vector3; fov: number; onRail: boolean }

/** Échantillonne la caméra. `crash` (0–1) vient de towerState.crash (tween temporel de 0,35 s). */
export function sampleCamera(t: number, crash: number, aspect: number, out: CameraSample): CameraSample {
  const o = aspect < 0.65 ? 'phone' : aspect < 1.5 ? 'narrow' : 'wide'
  const L = LENSES[o]
  const fovOf = (lens: Lens) => focalToFov(L[lens])
  if (t < ROOF_CUT_AT) {
    const u = piecewise(t, CURVE_MAP)
    CURVE.pos.getPoint(u, out.pos)
    CURVE.target.getPoint(u, out.target)
    let fov: number
    if (u <= U(1)) fov = THREE.MathUtils.lerp(fovOf('kf1'), fovOf('kf1b'), u / U(1))
    else if (u <= U(2)) fov = THREE.MathUtils.lerp(fovOf('kf1b'), fovOf('crash'), crash) // le seul crash zoom
    else if (u <= U(3)) fov = fovOf('crash')
    else fov = THREE.MathUtils.lerp(fovOf('crash'), fovOf('kf4'), (u - U(3)) / (1 - U(3)))
    out.fov = fov
    out.onRail = false
    return out
  }
  let i = 1
  while (i < RAIL.length - 1 && t > RAIL[i]![0]) i++
  const [t0, a, la, oa = 0] = RAIL[i - 1]!
  const [t1, b, lb, ob = 0] = RAIL[i]!
  const k = smooth(THREE.MathUtils.clamp((t - t0) / Math.max(t1 - t0, 1e-6), 0, 1))
  out.pos.set(...a.pos).lerp(v(b.pos), k)
  out.target.set(...a.target).lerp(v(b.target), k)
  // vertical run: look out at the city on the way, back at the floor (or the penthouse glass) on arrival
  const transit = Math.abs(a.pos[1] - b.pos[1]) > 20 ? Math.pow(Math.sin(Math.PI * k), 0.6) : 0
  const w = Math.max(THREE.MathUtils.lerp(oa, ob, k), transit)
  if (w > 0) {
    _dir.subVectors(out.target, out.pos).normalize()
    _q.setFromUnitVectors(_dir, OUT_DIR)
    _dir.applyQuaternion(_id.identity().slerp(_q, w))
    out.target.copy(out.pos).addScaledVector(_dir, 50)
  }
  out.fov = THREE.MathUtils.lerp(fovOf(la), fovOf(lb), k)
  out.onRail = true
  return out
}

/** Hauteur de la cabine d'ascenseur : elle suit la caméra sur le rail, sinon elle attend à l'étage 01. */
export function cabinY(sample: CameraSample): number {
  return sample.onRail ? sample.pos.y - 1.7 : FLOOR_Y['01']
}

/** Micro-instabilité « épaule » (0,1–0,3°) uniquement pendant le rooftop ; 0 en reduced-motion. */
export function rooftopShake(t: number, time: number, reduced: boolean): { pitch: number; yaw: number } {
  if (reduced || t < 0.24 || t > 0.3) return { pitch: 0, yaw: 0 }
  const deg = THREE.MathUtils.degToRad
  const amp = 0.1 + 0.2 * (0.5 + 0.5 * Math.sin(time * 0.37))
  return {
    pitch: deg(amp) * Math.sin(time * 1.3) * Math.sin(time * 0.71),
    yaw: deg(amp) * Math.sin(time * 0.9 + 1.7) * Math.cos(time * 0.53),
  }
}
