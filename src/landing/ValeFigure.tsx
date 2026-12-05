import { useEffect, useMemo, useRef } from 'react'
import { useFrame, type ThreeElements } from '@react-three/fiber'
import { useGLTF } from '@react-three/drei'
import * as THREE from 'three'
import { readTokenColor } from './cityMaterials'
import { towerState } from './towerTimeline'
import { towerPointer, valeTargets } from './towerLive'
import { makeValeBody, makeValeMaterial, type ValeUniforms } from '../vale/valeShape'
import { applyMidas } from '../vale/midas'

/**
 * Vale for the landing: one modelled body per desk (public/models, built in Blender by
 * scripts/build-3d-assets.mjs; 1 unit = 1 m, feet at y = 0, facing +z), wearing the app's own head: the
 * chrome pebble of src/vale with its visor and eyes (makeValeBody / makeValeMaterial), so the face is exactly
 * the mascot's. On the landing the chrome is a liquid mirror (roughness 0.03, clearcoat 1) and the visor a
 * deep matte black.
 *
 * Each GLB holds one mesh per material, named after it; the materials are rebuilt here from tokens.css so
 * the palette has one source, and every one carries the Midas touch (a click on a Vale). Nodes keep their
 * matrices: quantised meshes carry their scale and offset there.
 *
 * Alive, never frozen: a slow breath (the shoulders rise, the chest widens), a weight shift from foot to foot,
 * and a head that follows the cursor with a natural lag; the eyes blink like the app's.
 *
 * `useGLTF(url, false, false)`: no Draco, no Meshopt. drei enables both by default, and the Meshopt decoder
 * instantiates WASM on load, which the production CSP (no 'wasm-unsafe-eval') refuses with a page error.
 */
export type Desk = 'analyst' | 'associate' | 'vp' | 'md'
export type Pose = 'stand' | 'rooftop' | 'penthouse'

const url = (desk: Desk, pose: Pose) => `/models/${desk === 'md' ? `vale-md-${pose === 'rooftop' ? 'rooftop' : 'penthouse'}` : `vale-${desk}`}.glb`
export const VALE_MODELS = (['analyst', 'associate', 'vp'] as const).map((d) => url(d, 'stand')).concat([url('md', 'rooftop'), url('md', 'penthouse')])
export const preloadVales = () => VALE_MODELS.forEach((u) => useGLTF.preload(u, false, false))

const CLOTH: Record<Desk, { shirt: string; jacket: string; trousers: string }> = {
  analyst: { shirt: '--window-2', jacket: '--fabric-analyst', trousers: '--steel-800' },
  associate: { shirt: '--fabric-oxford', jacket: '--fabric-oxford', trousers: '--fabric-vp' },
  vp: { shirt: '--fabric-oxford', jacket: '--fabric-vp', trousers: '--steel-800' },
  md: { shirt: '--fabric-oxford', jacket: '--fabric-md', trousers: '--fabric-md' },
}

let shared: Map<string, THREE.Material> | null = null
/** Shared materials, by name; the chrome is the liquid mirror the HDRI environment lights. */
function material(name: string) {
  shared ??= new Map()
  let m = shared.get(name)
  if (!m) {
    const c = readTokenColor
    let p: THREE.MeshPhysicalMaterial
    if (name === 'chrome') p = new THREE.MeshPhysicalMaterial({ color: c('--chrome-100'), metalness: 1, roughness: 0.03, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.3 })
    else if (name === 'steel') p = new THREE.MeshPhysicalMaterial({ color: c('--chrome-300'), metalness: 1, roughness: 0.32 })
    else if (name === 'screen') p = new THREE.MeshPhysicalMaterial({ color: c('--void'), emissive: c('--sky-2'), emissiveIntensity: 2.2, roughness: 0.12, clearcoat: 1 })
    else if (name === 'dark') p = new THREE.MeshPhysicalMaterial({ color: c('--void-2'), roughness: 0.42, metalness: 0.25 })
    else if (name === 'light') p = new THREE.MeshPhysicalMaterial({ color: c('--window-1'), roughness: 0.5 })
    // cloth: name is "cloth:<token>"; a soft sheen keeps dark fabrics from reading as flat black
    else p = new THREE.MeshPhysicalMaterial({ color: c(name.slice(6)), roughness: 0.78, sheen: 0.7, sheenRoughness: 0.55, sheenColor: c('--steel-300') })
    m = applyMidas(p)
    shared.set(name, m)
  }
  return m
}

/** The pebble head on the neck: the app's unit pebble (2 × 2.26 units), scaled to a 32 cm wide head. It turns
 *  about the top of the neck (1.66 m in the GLB), where its tip sinks in. */
const HEAD = { y: 1.767, z: 0.012, scale: 0.16, pivot: 1.64 }
let headGeometry: THREE.BufferGeometry | null = null
const head = () => (headGeometry ??= makeValeBody('low'))

type Part = { name: string; geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }

type Props = {
  desk: Desk
  pose?: Pose
  /** 0–1: the eyes' light (the MD's open on the summit). A ref, so it can move without a render. */
  eyes?: { current: number }
  reduced: boolean
  /** the scroll range (t) in which this Vale can be seen at all */
  range?: readonly [number, number]
  /** false for a mirror image (not clickable, follows its original) */
  touchable?: boolean
} & Omit<ThreeElements['group'], 'children'>

/** Character by rank: the analyst fidgets and looks around eagerly, the MD barely moves. */
const LIFE: Record<Desk, { every: number; amp: number; lerp: number; gaze: number; breath: number }> = {
  analyst: { every: 2.5, amp: 0.07, lerp: 0.15, gaze: 1, breath: 1.15 },
  associate: { every: 4, amp: 0.05, lerp: 0.1, gaze: 0.9, breath: 1 },
  vp: { every: 5, amp: 0.03, lerp: 0.06, gaze: 0.75, breath: 0.9 },
  md: { every: Infinity, amp: 0, lerp: 0.03, gaze: 0.6, breath: 0.8 },
}

const _ray = new THREE.Raycaster()
const _ndc = new THREE.Vector2()
const _cam = new THREE.Vector3()
const _look = new THREE.Vector3()
const _fwd = new THREE.Vector3()
const _inv = new THREE.Matrix4()

export default function ValeFigure({ desk, pose = 'stand', eyes, reduced, range = [0, 1.01], touchable = true, ...group }: Props) {
  const { scene } = useGLTF(url(desk, pose), false, false)
  const parts = useMemo(() => {
    const out: Part[] = []
    scene.updateMatrixWorld(true)
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (mesh.isMesh) out.push({ name: (mesh.material as THREE.Material).name || mesh.name, geometry: mesh.geometry, matrix: mesh.matrixWorld.clone() })
    })
    return out
  }, [scene])
  const cloth = CLOTH[desk]
  // each figure owns its head material (one shared program), so one Vale's eyes can light or blink alone
  const headMat = useMemo(() => {
    const m = applyMidas(makeValeMaterial(), { mask: '(1.0 - visorMask())' })
    m.roughness = 0.03
    const u = m.userData.u as ValeUniforms
    u.uDistort.value = 0.02
    u.uVisorMatte.value = 1
    return m
  }, [])
  useEffect(() => () => headMat.dispose(), [headMat])
  const pick = (name: string): THREE.Material => {
    if (name === 'shirt') return material(`cloth:${cloth.shirt}`)
    if (name === 'jacket') return material(`cloth:${cloth.jacket}`)
    if (name === 'vest') return material(`cloth:${desk === 'md' ? '--fabric-md' : cloth.jacket}`)
    if (name === 'trousers') return material(`cloth:${cloth.trousers}`)
    if (name === 'tie') return material('cloth:--void-2')
    return material(name)
  }
  const root = useRef<THREE.Group>(null)
  const body = useRef<THREE.Group>(null)
  const neck = useRef<THREE.Group>(null)
  useEffect(() => {
    const r = root.current
    if (!r || !touchable) return undefined
    valeTargets.add(r)
    return () => {
      valeTargets.delete(r)
    }
  }, [touchable])
  const life = LIFE[desk]
  const st = useRef({ at: 0, target: 0, blinkAt: 2 + Math.random() * 3, phase: Math.random() * 6.28, yaw: 0, pitch: 0, idleAt: 0, idle: 0, ix: 0 })
  const at = useMemo(() => new THREE.Vector3(), [])
  useFrame((state, dt) => {
    // the Vales stand 150 m apart inside the tower: draw only the one(s) the camera is near
    const r = root.current
    if (r) {
      r.getWorldPosition(at)
      const t = towerState.t
      r.visible = t >= range[0] && t <= range[1] && state.camera.position.distanceTo(at) < 90
      if (!r.visible) return
    }
    const u = headMat.userData.u as ValeUniforms
    const time = state.clock.elapsedTime
    const n = st.current
    u.uTime.value = time
    u.uEyeGlow.value = eyes ? 0.08 + 0.92 * eyes.current : 1
    // the app's blink: a 160 ms close-open every few seconds
    if (!reduced && time > n.blinkAt) {
      const k = (time - n.blinkAt) / 0.16
      u.uEyeOpen.value = k < 1 ? Math.abs(1 - 2 * k) : 1
      if (k >= 1) n.blinkAt = time + 3 + Math.random() * 4
    }
    const b = body.current
    const h = neck.current
    if (!b || !h || reduced || !r) return
    // breath (~15 a minute): the shoulders rise 4 mm, the chest widens; and a slow weight shift
    const breath = Math.sin(time * 1.6 + n.phase) * life.breath
    b.scale.set(1 + 0.0035 * breath, 1 + 0.0028 * breath, 1 + 0.0045 * breath)
    const shift = Math.sin(time * 0.31 + n.phase) * 0.6 + Math.sin(time * 0.17 + n.phase * 2) * 0.4
    b.rotation.z = 0.0065 * shift * life.breath
    b.position.x = -0.006 * shift
    // micro-turns of the body (the analyst fidgets, the MD is still)
    if (time >= n.at) {
      n.target = life.amp * (Math.random() * 2 - 1)
      n.at = time + life.every * (0.8 + Math.random() * 0.4)
    }
    b.rotation.y += (n.target - b.rotation.y) * life.lerp * 0.5
    // the gaze: toward the cursor; a Vale facing the camera looks at the visitor's pointer in front of him, one
    // with his back turned looks where it points, far out over the city. Without a mouse: a slow idle look-around.
    const cam = state.camera
    if (towerPointer.has) {
      _ndc.set(towerPointer.sx, towerPointer.sy)
    } else {
      if (time > n.idleAt) {
        n.idle = (Math.random() * 2 - 1) * 0.5
        n.idleAt = time + 3 + Math.random() * 4
      }
      n.ix = THREE.MathUtils.damp(n.ix, n.idle, 1, Math.min(dt, 0.1))
      _ndc.set(n.ix, 0)
    }
    _ray.setFromCamera(_ndc, cam)
    _cam.copy(cam.position)
    _fwd.set(0, 0, 1).transformDirection(r.matrixWorld)
    const facing = _fwd.dot(_look.subVectors(_cam, at)) > 0
    const reach = facing ? 0.6 * _cam.distanceTo(at) : 400
    _look.copy(_ray.ray.origin).addScaledVector(_ray.ray.direction, reach)
    // into the neck's parent space (the body group), relative to the pivot
    _inv.copy(b.matrixWorld).invert()
    _look.applyMatrix4(_inv).sub(h.position)
    const g = life.gaze
    const yaw = THREE.MathUtils.clamp(Math.atan2(_look.x, _look.z), -0.6, 0.6) * g
    const pitch = THREE.MathUtils.clamp(Math.atan2(_look.y, Math.hypot(_look.x, _look.z)), -0.22, 0.28) * g
    const d = Math.min(dt, 0.1)
    n.yaw = THREE.MathUtils.damp(n.yaw, yaw, 3.2, d)
    n.pitch = THREE.MathUtils.damp(n.pitch, pitch, 3.2, d)
    h.rotation.set(-n.pitch, n.yaw, 0, 'YXZ')
    // the head carries the breath a touch further
    h.position.y = HEAD.pivot + 0.002 * breath
  })
  return (
    <group ref={root} {...group}>
      <group ref={body}>
        {parts.map((p, i) => (
          <mesh key={i} geometry={p.geometry} material={pick(p.name)} matrix={p.matrix} matrixAutoUpdate={false} />
        ))}
        <group ref={neck} position={[0, HEAD.pivot, 0]}>
          <mesh geometry={head()} material={headMat} position={[0, HEAD.y - HEAD.pivot, HEAD.z]} scale={HEAD.scale} />
        </group>
      </group>
    </group>
  )
}
