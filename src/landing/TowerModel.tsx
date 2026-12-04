import { use, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { readTokenColor } from './cityMaterials'
import { FLOOR_Y } from './towerCamera'
import { towerLive } from './towerLive'

/**
 * The Vantaris Tower (1 unit = 1 m): three setback volumes of smoked glass, continuous brushed-steel
 * mullions, a lit 12 m lobby, an open platinum crown with a south portal the camera flies through,
 * the engraved band, the terrace with its glass railing, the panoramic elevator and three lit floors.
 */
type Volume = { y0: number; y1: number; size: number; floor: number }
export const VOLUMES: readonly Volume[] = [
  { y0: 0, y1: 200, size: 50, floor: FLOOR_Y['01'] },
  { y0: 200, y1: 400, size: 48, floor: FLOOR_Y['02'] },
  { y0: 400, y1: 570, size: 46, floor: FLOOR_Y['03'] },
]
const LOBBY = 12
const CROWN = { y0: 570, y1: 600, size: 46, portal: 8, portalTop: 592 }
const ROOM = { halfWidth: 15, height: 4, depth: 10 }
export const RAIL = { x: 12, z: 25.5 }
const CABIN = { x: 12, z: 27, w: 3, h: 3.2, d: 3 }

type Mats = ReturnType<typeof useTowerMaterials>

function useTowerMaterials(envMap: THREE.Texture | null, lowPower: boolean) {
  const mats = useMemo(() => {
    const c = (n: string) => readTokenColor(n)
    return {
      glass: new THREE.MeshPhysicalMaterial({ color: c('--glass-tower'), metalness: 0.2, roughness: 0.05, envMapIntensity: 1.3 }),
      roomPanel: new THREE.MeshPhysicalMaterial({ color: c('--window-2'), metalness: 0.1, roughness: 0.05, transparent: true, opacity: 0.35, depthWrite: false }),
      hidden: new THREE.MeshBasicMaterial({ visible: false }),
      steel: new THREE.MeshStandardMaterial({ color: c('--chrome-600'), metalness: 0.9, roughness: 0.35 }),
      platinum: new THREE.MeshStandardMaterial({ color: c('--chrome-300'), metalness: 1, roughness: 0.18 }),
      chrome: new THREE.MeshStandardMaterial({ color: c('--chrome-100'), metalness: 1, roughness: 0.06 }),
      lobby: new THREE.MeshStandardMaterial({ color: c('--graphite'), emissive: c('--window-1'), emissiveIntensity: 1.25 }),
      deck: new THREE.MeshStandardMaterial({ color: c('--graphite'), roughness: 0.4, metalness: 0.1, envMapIntensity: 0.12 }),
      railGlass: new THREE.MeshStandardMaterial({ color: c('--window-2'), transparent: true, opacity: 0.25, depthWrite: false, roughness: 0.05, envMapIntensity: 0.2 }),
      room: new THREE.MeshStandardMaterial({ color: c('--graphite'), roughness: 0.85, envMapIntensity: 0.3 }),
      desk: new THREE.MeshStandardMaterial({ color: c('--steel-800'), roughness: 0.6 }),
      screen: new THREE.MeshStandardMaterial({ color: c('--void'), emissive: c('--window-2'), emissiveIntensity: 1.6 }),
      ceiling: new THREE.MeshStandardMaterial({ color: c('--void'), emissive: c('--window-1'), emissiveIntensity: 2.2 }),
      // Only the cabin uses transmission (an extra pass of the opaque scene); phones get plain glass.
      cabin: lowPower
        ? new THREE.MeshPhysicalMaterial({ color: c('--window-2'), transparent: true, opacity: 0.22, roughness: 0.02, metalness: 0.1, depthWrite: false })
        : new THREE.MeshPhysicalMaterial({ color: c('--chrome-100'), transmission: 1, thickness: 0.04, roughness: 0.02, ior: 1.5, metalness: 0 }),
      band: new THREE.MeshStandardMaterial({ color: c('--chrome-600'), metalness: 0.9, roughness: 0.38 }),
    }
  }, [lowPower])
  // Glass and metal reflect the frozen city (the cube camera), not Vale's studio strips.
  useEffect(() => {
    for (const m of [mats.glass, mats.roomPanel, mats.steel, mats.platinum, mats.chrome, mats.band, mats.deck, mats.railGlass, mats.room, mats.desk]) {
      m.envMap = envMap
      m.needsUpdate = true
    }
  }, [envMap, mats])
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats])
  return mats
}

/** Vertical blades along the 4 faces of a square, every `step` metres (skipping a south portal if asked). */
function bladeMatrices(size: number, y0: number, y1: number, step: number, along: number, depth: number, skipSouth?: (x: number) => boolean) {
  const out: THREE.Matrix4[] = []
  const half = size / 2
  const h = y1 - y0
  const q0 = new THREE.Quaternion()
  const q90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
  for (let a = -half + step / 2; a < half; a += step) {
    const s = new THREE.Vector3(along, h, depth)
    if (!skipSouth?.(a)) out.push(new THREE.Matrix4().compose(new THREE.Vector3(a, y0 + h / 2, half + depth / 2), q0, s))
    out.push(new THREE.Matrix4().compose(new THREE.Vector3(a, y0 + h / 2, -half - depth / 2), q0, s))
    out.push(new THREE.Matrix4().compose(new THREE.Vector3(half + depth / 2, y0 + h / 2, a), q90, s))
    out.push(new THREE.Matrix4().compose(new THREE.Vector3(-half - depth / 2, y0 + h / 2, a), q90, s))
  }
  return out
}

function Instanced({ matrices, material }: { matrices: THREE.Matrix4[]; material: THREE.Material }) {
  const ref = useRef<THREE.InstancedMesh>(null)
  const geo = useMemo(() => new THREE.BoxGeometry(1, 1, 1), [])
  useLayoutEffect(() => {
    const m = ref.current
    if (!m) return
    matrices.forEach((x, i) => m.setMatrixAt(i, x))
    m.instanceMatrix.needsUpdate = true
    m.computeBoundingSphere()
  }, [matrices])
  useEffect(() => () => geo.dispose(), [geo])
  return <instancedMesh ref={ref} args={[geo, material, matrices.length]} />
}

/** A rectangle of the south facade (x0..x1, y0..y1) at z. */
function Pane({ x0, x1, y0, y1, z, material }: { x0: number; x1: number; y0: number; y1: number; z: number; material: THREE.Material }) {
  return (
    <mesh position={[(x0 + x1) / 2, (y0 + y1) / 2, z]} material={material}>
      <planeGeometry args={[x1 - x0, y1 - y0]} />
    </mesh>
  )
}

/** One lit trading floor behind the south facade, seen only from the elevator's rail. */
function Room({ y, face, m }: { y: number; face: number; m: Mats }) {
  const { halfWidth: hw, height: h, depth: d } = ROOM
  const zc = face - d / 2
  const desks = [-11, -6.5, 6.5, 11]
  return (
    <group>
      <mesh position={[0, y - 0.1, zc]} material={m.room}><boxGeometry args={[hw * 2, 0.2, d]} /></mesh>
      <mesh position={[0, y + h + 0.1, zc]} material={m.room}><boxGeometry args={[hw * 2, 0.2, d]} /></mesh>
      <mesh position={[0, y + h / 2, face - d]} material={m.room}><boxGeometry args={[hw * 2, h, 0.2]} /></mesh>
      <mesh position={[-hw, y + h / 2, zc]} material={m.room}><boxGeometry args={[0.2, h, d]} /></mesh>
      <mesh position={[hw, y + h / 2, zc]} material={m.room}><boxGeometry args={[0.2, h, d]} /></mesh>
      {/* the shell stays (it closes the facade's translucent panel); the furniture is near-only */}
      <Near>
        <mesh position={[0, y + h - 0.05, zc]} material={m.ceiling}><boxGeometry args={[24, 0.05, 0.3]} /></mesh>
        {desks.map((x) => (
          <group key={x} position={[x, y, face - 6]}>
            <mesh position={[0, 0.375, 0]} material={m.desk}><boxGeometry args={[3.2, 0.75, 1]} /></mesh>
            <mesh position={[-0.7, 1.05, -0.2]} material={m.screen}><boxGeometry args={[1.1, 0.6, 0.04]} /></mesh>
            <mesh position={[0.7, 1.05, -0.2]} material={m.screen}><boxGeometry args={[1.1, 0.6, 0.04]} /></mesh>
          </group>
        ))}
      </Near>
    </group>
  )
}

/** The south facade of one volume, opened around its room, with the lighter panel in the opening. */
function SouthFacade({ v, m }: { v: Volume; m: Mats }) {
  const half = v.size / 2
  const z = half + 0.01
  const y0 = Math.max(v.y0, LOBBY)
  const { halfWidth: hw, height: h } = ROOM
  return (
    <group>
      <Pane x0={-half} x1={half} y0={y0} y1={v.floor} z={z} material={m.glass} />
      <Pane x0={-half} x1={half} y0={v.floor + h} y1={v.y1} z={z} material={m.glass} />
      <Pane x0={-half} x1={-hw} y0={v.floor} y1={v.floor + h} z={z} material={m.glass} />
      <Pane x0={hw} x1={half} y0={v.floor} y1={v.floor + h} z={z} material={m.glass} />
      <Pane x0={-hw} x1={hw} y0={v.floor} y1={v.floor + h} z={z + 0.02} material={m.roomPanel} />
    </group>
  )
}

let crownFont: Promise<boolean> | null = null
/** The crown's static Archivo instance (width 125, weight 300), loaded once through the FontFace API. */
function loadCrownFont() {
  crownFont ??= new FontFace('Archivo Crown', 'url(/fonts/Archivo-Crown.ttf)')
    .load()
    .then((f) => {
      document.fonts.add(f)
      return true
    })
    .catch(() => false)
  return crownFont
}

/**
 * VANTARIS engraved in the brushed band: the letters are the emissive map of the band's front face
 * (no letter boxes, no neon), so only the bloom picks them up. A canvas texture rather than troika text:
 * troika's worker evaluates code, which the site's CSP (no 'unsafe-eval') refuses.
 */
function useEngraving() {
  const loaded = use(loadCrownFont())
  const tex = useMemo(() => {
    const W = 2048
    const H = Math.round((W * 6) / 40)
    const cv = document.createElement('canvas')
    cv.width = W
    cv.height = H
    const g = cv.getContext('2d')!
    g.fillStyle = 'black'
    g.fillRect(0, 0, W, H)
    const px = Math.round((4.2 / 6) * H)
    g.font = `300 ${px}px ${loaded ? '"Archivo Crown"' : 'sans-serif'}`
    g.fillStyle = 'white'
    g.textBaseline = 'middle'
    const word = 'VANTARIS'
    const gap = 0.12 * px
    const widths = [...word].map((ch) => g.measureText(ch).width)
    const total = widths.reduce((a, b) => a + b, 0) + gap * (word.length - 1)
    let x = (W - total) / 2
    ;[...word].forEach((ch, i) => {
      g.fillText(ch, x, H / 2 + px * 0.04)
      x += widths[i]! + gap
    })
    const t = new THREE.CanvasTexture(cv)
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = 8
    return t
  }, [loaded])
  useEffect(() => () => tex.dispose(), [tex])
  return tex
}

function Crown({ m }: { m: Mats }) {
  const blades = useMemo(
    () => bladeMatrices(CROWN.size, CROWN.y0, CROWN.y1, 2, 0.3, 0.8, (x) => Math.abs(x) < CROWN.portal),
    [],
  )
  const engraving = useEngraving()
  const bandFront = useMemo(() => {
    const mat = m.band.clone()
    mat.envMap = m.band.envMap
    mat.emissive = readTokenColor('--window-1')
    mat.emissiveMap = engraving
    mat.emissiveIntensity = 2.5
    return mat
  }, [m.band, engraving])
  useEffect(() => () => bandFront.dispose(), [bandFront])
  const half = CROWN.size / 2
  // BoxGeometry groups: +x, −x, +y, −y, +z (front, the engraving), −z
  const bandMats = useMemo(() => [m.band, m.band, m.band, m.band, bandFront, m.band], [m.band, bandFront])
  return (
    <group>
      <Instanced matrices={blades} material={m.platinum} />
      <mesh position={[0, 595, 23]} material={bandMats}><boxGeometry args={[40, 6, 0.3]} /></mesh>
      {/* the portal's lintel and the crown's top ring tie the blades together */}
      <mesh position={[0, CROWN.y1 - 0.2, half + 0.4]} material={m.platinum}><boxGeometry args={[CROWN.size + 1.6, 0.4, 0.8]} /></mesh>
      <mesh position={[0, CROWN.y1 - 0.2, -half - 0.4]} material={m.platinum}><boxGeometry args={[CROWN.size + 1.6, 0.4, 0.8]} /></mesh>
      <mesh position={[half + 0.4, CROWN.y1 - 0.2, 0]} material={m.platinum}><boxGeometry args={[0.8, 0.4, CROWN.size]} /></mesh>
      <mesh position={[-half - 0.4, CROWN.y1 - 0.2, 0]} material={m.platinum}><boxGeometry args={[0.8, 0.4, CROWN.size]} /></mesh>
      {/* terrace: graphite deck, glass railing (no transmission) with a chrome handrail */}
      <mesh position={[0, CROWN.y0 - 0.15, 0]} material={m.deck}><boxGeometry args={[CROWN.size, 0.3, CROWN.size]} /></mesh>
      <mesh position={[0, CROWN.y0 + 0.55, 22]} material={m.railGlass}><planeGeometry args={[CROWN.size - 2, 1.1]} /></mesh>
      <mesh position={[0, CROWN.y0 + 1.1, 22]} rotation={[0, 0, Math.PI / 2]} material={m.chrome}><cylinderGeometry args={[0.03, 0.03, CROWN.size - 2, 12]} /></mesh>
    </group>
  )
}

function Elevator({ m }: { m: Mats }) {
  const cabin = useRef<THREE.Group>(null)
  const weight = useRef<THREE.Mesh>(null)
  const consoles = useMemo(() => {
    const out: THREE.Matrix4[] = []
    const q = new THREE.Quaternion()
    for (let y = 10; y < 600; y += 25) {
      const v = VOLUMES.find((x) => y >= x.y0 && y < x.y1) ?? VOLUMES[2]!
      const face = v.size / 2
      const len = RAIL.z - face
      out.push(new THREE.Matrix4().compose(new THREE.Vector3(RAIL.x + 0.8, y, face + len / 2), q, new THREE.Vector3(2.4, 0.3, len)))
    }
    return out
  }, [])
  useFrame(() => {
    const y = towerLive.cabinY
    if (cabin.current) cabin.current.position.y = y
    if (weight.current) weight.current.position.y = 600 - y * 0.92
  })
  return (
    <group>
      <mesh position={[RAIL.x, 300, RAIL.z]} material={m.steel}><boxGeometry args={[0.35, 600, 0.35]} /></mesh>
      <mesh position={[RAIL.x + 1.6, 300, RAIL.z]} material={m.steel}><boxGeometry args={[0.25, 600, 0.25]} /></mesh>
      <Instanced matrices={consoles} material={m.steel} />
      <mesh ref={weight} position={[RAIL.x + 1.6, 300, RAIL.z + 0.45]} material={m.steel}><boxGeometry args={[1.1, 3, 0.5]} /></mesh>
      <group ref={cabin} position={[CABIN.x, FLOOR_Y['01'], CABIN.z]}>
        <mesh position={[0, CABIN.h / 2, 0]} material={m.cabin}><boxGeometry args={[CABIN.w, CABIN.h, CABIN.d]} /></mesh>
        {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => (
          <mesh key={`${sx}${sz}`} position={[(sx * CABIN.w) / 2, CABIN.h / 2, (sz * CABIN.d) / 2]} material={m.chrome}>
            <boxGeometry args={[0.08, CABIN.h, 0.08]} />
          </mesh>
        )))}
        <mesh position={[0, 0.04, 0]} material={m.chrome}><boxGeometry args={[CABIN.w + 0.1, 0.08, CABIN.d + 0.1]} /></mesh>
        <mesh position={[0, CABIN.h - 0.04, 0]} material={m.chrome}><boxGeometry args={[CABIN.w + 0.1, 0.08, CABIN.d + 0.1]} /></mesh>
        <mesh position={[0, CABIN.h - 0.14, 0]} material={m.ceiling}><boxGeometry args={[CABIN.w - 0.4, 0.04, 0.2]} /></mesh>
        {/* the arm that holds the cabin on its rail */}
        <mesh position={[0, CABIN.h / 2, -(CABIN.d / 2) - 0.4]} material={m.steel}><boxGeometry args={[0.6, CABIN.h * 0.8, 0.8]} /></mesh>
      </group>
    </group>
  )
}

/**
 * Detail too small to read from the skyline shots (room furniture, the elevator, the Vales): past 600 m from the
 * tower it is hidden, which also keeps it out of the river's mirror pass. Keeps the desktop under 250 calls.
 */
export const NEAR_M = 600
export function Near({ children }: { children: ReactNode }) {
  const g = useRef<THREE.Group>(null)
  useFrame(({ camera }) => {
    if (g.current) g.current.visible = Math.hypot(camera.position.x, camera.position.z) < NEAR_M
  }, -2)
  return <group ref={g}>{children}</group>
}

export default function TowerModel({ envMap, lowPower }: { envMap: THREE.Texture | null; lowPower: boolean }) {
  const m = useTowerMaterials(envMap, lowPower)
  const mullions = useMemo(
    () => VOLUMES.flatMap((v) => bladeMatrices(v.size, v.y0, v.y1, 1.5, 0.12, 0.25)),
    [],
  )
  // +x, −x, +y, −y, +z (south: built in pieces around the room), −z
  const volumeMats = useMemo(() => [m.glass, m.glass, m.glass, m.hidden, m.hidden, m.glass], [m])
  return (
    <group>
      <mesh position={[0, LOBBY / 2, 0]} material={m.lobby}><boxGeometry args={[VOLUMES[0]!.size - 0.6, LOBBY, VOLUMES[0]!.size - 0.6]} /></mesh>
      {VOLUMES.map((v) => {
        const y0 = Math.max(v.y0, LOBBY)
        return (
          <group key={v.y0}>
            <mesh position={[0, (y0 + v.y1) / 2, 0]} material={volumeMats}><boxGeometry args={[v.size, v.y1 - y0, v.size]} /></mesh>
            <SouthFacade v={v} m={m} />
            <Room y={v.floor} face={v.size / 2} m={m} />
          </group>
        )
      })}
      <Instanced matrices={mullions} material={m.steel} />
      <Crown m={m} />
      <Near><Elevator m={m} /></Near>
    </group>
  )
}
