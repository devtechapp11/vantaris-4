import { useEffect, useMemo, useRef } from 'react'
import { useFrame, type ThreeElements } from '@react-three/fiber'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { readTokenColor } from './cityMaterials'

/**
 * Vale for the landing, as a whole figure (1 unit = 1 m, feet at y = 0, facing +z): the chrome head with its
 * matte visor and two lit eyes, a V torso, posed chrome arms and hands, and each desk's clothes cut to the body.
 * Separate from the app's pebble Vale (src/vale): only the landing changes.
 *
 * Arms are posed by points (shoulder → elbow → wrist), not by angles: each segment is a capsule laid between two
 * points, so a pose reads directly and nothing crosses the torso. Every part is merged by material, once per
 * desk and pose: a figure is ~8 draw calls whatever its detail.
 */
export type Desk = 'analyst' | 'associate' | 'vp' | 'md'
export type Pose = 'stand' | 'behind' // behind: hands joined behind the back (the MD on the rooftop)

type V3 = [number, number, number]
type Arm = { elbow: V3; wrist: V3 }
type Spec = {
  width: number // torso x scale (the build)
  stance: number // half distance between the feet
  trousers: string
  shirtSleeve: 'rolled' | 'full' | 'none' // what the arm shows between shoulder and wrist
  jacket: string | null // a jacket or vest shell over the shirt
  sleeves: boolean // the jacket has sleeves
  lapels: boolean
  tie: boolean
  vest: boolean // MD: the third piece, seen in the jacket's opening
}

const SPECS: Record<Desk, Spec> = {
  analyst: { width: 0.95, stance: 0.1, trousers: '--steel-800', shirtSleeve: 'rolled', jacket: '--fabric-analyst', sleeves: false, lapels: false, tie: false, vest: false },
  associate: { width: 1.03, stance: 0.11, trousers: '--fabric-vp', shirtSleeve: 'rolled', jacket: null, sleeves: false, lapels: false, tie: false, vest: false },
  vp: { width: 1.12, stance: 0.14, trousers: '--steel-800', shirtSleeve: 'full', jacket: '--fabric-vp', sleeves: true, lapels: true, tie: false, vest: false },
  md: { width: 1.16, stance: 0.12, trousers: '--fabric-md', shirtSleeve: 'full', jacket: '--fabric-md', sleeves: true, lapels: true, tie: true, vest: true },
}

const HEAD_Y = 1.705
const HEAD_R = 0.165
const SHOULDER_Y = 1.42

/** Torso profile (radius, y) turned around y, then flattened front to back: the shirt, and the base of every garment. */
const TORSO: [number, number][] = [
  [0.0, 0.93], [0.15, 0.94], [0.158, 1.02], [0.163, 1.12], [0.178, 1.24], [0.196, 1.33],
  [0.204, 1.39], [0.19, 1.445], [0.13, 1.49], [0.062, 1.515], [0.0, 1.52],
]
const DEPTH = 0.62

const shoulderX = (s: Spec) => 0.2 * s.width + 0.035

function arms(desk: Desk, pose: Pose, s: Spec): { left: Arm; right: Arm; cup: boolean; watch: boolean } {
  const x = shoulderX(s)
  const relaxed = (spread: number, fwd: number): Arm => ({ elbow: [x + spread, 1.14, 0.0 + fwd * 0.3], wrist: [x + spread + 0.005, 0.885, 0.06 + fwd] })
  if (pose === 'behind') {
    // the hands meet at the small of the back; the elbows stay out, clear of the torso
    const arm: Arm = { elbow: [x + 0.035, 1.16, -0.13], wrist: [0.06, 1.0, -0.2] }
    return { left: arm, right: arm, cup: false, watch: false }
  }
  if (desk === 'analyst') {
    return {
      left: relaxed(0.04, 0.02),
      right: { elbow: [x + 0.03, 1.16, 0.04], wrist: [x - 0.06, 1.2, 0.3] }, // the coffee, held at the chest
      cup: true,
      watch: false,
    }
  }
  if (desk === 'associate') return { left: relaxed(0.05, 0.04), right: relaxed(0.05, 0.03), cup: false, watch: true }
  if (desk === 'vp') return { left: relaxed(0.085, 0.03), right: relaxed(0.085, 0.03), cup: false, watch: false }
  return { left: relaxed(0.055, 0.05), right: relaxed(0.05, 0.03), cup: false, watch: false }
}

const UP = new THREE.Vector3(0, 1, 0)

/** A capsule (or open cylinder) laid from a to b. */
function segment(a: THREE.Vector3, b: THREE.Vector3, r: number, cap = true, r2 = r) {
  const d = new THREE.Vector3().subVectors(b, a)
  const len = d.length()
  const g = cap
    ? new THREE.CapsuleGeometry(r, Math.max(0.001, len), 6, 14)
    : new THREE.CylinderGeometry(r2, r, len, 14, 1, true)
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()))
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2)
  return g
}

function at(g: THREE.BufferGeometry, p: V3 | THREE.Vector3, rot?: THREE.Euler, scale?: V3) {
  const m = new THREE.Matrix4().compose(
    p instanceof THREE.Vector3 ? p : new THREE.Vector3(...p),
    new THREE.Quaternion().setFromEuler(rot ?? new THREE.Euler()),
    new THREE.Vector3(...(scale ?? [1, 1, 1])),
  )
  return g.applyMatrix4(m)
}

function torso(s: Spec, grow: number, y0 = 0.93, y1 = 1.52) {
  const pts = TORSO.filter(([, y]) => y >= y0 - 1e-6 && y <= y1 + 1e-6).map(([r, y]) => new THREE.Vector2(r * grow, y))
  const g = new THREE.LatheGeometry(pts, 40)
  g.scale(s.width, 1, DEPTH)
  return g
}

/** z of the torso's front surface at height y (for things worn on the chest). */
function frontZ(y: number, grow = 1) {
  for (let i = 1; i < TORSO.length; i++) {
    const [r1, y1] = TORSO[i]!
    const [r0, y0] = TORSO[i - 1]!
    if (y <= y1) return (r0 + ((r1 - r0) * (y - y0)) / (y1 - y0)) * grow * DEPTH
  }
  return 0
}

type Parts = Record<'chrome' | 'visor' | 'eyes' | 'shirt' | 'jacket' | 'trousers' | 'light' | 'dark', THREE.BufferGeometry[]>

function build(desk: Desk, pose: Pose): Partial<Record<keyof Parts, THREE.BufferGeometry>> {
  const s = SPECS[desk]
  const p: Parts = { chrome: [], visor: [], eyes: [], shirt: [], jacket: [], trousers: [], light: [], dark: [] }

  // head: chrome shell, the visor band across the front, two eyes on the visor
  p.chrome.push(at(new THREE.SphereGeometry(HEAD_R, 40, 28), [0, HEAD_Y, 0], undefined, [1, 1.03, 0.97]))
  p.visor.push(at(new THREE.SphereGeometry(HEAD_R * 1.03, 40, 16, Math.PI / 2 - 1.05, 2.1, 1.12, 0.86), [0, HEAD_Y, 0], undefined, [1, 1.03, 0.97]))
  for (const sx of [-1, 1]) {
    const ex = sx * 0.058
    const ez = Math.sqrt((HEAD_R * 1.05) ** 2 - ex * ex) * 0.97
    p.eyes.push(at(new THREE.SphereGeometry(1, 16, 12), [ex, HEAD_Y + 0.004, ez], new THREE.Euler(0, sx * 0.36, 0), [0.024, 0.036, 0.008]))
  }
  p.chrome.push(segment(new THREE.Vector3(0, 1.49, 0), new THREE.Vector3(0, 1.6, 0), 0.048))

  // torso (the shirt), hips, legs, shoes
  p.shirt.push(torso(s, 1))
  p.trousers.push(at(new THREE.CylinderGeometry(0.155 * s.width, 0.16 * s.width, 0.14, 24), [0, 0.9, 0], undefined, [1, 1, 0.72]))
  for (const sx of [-1, 1]) {
    const x = sx * s.stance
    p.trousers.push(segment(new THREE.Vector3(x, 0.14, 0), new THREE.Vector3(sx * 0.085, 0.9, 0), 0.072))
    p.dark.push(at(new RoundedBoxGeometry(0.105, 0.08, 0.27, 3, 0.03), [x, 0.04, 0.04]))
  }

  // garments over the shirt
  if (s.jacket) {
    const shell = torso(s, s.lapels ? 1.075 : 1.055, s.lapels ? 0.9 : 0.97, 1.47)
    p.jacket.push(shell)
    if (desk === 'analyst') {
      // the fleece vest: zip and a stand-up collar
      p.chrome.push(at(new THREE.BoxGeometry(0.008, 0.46, 0.008), [0, 1.22, frontZ(1.3, 1.06) + 0.004]))
      p.jacket.push(at(new THREE.TorusGeometry(0.07, 0.022, 8, 24), [0, 1.49, 0], new THREE.Euler(Math.PI / 2, 0, 0), [1.1, 0.8, 1]))
    }
  }
  if (s.lapels) {
    // the jacket's V: the shirt (and the MD's vest) show between two lapels
    const zf = frontZ(1.32, 1.075) + 0.006
    p.shirt.push(at(new THREE.BoxGeometry(0.11, 0.2, 0.01), [0, 1.37, zf + 0.002], new THREE.Euler(-0.32, 0, 0)))
    if (s.vest) p.jacket.push(at(new THREE.BoxGeometry(0.15, 0.16, 0.012), [0, 1.2, frontZ(1.2, 1.075) + 0.004], new THREE.Euler(-0.05, 0, 0)))
    for (const sx of [-1, 1]) {
      p.jacket.push(at(new RoundedBoxGeometry(0.06, 0.3, 0.012, 2, 0.004), [sx * 0.065, 1.3, zf + 0.008], new THREE.Euler(-0.28, 0, sx * 0.36)))
    }
    if (s.tie) p.dark.push(at(new THREE.BoxGeometry(0.038, 0.24, 0.008), [0, 1.33, zf + 0.012], new THREE.Euler(-0.3, 0, 0)))
    if (desk === 'md') p.light.push(at(new THREE.BoxGeometry(0.05, 0.025, 0.008), [0.13 * s.width, 1.33, frontZ(1.33, 1.075) + 0.006], new THREE.Euler(-0.2, 0.25, 0)))
  } else {
    // an open shirt collar
    for (const sx of [-1, 1]) p.shirt.push(at(new THREE.BoxGeometry(0.07, 0.045, 0.012), [sx * 0.045, 1.5, frontZ(1.48) + 0.02], new THREE.Euler(-0.5, 0, sx * 0.5)))
  }
  if (desk === 'analyst') {
    // badge on a lanyard
    const badgeZ = frontZ(1.24, 1.06) + 0.012
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.06, 1.5, 0.02), new THREE.Vector3(-0.05, 1.4, badgeZ - 0.004), new THREE.Vector3(0, 1.29, badgeZ),
      new THREE.Vector3(0.05, 1.4, badgeZ - 0.004), new THREE.Vector3(0.06, 1.5, 0.02),
    ])
    p.dark.push(new THREE.TubeGeometry(curve, 40, 0.005, 6))
    p.light.push(at(new RoundedBoxGeometry(0.062, 0.088, 0.006, 2, 0.003), [0, 1.23, badgeZ]))
  }

  // arms: chrome segments, sleeves of shirt or jacket over them, chrome hands
  const a = arms(desk, pose, s)
  for (const side of [1, -1] as const) {
    const arm = side === 1 ? a.left : a.right
    const S = new THREE.Vector3(side * shoulderX(s), SHOULDER_Y, 0)
    const E = new THREE.Vector3(side * arm.elbow[0], arm.elbow[1], arm.elbow[2])
    const W = new THREE.Vector3(side * arm.wrist[0], arm.wrist[1], arm.wrist[2])
    p.chrome.push(segment(S, E, 0.047), segment(E, W, 0.041))
    const sleeveTo = (k: number) => new THREE.Vector3().lerpVectors(S, E, k)
    const fabric = s.sleeves ? p.jacket : p.shirt
    if (s.shirtSleeve === 'rolled') {
      const end = sleeveTo(0.78)
      fabric.push(segment(S, end, 0.06, false, 0.064), at(new THREE.SphereGeometry(0.064, 16, 10), S))
      // the roll: a soft cuff above the elbow
      const roll = new THREE.TorusGeometry(0.058, 0.014, 8, 20)
      roll.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3().subVectors(E, S).normalize()))
      p.shirt.push(at(roll, end))
    } else if (s.sleeves) {
      fabric.push(segment(S, E, 0.062), segment(E, new THREE.Vector3().lerpVectors(E, W, 0.9), 0.056))
      const cuff = new THREE.CylinderGeometry(0.046, 0.046, 0.03, 16, 1, true)
      cuff.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, new THREE.Vector3().subVectors(W, E).normalize()))
      p.light.push(at(cuff, new THREE.Vector3().lerpVectors(E, W, 0.96)))
    }
    const dir = new THREE.Vector3().subVectors(W, E).normalize()
    const hand = new THREE.SphereGeometry(1, 18, 12)
    hand.scale(0.04, 0.062, 0.026)
    hand.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, dir))
    p.chrome.push(at(hand, W.clone().addScaledVector(dir, 0.055)))
    if (a.watch && side === 1) {
      const band = new THREE.TorusGeometry(0.044, 0.008, 8, 20)
      band.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir))
      p.dark.push(at(band, new THREE.Vector3().lerpVectors(E, W, 0.9)))
    }
    if (a.cup && side === -1) {
      const c = W.clone().addScaledVector(dir, 0.06).add(new THREE.Vector3(0, 0.04, 0.02))
      p.light.push(at(new THREE.CylinderGeometry(0.038, 0.03, 0.12, 20), c))
      p.dark.push(at(new THREE.CylinderGeometry(0.04, 0.04, 0.014, 20), c.clone().add(new THREE.Vector3(0, 0.066, 0))))
    }
  }

  const out: Partial<Record<keyof Parts, THREE.BufferGeometry>> = {}
  for (const k of Object.keys(p) as (keyof Parts)[]) {
    if (!p[k].length) continue
    // same attributes everywhere (position, normal, uv), all non-indexed: the merge needs them compatible
    const parts = p[k].map((g) => {
      const n = g.index ? g.toNonIndexed() : g
      for (const name of Object.keys(n.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') n.deleteAttribute(name)
      if (n !== g) g.dispose()
      return n
    })
    const merged = mergeGeometries(parts, false)
    parts.forEach((g) => g.dispose())
    if (merged) out[k] = merged
  }
  return out
}

const cache = new Map<string, ReturnType<typeof build>>()
const geometryFor = (desk: Desk, pose: Pose) => {
  const key = `${desk}:${pose}`
  let g = cache.get(key)
  if (!g) {
    g = build(desk, pose)
    cache.set(key, g)
  }
  return g
}

/** Shared materials: chrome, visor and cloth read their colours from tokens.css. */
let shared: ReturnType<typeof makeMaterials> | null = null
function makeMaterials() {
  const c = readTokenColor
  return {
    chrome: new THREE.MeshPhysicalMaterial({ color: c('--chrome-200'), metalness: 1, roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.5 }),
    visor: new THREE.MeshStandardMaterial({ color: c('--void'), roughness: 0.9, metalness: 0 }),
    light: new THREE.MeshStandardMaterial({ color: c('--window-1'), roughness: 0.6 }),
    dark: new THREE.MeshStandardMaterial({ color: c('--void-2'), roughness: 0.55, metalness: 0.2 }),
    shirt: new THREE.MeshStandardMaterial({ color: c('--fabric-oxford'), roughness: 0.82 }),
    cloth: new Map<string, THREE.MeshStandardMaterial>(),
  }
}
function materials() {
  shared ??= makeMaterials()
  return shared
}
function cloth(token: string) {
  const m = materials()
  let mat = m.cloth.get(token)
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({ color: readTokenColor(token), roughness: 0.86, metalness: 0 })
    m.cloth.set(token, mat)
  }
  return mat
}

type Props = {
  desk: Desk
  pose?: Pose
  /** 0–1: the eyes' light (the MD's open on the summit). A ref, so it can move without a render. */
  eyes?: { current: number }
  /** micro-movements: the analyst fidgets, the MD barely moves. */
  reduced: boolean
} & Omit<ThreeElements['group'], 'children'>

const SWAY: Record<Desk, { every: number; amp: number; lerp: number }> = {
  analyst: { every: 2.5, amp: 0.1, lerp: 0.15 },
  associate: { every: 4, amp: 0.06, lerp: 0.1 },
  vp: { every: 5, amp: 0.035, lerp: 0.06 },
  md: { every: Infinity, amp: 0, lerp: 0.03 },
}

export default function ValeFigure({ desk, pose = 'stand', eyes, reduced, ...group }: Props) {
  const geo = geometryFor(desk, pose)
  const m = materials()
  const s = SPECS[desk]
  const eyeBase = useMemo(() => readTokenColor('--window-1').multiplyScalar(3.2), [])
  // each figure owns its eye material, so one Vale's eyes can light alone
  const eyeMat = useMemo(() => new THREE.MeshBasicMaterial({ color: eyeBase.clone(), toneMapped: false }), [eyeBase])
  useEffect(() => () => eyeMat.dispose(), [eyeMat])
  const sway = useRef<THREE.Group>(null)
  const next = useRef({ at: 0, target: 0 })
  useFrame((state) => {
    if (eyes) eyeMat.color.copy(eyeBase).multiplyScalar(0.08 + 0.92 * eyes.current)
    const g = sway.current
    if (!g || reduced) return
    const b = SWAY[desk]
    const t = state.clock.elapsedTime
    const n = next.current
    if (t >= n.at) {
      n.target = b.amp * (Math.random() * 2 - 1)
      n.at = t + b.every * (0.8 + Math.random() * 0.4)
    }
    g.rotation.y += (n.target - g.rotation.y) * b.lerp * 0.5
  })
  return (
    <group {...group}>
      <group ref={sway}>
        {geo.chrome && <mesh geometry={geo.chrome} material={m.chrome} />}
        {geo.visor && <mesh geometry={geo.visor} material={m.visor} />}
        {geo.eyes && <mesh geometry={geo.eyes} material={eyeMat} />}
        {geo.shirt && <mesh geometry={geo.shirt} material={m.shirt} />}
        {geo.jacket && s.jacket && <mesh geometry={geo.jacket} material={cloth(s.jacket)} />}
        {geo.trousers && <mesh geometry={geo.trousers} material={cloth(s.trousers)} />}
        {geo.light && <mesh geometry={geo.light} material={m.light} />}
        {geo.dark && <mesh geometry={geo.dark} material={m.dark} />}
      </group>
    </group>
  )
}
