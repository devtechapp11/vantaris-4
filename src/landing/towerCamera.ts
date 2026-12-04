import * as THREE from 'three'

/**
 * Caméra de la landing « Vantaris Tower ». Unité : 1 = 1 mètre.
 * Actes 1–3 : CatmullRomCurve3 KF1 → KF1b → KF2 → KF3 → KF3b → KF4 (getPoint, paramétrage uniforme par segment).
 * KF3b fait passer la caméra au-dessus du garde-corps, par le portail sud de la couronne : sans lui, la courbe
 * traverserait la façade à y ≈ 566, sous la terrasse (mesuré).
 * Actes 4–7 : rail vertical verrouillé latéralement (x = −2, z = 46) jusqu'à KF5.
 * Pas de lissage ici : le scrub de ScrollTrigger lisse déjà `t`. Seul ajout : micro-instabilité sur le rooftop.
 * Trois jeux de focales selon l'aspect de l'écran (wide ≥ 1,5 ; narrow 0,65–1,5 : tablette, 4:3 ; phone < 0,65) et un KF4
 * reculé sur écran étroit : mesuré, sinon les Vale extérieurs et la cabine sortent du cadre.
 */
export const focalToFov = (mm: number) => THREE.MathUtils.radToDeg(2 * Math.atan(12 / mm))

type V3 = readonly [number, number, number]
type Pose = { pos: V3; target: V3 }

export const KF = {
  KF1: { pos: [0, 180, 1600], target: [0, 300, 0] },        // Acte 1a — hook sunset, 35 mm
  KF1b: { pos: [25, 290, 1100], target: [0, 360, 0] },      // Acte 1b — révélation, 50 mm
  KF2: { pos: [60, 420, 650], target: [0, 450, 0] },        // Acte 2 — tour verrouillée après le crash zoom, 85 mm
  KF3: { pos: [40, 520, 260], target: [0, 540, 25] },       // transition couronne, 85 mm
  KF3b: { pos: [6, 579, 34], target: [0, 572, 0] },         // passage par le portail sud de la couronne
  KF4: { pos: [0, 571.7, -16], target: [0, 571.2, 400] },   // Acte 3 — rooftop, 3 Vale de dos, 100 mm (z −16 : à −8 les Vale extérieurs sortaient du cadre)
  KF4_NARROW: { pos: [0, 572.2, -20], target: [0, 571.4, 400] },
  KF4_PHONE: { pos: [0, 572.4, -22], target: [0, 571.4, 400] },
  KF5: { pos: [6.3, 571.5, 24.5], target: [6, 571.3, 19] }, // Acte 7 — Vale MD de face, 85 mm
} as const satisfies Record<string, Pose>

/** Focales (mm, équivalent plein format) par format d'écran. */
export const LENSES = {
  // kf5 opened from 85 / 50 / 40 mm: Vale is a chrome pebble about 1.7 m wide (not a 0.7 m-shouldered figure),
  // so the measured 85 mm framed only his visor; at 50 / 35 / 28 mm the MD stands whole, clear of the plans.
  wide: { kf1: 35, kf1b: 50, crash: 85, kf4: 100, floor: 50, kf5: 50 },
  narrow: { kf1: 21, kf1b: 30, crash: 51, kf4: 35, floor: 24, kf5: 35 },
  phone: { kf1: 18, kf1b: 24, crash: 40, kf4: 24, floor: 18, kf5: 28 },
} as const
type Lens = keyof (typeof LENSES)['wide']

/** Plateaux des étages (y du sol). */
export const FLOOR_Y = { '01': 150, '02': 300, '03': 450, PH: 570 } as const
const railPose = (floorY: number): Pose => ({ pos: [-2, floorY + 1.7, 46], target: [8, floorY + 1.4, 22] })

// Temps (0–1) → paramètre u de la courbe des actes 1–3, avec des paliers aux labels.
const CURVE_MAP: readonly (readonly [number, number])[] = [
  [0.0, 0.0], [0.03, 0.0],  // KF1 tenu (hook)
  [0.06, 0.2], [0.08, 0.2], // KF1b tenu (révélation)
  [0.12, 0.4], [0.18, 0.4], // KF2 tenu (plongée)
  [0.21, 0.6],              // KF3 (passage)
  [0.225, 0.8],             // KF3b (portail de la couronne)
  [0.24, 1.0], [0.3, 1.0],  // KF4 tenu (rooftop)
]
export const ROOF_CUT_AT = 0.33 // coupe franche (fondu 150 ms vers --void) : on sort de la couronne vers le rail

// Rail : (t, pose, focale). Entre deux entrées, interpolation smoothstep.
const RAIL: readonly (readonly [number, Pose, Lens])[] = [
  [ROOF_CUT_AT, railPose(FLOOR_Y.PH), 'floor'],
  [0.36, railPose(FLOOR_Y['01']), 'floor'], [0.46, railPose(FLOOR_Y['01']), 'floor'],
  [0.52, railPose(FLOOR_Y['02']), 'floor'], [0.62, railPose(FLOOR_Y['02']), 'floor'],
  [0.68, railPose(FLOOR_Y['03']), 'floor'], [0.78, railPose(FLOOR_Y['03']), 'floor'],
  [0.81, railPose(FLOOR_Y.PH), 'crash'],
  [0.84, KF.KF5, 'kf5'], [1.0, KF.KF5, 'kf5'],
]

const v = (a: V3) => new THREE.Vector3(a[0], a[1], a[2])
const curves = (last: Pose) => {
  const kfs = [KF.KF1, KF.KF1b, KF.KF2, KF.KF3, KF.KF3b, last]
  return {
    pos: new THREE.CatmullRomCurve3(kfs.map((k) => v(k.pos)), false, 'centripetal'),
    target: new THREE.CatmullRomCurve3(kfs.map((k) => v(k.target)), false, 'centripetal'),
  }
}
const CURVES = { wide: curves(KF.KF4), narrow: curves(KF.KF4_NARROW), phone: curves(KF.KF4_PHONE) }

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
    CURVES[o].pos.getPoint(u, out.pos)
    CURVES[o].target.getPoint(u, out.target)
    let fov: number
    if (u <= 0.2) fov = THREE.MathUtils.lerp(fovOf('kf1'), fovOf('kf1b'), u / 0.2)
    else if (u <= 0.4) fov = THREE.MathUtils.lerp(fovOf('kf1b'), fovOf('crash'), crash) // le seul crash zoom
    else if (u <= 0.6) fov = fovOf('crash')
    else fov = THREE.MathUtils.lerp(fovOf('crash'), fovOf('kf4'), (u - 0.6) / 0.4)
    out.fov = fov
    out.onRail = false
    return out
  }
  let i = 1
  while (i < RAIL.length - 1 && t > RAIL[i]![0]) i++
  const [t0, a, la] = RAIL[i - 1]!
  const [t1, b, lb] = RAIL[i]!
  const k = smooth(THREE.MathUtils.clamp((t - t0) / Math.max(t1 - t0, 1e-6), 0, 1))
  out.pos.set(...a.pos).lerp(v(b.pos), k)
  out.target.set(...a.target).lerp(v(b.target), k)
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
