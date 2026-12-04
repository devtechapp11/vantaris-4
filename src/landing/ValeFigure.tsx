import { useEffect, useMemo, useRef } from 'react'
import { useFrame, type ThreeElements } from '@react-three/fiber'
import { useGLTF } from '@react-three/drei'
import * as THREE from 'three'
import { readTokenColor } from './cityMaterials'
import { towerState } from './towerTimeline'

/**
 * Vale for the landing: one modelled figure per desk (public/models, built by scripts/build-3d-assets.mjs;
 * 1 unit = 1 m, feet at y = 0, facing +z). Separate from the app's pebble Vale (src/vale).
 *
 * Each GLB holds one mesh per material, named after it; the materials are rebuilt here from tokens.css so
 * the palette has one source. Nodes keep their matrices: quantised meshes carry their scale and offset there.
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
    if (name === 'chrome') m = new THREE.MeshPhysicalMaterial({ color: c('--chrome-100'), metalness: 1, roughness: 0.04, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.25 })
    else if (name === 'visor') m = new THREE.MeshPhysicalMaterial({ color: c('--void'), roughness: 0.92, metalness: 0, clearcoat: 0.25, clearcoatRoughness: 0.5 })
    else if (name === 'dark') m = new THREE.MeshStandardMaterial({ color: c('--void-2'), roughness: 0.45, metalness: 0.25 })
    else if (name === 'light') m = new THREE.MeshStandardMaterial({ color: c('--window-1'), roughness: 0.55 })
    else {
      // cloth: name is "cloth:<token>"; a soft sheen keeps dark fabrics from reading as flat black
      m = new THREE.MeshPhysicalMaterial({ color: c(name.slice(6)), roughness: 0.82, sheen: 0.6, sheenRoughness: 0.6, sheenColor: c('--steel-300') })
    }
    shared.set(name, m)
  }
  return m
}

type Part = { name: string; geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }

type Props = {
  desk: Desk
  pose?: Pose
  /** 0–1: the eyes' light (the MD's open on the summit). A ref, so it can move without a render. */
  eyes?: { current: number }
  reduced: boolean
  /** the scroll range (t) in which this Vale can be seen at all */
  range?: readonly [number, number]
} & Omit<ThreeElements['group'], 'children'>

/** Micro-movements: the analyst fidgets, the MD barely moves. */
const SWAY: Record<Desk, { every: number; amp: number; lerp: number }> = {
  analyst: { every: 2.5, amp: 0.08, lerp: 0.15 },
  associate: { every: 4, amp: 0.05, lerp: 0.1 },
  vp: { every: 5, amp: 0.03, lerp: 0.06 },
  md: { every: Infinity, amp: 0, lerp: 0.03 },
}

export default function ValeFigure({ desk, pose = 'stand', eyes, reduced, range = [0, 1.01], ...group }: Props) {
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
  const eyeBase = useMemo(() => readTokenColor('--window-1').multiplyScalar(3.2), [])
  // each figure owns its eye material, so one Vale's eyes can light alone
  const eyeMat = useMemo(() => new THREE.MeshBasicMaterial({ color: eyeBase.clone(), toneMapped: false }), [eyeBase])
  useEffect(() => () => eyeMat.dispose(), [eyeMat])
  const pick = (name: string): THREE.Material => {
    if (name === 'eyes') return eyeMat
    if (name === 'shirt') return material(`cloth:${cloth.shirt}`)
    if (name === 'jacket' || name === 'vest') return material(`cloth:${cloth.jacket}`)
    if (name === 'trousers') return material(`cloth:${cloth.trousers}`)
    return material(name)
  }
  const root = useRef<THREE.Group>(null)
  const sway = useRef<THREE.Group>(null)
  const next = useRef({ at: 0, target: 0 })
  const at = useMemo(() => new THREE.Vector3(), [])
  useFrame((state) => {
    // the Vales stand 150 m apart inside the tower: draw only the one(s) the camera is near
    if (root.current) {
      root.current.getWorldPosition(at)
      const t = towerState.t
      root.current.visible = t >= range[0] && t <= range[1] && state.camera.position.distanceTo(at) < 90
    }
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
    <group ref={root} {...group}>
      <group ref={sway}>
        {parts.map((p, i) => (
          <mesh key={i} geometry={p.geometry} material={pick(p.name)} matrix={p.matrix} matrixAutoUpdate={false} />
        ))}
      </group>
    </group>
  )
}
