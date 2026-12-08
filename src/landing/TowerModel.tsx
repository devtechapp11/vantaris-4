import { use, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { useFrame } from '@react-three/fiber'
import { useGLTF, useTexture } from '@react-three/drei'
import * as THREE from 'three'
import { readTokenColor } from './cityMaterials'
import { CABIN_AT, DECK_TOP, FLOOR_Y, PENT_FLOOR_TOP, PENTHOUSE } from './towerCamera'
import { towerState } from './towerTimeline'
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
// the rail stands clear of the exoskeleton's south members (face + 0.2 → face + 0.9)
export const RAIL = { x: CABIN_AT.x, z: CABIN_AT.z - 1.5 }
const CABIN = { x: CABIN_AT.x, z: CABIN_AT.z, w: 3, h: CABIN_AT.h, d: 3 }
export const TOWER_MODELS = ['/models/vantaris-tower.glb', '/models/elevator-cabin.glb']
export const preloadTower = () => TOWER_MODELS.forEach((u) => useGLTF.preload(u, false, false))

type Mats = ReturnType<typeof useTowerMaterials>

/** Dark stone tiles: lighter seams on a 1 m grid (multiplies the deck colour). */
const PBR_MAPS = ['steel-color', 'steel-normal', 'steel-rough', 'marble-color', 'marble-normal', 'marble-rough'].map((n) => `/textures/pbr/${n}.webp`)

function tiles(repeat: number) {
  const cv = document.createElement('canvas')
  cv.width = cv.height = 128
  const g = cv.getContext('2d')!
  // a luminance multiplier, not a colour: 0.78 inside the tile, 1 on the seams
  const img = g.createImageData(128, 128)
  for (let i = 0; i < 128 * 128; i++) {
    const v = i % 128 < 2 || i < 128 * 2 ? 255 : 236
    img.data.set([v, v, v, 255], i * 4)
  }
  g.putImageData(img, 0, 0)
  const t = new THREE.CanvasTexture(cv)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.repeat.set(repeat, repeat)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}

/** A trading screen: fine curves and a faint grid in --window-2 on black (illustrative, no figures). */
function chartTexture(line: THREE.Color) {
  const W = 512
  const H = 256
  const cv = document.createElement('canvas')
  cv.width = W
  cv.height = H
  const g = cv.getContext('2d')!
  g.fillStyle = 'black'
  g.fillRect(0, 0, W, H)
  const css = `#${line.clone().convertLinearToSRGB().getHexString()}`
  g.strokeStyle = css
  g.globalAlpha = 0.18
  g.lineWidth = 1
  for (let x = 0; x <= W; x += 64) g.strokeRect(x, 0, 0.5, H)
  for (let y = 0; y <= H; y += 48) g.strokeRect(0, y, W, 0.5)
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  ;[[0.9, 2], [0.55, 1.5], [0.35, 1]].forEach(([alpha, width], k) => {
    g.globalAlpha = alpha!
    g.lineWidth = width!
    g.beginPath()
    let y = H * (0.35 + 0.2 * k)
    for (let x = 0; x <= W; x += 8) {
      y = Math.min(H - 12, Math.max(12, y + (rnd() - 0.48) * 14 - k))
      if (x === 0) g.moveTo(x, y)
      else g.lineTo(x, y)
    }
    g.stroke()
  })
  const t = new THREE.CanvasTexture(cv)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}

/**
 * The low sun through a curtain wall: bright bands 3 m apart (one per bay) cut by the mullions' shadows, soft at
 * the edges, fading out at the top (the spandrel's shadow) and toward one end. A luminance mask, tinted by the
 * material (--sun-key) and added over the surface it lies on.
 */
function sunRakeTexture() {
  const W = 512
  const H = 128
  const cv = document.createElement('canvas')
  cv.width = W
  cv.height = H
  const g = cv.getContext('2d')!
  g.fillStyle = 'black'
  g.fillRect(0, 0, W, H)
  const bay = W / 10 // 10 bays across the 30 m room
  for (let k = 0; k < 10; k++) {
    const grad = g.createLinearGradient(0, 0, 0, H)
    grad.addColorStop(0, 'rgba(255,255,255,0)')
    grad.addColorStop(0.35, 'rgba(255,255,255,0.9)')
    grad.addColorStop(1, 'rgba(255,255,255,0.55)')
    g.fillStyle = grad
    g.fillRect(k * bay + bay * 0.06, 0, bay * 0.88, H)
  }
  g.filter = 'blur(3px)'
  g.drawImage(cv, 0, 0)
  const t = new THREE.CanvasTexture(cv)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

function useTowerMaterials(envMap: THREE.Texture | null, lowPower: boolean) {
  // brushed steel: Poly Haven's scratched plate (roughness + normal), stretched along each member's length
  // CC0 PBR maps (public/textures/pbr/LICENSE.md): ambientCG's brushed steel (Metal009) and black marble
  // (Marble016), 1k WebP
  const pbr = useTexture(PBR_MAPS)
  const mats = useMemo(() => {
    const c = (n: string) => readTokenColor(n)
    const [steelColor, steelNormal, steelRough, marbleColor, marbleNormal, marbleRough] = pbr as THREE.Texture[] as [THREE.Texture, THREE.Texture, THREE.Texture, THREE.Texture, THREE.Texture, THREE.Texture]
    for (const t of pbr) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping
      t.anisotropy = 8
    }
    steelColor.colorSpace = marbleColor.colorSpace = THREE.SRGBColorSpace
    const steelMaps = { map: steelColor, roughnessMap: steelRough, normalMap: steelNormal, normalScale: new THREE.Vector2(0.4, 0.4) }
    // the slabs: one marble tile per 2 m slab on the terrace (46 m: 23 repeats), the same scale in the penthouse
    const slab = (t: THREE.Texture, n: number) => {
      const k = t.clone()
      k.repeat.set(n, n)
      k.needsUpdate = true
      return k
    }
    const marble = (n: number) => ({ map: slab(marbleColor, n), roughnessMap: slab(marbleRough, n), normalMap: slab(marbleNormal, n), normalScale: new THREE.Vector2(0.5, 0.5) })
    return {
      exo: new THREE.MeshStandardMaterial({ color: c('--steel-500'), metalness: 0.85, roughness: 0.4, envMapIntensity: 1.1 }),
      // smoked glass that mirrors the golden sky (a cube of the sky dome) and catches the low sun
      glass: new THREE.MeshPhysicalMaterial({ color: c('--steel-500'), metalness: 0.75, roughness: 0.13, envMapIntensity: 1.5, clearcoat: 0.6, clearcoatRoughness: 0.05 }),
      // extra-clear: the floors are seen through it
      roomPanel: new THREE.MeshPhysicalMaterial({ color: c('--window-2'), metalness: 0.1, roughness: 0.03, transparent: true, opacity: 0.08, depthWrite: false, envMapIntensity: 0.6 }),
      hidden: new THREE.MeshBasicMaterial({ visible: false }),
      steel: new THREE.MeshStandardMaterial({ color: c('--chrome-600'), metalness: 0.9, roughness: 0.6, ...steelMaps }),
      platinum: new THREE.MeshStandardMaterial({ color: c('--chrome-300'), metalness: 1, roughness: 0.34 }),
      chrome: new THREE.MeshStandardMaterial({ color: c('--chrome-100'), metalness: 1, roughness: 0.06 }),
      lobby: new THREE.MeshStandardMaterial({ color: c('--graphite'), emissive: c('--window-1'), emissiveIntensity: 1.25 }),
      // the terrace's edges: honed stone
      deck: new THREE.MeshStandardMaterial({ color: c('--steel-500'), roughness: 0.5, metalness: 0.1, envMapIntensity: 0.6, map: tiles(23) }),
      // its walking surface: polished dark stone slabs, a little see-through over a shallow dark cavity that holds
      // the trio's mirror images (as the penthouse floor does). The sheen stays soft (roughness 0.32): a mirror
      // finish turned the skyline into a shimmering noise at grazing angles. Dark, not black: the 7° sun lights a
      // floor with a tenth of its power, and on black stone neither it nor the figures' long shadows read
      deckTop: new THREE.MeshPhysicalMaterial({ color: c('--steel-500'), ...marble(23), roughness: 0.9, metalness: 0, specularIntensity: 0.55, specularColor: c('--sun-key'), transparent: true, opacity: 0.9, envMapIntensity: 0.55 }),
      pit: new THREE.MeshBasicMaterial({ color: c('--void'), side: THREE.BackSide }),
      stone: new THREE.MeshStandardMaterial({ color: c('--void-2'), roughness: 0.1, metalness: 0.3, envMapIntensity: 0.9 }),
      // the penthouse's polished black stone: a little see-through, over the MD's mirror image (Penthouse)
      // the low sun lies along it as a long warm sheen, not a blown-out disc: low specular, a soft coat
      polished: new THREE.MeshPhysicalMaterial({ color: c('--steel-500'), ...marble(12), roughness: 1, metalness: 0, specularIntensity: 0.3, specularColor: c('--sun-key'), transparent: true, opacity: 0.8, envMapIntensity: 0.35 }),
      darkGlass: new THREE.MeshPhysicalMaterial({ color: c('--void-2'), roughness: 0.12, metalness: 0.3, clearcoat: 1, envMapIntensity: 0.8 }),
      cove: new THREE.MeshBasicMaterial({ color: c('--window-1').multiplyScalar(1.05), toneMapped: false }),
      chartScreen: new THREE.MeshBasicMaterial({ map: chartTexture(c('--window-2')), toneMapped: false, color: new THREE.Color(1.5, 1.5, 1.5) }),
      sofa: new THREE.MeshStandardMaterial({ color: c('--steel-700'), roughness: 0.9 }),
      railGlass: new THREE.MeshStandardMaterial({ color: c('--window-2'), transparent: true, opacity: 0.25, depthWrite: false, roughness: 0.05, envMapIntensity: 0.2 }),
      // the interiors' indirect light: walls and ceiling glow faintly, as if washed by hidden coves
      // warm plaster: the golden hour bounces off the floor onto every wall
      room: new THREE.MeshStandardMaterial({ color: c('--steel-500'), roughness: 0.75, envMapIntensity: 0.25, emissive: c('--sun-key'), emissiveIntensity: 0.07 }),
      // the low sun raking in through the south glass: warm light added over the floor and the back wall
      sunRake: new THREE.MeshBasicMaterial({ map: sunRakeTexture(), color: c('--sun-key').multiplyScalar(1.5), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      ceilingWash: new THREE.MeshStandardMaterial({ color: c('--steel-700'), roughness: 0.8, emissive: c('--window-1'), emissiveIntensity: 0.06 }),
      softPanel: new THREE.MeshBasicMaterial({ color: c('--window-1').multiplyScalar(0.75), toneMapped: false }),
      desk: new THREE.MeshPhysicalMaterial({ color: c('--void-2'), roughness: 0.15, metalness: 0.25, clearcoat: 1, envMapIntensity: 0.8 }),
      screen: new THREE.MeshStandardMaterial({ color: c('--void'), emissive: c('--window-2'), emissiveIntensity: 1.6 }),
      ceiling: new THREE.MeshStandardMaterial({ color: c('--void'), emissive: c('--window-1'), emissiveIntensity: 2.2 }),
      // extra-clear, high-reflectance glass. Not a transmission material (MeshTransmissionMaterial or three's
      // own transmission re-render the whole city into a buffer every frame): clear glass is the view behind it
      // plus its Fresnel reflection, so the glass adds only the reflection (black body, IOR 1.5, a clear coat;
      // additive). 4 % head-on, rising toward grazing angles; held low (a full mirror at grazing hid the Vale behind the side pane).
      cabin: new THREE.MeshPhysicalMaterial({ color: c('--void'), roughness: 0.015, metalness: 0, ior: 1.5, specularIntensity: 0.5, clearcoat: 0.25, clearcoatRoughness: 0.02, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, envMapIntensity: 0.32, side: THREE.DoubleSide }),
      brushed: new THREE.MeshStandardMaterial({ color: c('--chrome-300'), metalness: 1, roughness: 0.5, ...steelMaps }),
      band: new THREE.MeshStandardMaterial({ color: c('--chrome-600'), metalness: 0.9, roughness: 0.38 }),
    }
  }, [lowPower, pbr])
  // Glass and metal reflect the sky (a small cube of the sky dome, see TowerScene), not Vale's studio strips.
  useEffect(() => {
    for (const m of [mats.exo, mats.glass, mats.roomPanel, mats.steel, mats.platinum, mats.chrome, mats.band, mats.deck, mats.deckTop, mats.railGlass, mats.room, mats.desk, mats.stone, mats.polished, mats.darkGlass, mats.cabin, mats.brushed]) {
      m.envMap = envMap
      m.needsUpdate = true
    }
  }, [envMap, mats])
  useEffect(() => () => Object.values(mats).forEach((m) => {
    const s = m as THREE.MeshStandardMaterial
    for (const t of [s.map, s.roughnessMap, s.normalMap]) t?.dispose()
    m.dispose()
  }), [mats])
  useEffect(() => () => pbr.forEach((t) => t.dispose()), [pbr])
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

/**
 * One trading floor behind the south facade, seen from the elevator's rail: dark glass desks, two screens of
 * fine curves each, a screen wall at the back, and only indirect light (a ceiling cove and a floor wash).
 */
function Room({ y, face, m }: { y: number; face: number; m: Mats }) {
  const { halfWidth: hw, height: h, depth: d } = ROOM
  const zc = face - d / 2
  const desks = [-11, -6.5, 6.5, 11]
  return (
    <group>
      <mesh position={[0, y - 0.1, zc]} material={m.stone}><boxGeometry args={[hw * 2, 0.2, d]} /></mesh>
      <mesh position={[0, y + h + 0.1, zc]} material={m.ceilingWash}><boxGeometry args={[hw * 2, 0.2, d]} /></mesh>
      <mesh position={[0, y + h / 2, face - d]} material={m.room}><boxGeometry args={[hw * 2, h, 0.2]} /></mesh>
      <mesh position={[-hw, y + h / 2, zc]} material={m.room}><boxGeometry args={[0.2, h, d]} /></mesh>
      <mesh position={[hw, y + h / 2, zc]} material={m.room}><boxGeometry args={[0.2, h, d]} /></mesh>
      {/* the shell stays (it closes the facade's clear panel); light and furniture are near-only */}
      <Near>
        <mesh position={[0, y + h - 0.12, face - d + 0.4]} material={m.cove}><boxGeometry args={[hw * 2 - 1, 0.05, 0.05]} /></mesh>
        <mesh position={[0, y + 0.06, face - d + 0.25]} material={m.cove}><boxGeometry args={[hw * 2 - 1, 0.03, 0.03]} /></mesh>
        <mesh position={[0, y + 2.1, face - d + 0.12]} material={m.chartScreen}><planeGeometry args={[9, 1.8]} /></mesh>
        {/* golden light: skewed bands on the back wall (low on it: the sun is 7° up) and a strip on the floor */}
        <mesh position={[4, y + 1.25, face - d + 0.115]} material={m.sunRake}><planeGeometry args={[hw * 2 - 0.6, 2.5]} /></mesh>
        <mesh position={[3, y + 0.012, face - d + 2.2]} rotation={[-Math.PI / 2, 0, 0.35]} material={m.sunRake}><planeGeometry args={[hw * 2 - 4, 4]} /></mesh>
        {desks.map((x) => (
          <group key={x} position={[x, y, face - 6]}>
            <mesh position={[0, 0.74, 0]} material={m.desk}><boxGeometry args={[3.2, 0.04, 1]} /></mesh>
            <mesh position={[-1.5, 0.37, 0]} material={m.brushed}><boxGeometry args={[0.04, 0.74, 0.9]} /></mesh>
            <mesh position={[1.5, 0.37, 0]} material={m.brushed}><boxGeometry args={[0.04, 0.74, 0.9]} /></mesh>
            <mesh position={[-0.62, 1.08, -0.25]} rotation-y={0.12} material={m.chartScreen}><planeGeometry args={[1.05, 0.58]} /></mesh>
            <mesh position={[0.62, 1.08, -0.25]} rotation-y={-0.12} material={m.chartScreen}><planeGeometry args={[1.05, 0.58]} /></mesh>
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
  const deckMats = useMemo(() => [m.deck, m.deck, m.deckTop, m.hidden, m.deck, m.deck], [m])
  // railing posts every 1.8 m (none in front of the trio's own view: they stand between posts)
  const railPosts = useMemo(() => {
    const out: THREE.Matrix4[] = []
    for (let x = -CROWN.size / 2 + 1.4; x < CROWN.size / 2 - 1; x += 1.8) {
      out.push(new THREE.Matrix4().compose(new THREE.Vector3(x, CROWN.y0 + 0.56, 22.03), new THREE.Quaternion(), new THREE.Vector3(0.045, 1.08, 0.045)))
    }
    return out
  }, [])
  return (
    <group>
      {/* the platinum blades and the top ring are in the tower model (Shell) */}
      <mesh position={[0, 595, half]} material={bandMats}><boxGeometry args={[40, 6, 0.3]} /></mesh>
      {/* terrace: polished dark stone (its top face; honed edges), 2 cm proud of the volume's roof line; under
          it a 2.4 m dark cavity (the top volume has no roof face) holding the trio's mirror images */}
      <mesh position={[0, CROWN.y0 - 0.13, 0]} material={deckMats} receiveShadow><boxGeometry args={[CROWN.size, 0.3, CROWN.size]} /></mesh>
      <mesh position={[0, DECK_TOP - 1.25, 0]} material={m.pit}><boxGeometry args={[CROWN.size - 0.1, 2.4, CROWN.size - 0.1]} /></mesh>
      {/* the glass railing, open to the view: extra-clear panes, slim brushed-steel posts, a chrome handrail and a
          bright line along the glass's top edge (the low sun catching it) */}
      <mesh position={[0, CROWN.y0 + 0.55, 22]} material={m.railGlass}><planeGeometry args={[CROWN.size - 2, 1.1]} /></mesh>
      <mesh position={[0, CROWN.y0 + 1.1, 22]} rotation={[0, 0, Math.PI / 2]} material={m.chrome}><cylinderGeometry args={[0.03, 0.03, CROWN.size - 2, 12]} /></mesh>
      <mesh position={[0, CROWN.y0 + 1.06, 22.01]} material={m.cove}><boxGeometry args={[CROWN.size - 2, 0.008, 0.012]} /></mesh>
      <Instanced matrices={railPosts} material={m.brushed} />
    </group>
  )
}

/**
 * A Blender model (scripts/build-3d-assets.mjs) drawn with this file's materials: one mesh per material name.
 * Node matrices are kept, since the quantised meshes carry their scale and offset there.
 */
function ModelParts({ url, materials }: { url: string; materials: Record<string, THREE.Material> }) {
  const { scene } = useGLTF(url, false, false)
  const parts = useMemo(() => {
    const out: { name: string; geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }[] = []
    scene.updateMatrixWorld(true)
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (mesh.isMesh) out.push({ name: (mesh.material as THREE.Material).name, geometry: mesh.geometry, matrix: mesh.matrixWorld.clone() })
    })
    return out
  }, [scene])
  return (
    <>
      {parts.map((p, i) => materials[p.name] && (
        <mesh key={i} geometry={p.geometry} material={materials[p.name]} matrix={p.matrix} matrixAutoUpdate={false} />
      ))}
    </>
  )
}

/**
 * The panoramic cabin on its rail: extra-clear glass on three sides, fine brushed-chrome posts and rails, a soft
 * light ceiling, a control panel on the tower side, and a slim arm to the rail. The rail is a thin brushed blade.
 */
function Elevator({ m }: { m: Mats }) {
  const cabin = useRef<THREE.Group>(null)
  const weight = useRef<THREE.Mesh>(null)
  const cables = useRef<THREE.Group>(null)
  const weightCable = useRef<THREE.Mesh>(null)
  const ties = useMemo(() => {
    const out: THREE.Matrix4[] = []
    const q = new THREE.Quaternion()
    for (let y = 10; y < 600; y += 25) {
      const v = VOLUMES.find((x) => y >= x.y0 && y < x.y1) ?? VOLUMES[2]!
      const face = v.size / 2
      const len = RAIL.z - face
      out.push(new THREE.Matrix4().compose(new THREE.Vector3(RAIL.x + 0.8, y, face + len / 2), q, new THREE.Vector3(1.8, 0.12, len)))
    }
    return out
  }, [])
  useFrame(() => {
    const y = towerLive.cabinY
    if (cabin.current) cabin.current.position.y = y
    const wy = 600 - y * 0.92
    if (weight.current) weight.current.position.y = wy
    // hoist cables from the machine room (600 m) down to the cabin's arm and to the counterweight
    const top = y + CABIN.h
    if (cables.current) {
      cables.current.position.y = (600 + top) / 2
      cables.current.scale.y = Math.max(0.01, 600 - top)
    }
    if (weightCable.current) {
      weightCable.current.position.y = (600 + wy + 1.2) / 2
      weightCable.current.scale.y = Math.max(0.01, 600 - wy - 1.2)
    }
  })
  const { w, d } = CABIN
  return (
    <group>
      <mesh position={[RAIL.x, 300, RAIL.z]} material={m.steel}><boxGeometry args={[0.18, 600, 0.3]} /></mesh>
      <mesh position={[RAIL.x + 1.6, 300, RAIL.z]} material={m.steel}><boxGeometry args={[0.12, 600, 0.12]} /></mesh>
      <Instanced matrices={ties} material={m.brushed} />
      <mesh ref={weight} position={[RAIL.x + 1.6, 300, RAIL.z + 0.3]} material={m.brushed}><boxGeometry args={[0.7, 2.4, 0.3]} /></mesh>
      <mesh ref={weightCable} position={[RAIL.x + 1.6, 300, RAIL.z + 0.3]} material={m.chrome}><cylinderGeometry args={[0.012, 0.012, 1, 6]} /></mesh>
      <group ref={cables} position={[CABIN.x, 300, CABIN.z - d / 2 - 0.45]}>
        {[-0.1, 0.1].map((x) => (
          <mesh key={x} position={[x, 0, 0]} material={m.chrome}><cylinderGeometry args={[0.014, 0.014, 1, 6]} /></mesh>
        ))}
      </group>
      <group ref={cabin} position={[CABIN.x, FLOOR_Y['01'], CABIN.z]}>
        <ModelParts url="/models/elevator-cabin.glb" materials={{ glass: m.cabin, chrome: m.brushed, ceiling: m.softPanel, panel: m.darkGlass, floor: m.stone, led: m.cove }} />
        <mesh position={[w / 2 - 0.45, 1.25, -d / 2 + 0.1]} material={m.chartScreen}><planeGeometry args={[0.26, 0.4]} /></mesh>
      </group>
    </group>
  )
}

/**
 * The cabin's own soft light: its interior reads as lit against the facade. Outside <Near> (which hides the
 * elevator while the camera is far): a light that appears changes the light count, and every material in the
 * scene recompiled at the moment the camera came near the tower, mid-scroll.
 */
function CabinLight() {
  const light = useRef<THREE.PointLight>(null)
  const warm = useMemo(() => readTokenColor('--sun-key'), [])
  useFrame(() => {
    if (light.current) light.current.position.y = towerLive.cabinY + CABIN.h - 0.5
  })
  return <pointLight ref={light} position={[CABIN.x, FLOOR_Y['01'] + CABIN.h - 0.5, CABIN.z + 0.2]} color={warm} intensity={9} distance={6} decay={2} />
}

/**
 * One light rides with the cabin and models the Vale of the floor in view. A single light that moves, never one
 * that hides: the light count stays constant, so no shader ever recompiles mid-scroll.
 */
const ROOF_LIGHT = [0.17, 0.405] as const

function FloorKey() {
  const key = useRef<THREE.PointLight>(null)
  const color = useMemo(() => readTokenColor('--sun-key'), [])
  useFrame(() => {
    const y = towerLive.cabinY
    let v = VOLUMES[2]!
    for (const x of VOLUMES) if (y >= x.y0 - 1 && y < x.y1) { v = x; break }
    // on the rooftop (the cabin is not on the rail) it lights the trio's backs from above the camera; in the
    // penthouse it parks far below, out of reach: behind the MD it would put a hot spot on his chrome
    if (towerState.t > ROOF_LIGHT[0] && towerState.t < ROOF_LIGHT[1]) key.current?.position.set(-9.5, 576, 13)
    // on a floor: in front of its Vale, on the cabin's side (FLOOR_VALE: x ≈ 10, 2 m in from the glass)
    else key.current?.position.set(8, y > 470 ? -100 : y + 3.1, v.size / 2 - 0.4)
  })
  return <pointLight ref={key} color={color} intensity={6} distance={12} decay={2} position={[9.6, FLOOR_Y['01'] + 3.2, 24]} />
}

/**
 * The summit penthouse (y 580–586, inside the crown, above the open deck): polished dark stone, light lines in
 * the ceiling, a floor-to-ceiling south glass wall with fine mullions (one either side of the MD's mark), a low
 * credenza and a floor lamp. One soft point light models the MD; the city does the rest, through the glass.
 */
/** The penthouse slab: polished floor at 580, underside (the terrace's ceiling) at 577.8. */
export const SLAB_TOP = PENTHOUSE.y
export const SLAB_BOTTOM = PENTHOUSE.y - 2.2

function Penthouse({ m }: { m: Mats }) {
  const { y, height: h, glassZ: gz, door } = PENTHOUSE
  const half = CROWN.size / 2 - 0.5
  const posts = useMemo(() => {
    const out: THREE.Matrix4[] = []
    for (let x = -half + 3; x < half; x += 3) {
      if (x > PENTHOUSE.door.x0 - 0.1 && x < PENTHOUSE.door.x1 + 0.1) continue
      out.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y + h / 2, gz + 0.04), new THREE.Quaternion(), new THREE.Vector3(0.04, h, 0.08)))
    }
    return out
  }, [half, y, h, gz])
  // terrace soffit (under the slab): light lines every 3 m, so the deck is lit when the camera comes in
  const soffit = useMemo(() => {
    const out: THREE.Matrix4[] = []
    for (let z = -half + 2; z < gz - 0.5; z += 3) {
      out.push(new THREE.Matrix4().compose(new THREE.Vector3(0, SLAB_BOTTOM - 0.02, z), new THREE.Quaternion(), new THREE.Vector3(half * 1.7, 0.03, 0.08)))
    }
    return out
  }, [half, gz])
  // coffered platinum ceiling: a 3 m grid of deep beams, a grazing light line along every beam's flank
  const coffers = useMemo(() => {
    const beams: THREE.Matrix4[] = []
    const lines: THREE.Matrix4[] = []
    const q = new THREE.Quaternion()
    const by = y + h - 0.22
    for (let z = -half + 1.5; z < gz; z += 3) {
      beams.push(new THREE.Matrix4().compose(new THREE.Vector3(0, by, z), q, new THREE.Vector3(half * 2, 0.44, 0.22)))
      lines.push(new THREE.Matrix4().compose(new THREE.Vector3(0, y + h - 0.05, z + 0.16), q, new THREE.Vector3(half * 2, 0.02, 0.025)))
    }
    for (let x = -half + 1.5; x < half; x += 3) {
      beams.push(new THREE.Matrix4().compose(new THREE.Vector3(x, by, (gz - half) / 2), q, new THREE.Vector3(0.22, 0.44, gz + half)))
    }
    return { beams, lines }
  }, [half, y, h, gz])
  const light = useMemo(() => readTokenColor('--window-1'), [])
  const fill = useMemo(() => readTokenColor('--sun-key'), [])
  const zc = (gz - half) / 2
  const fascia = SLAB_TOP - SLAB_BOTTOM
  return (
    <group>
      {/* the slab is deep (577.8–580): its cavity holds the MD's mirror image, seen through the polished stone */}
      <mesh position={[0, PENT_FLOOR_TOP, zc]} rotation-x={-Math.PI / 2} material={m.polished} receiveShadow><planeGeometry args={[half * 2, gz + half]} /></mesh>
      <mesh position={[0, SLAB_BOTTOM + 0.15, zc]} material={m.stone}><boxGeometry args={[half * 2, 0.3, gz + half]} /></mesh>
      <mesh position={[0, SLAB_BOTTOM + fascia / 2, gz]} material={m.band}><boxGeometry args={[half * 2, fascia, 0.1]} /></mesh>
      <mesh position={[0, SLAB_BOTTOM + fascia / 2, -half]} material={m.band}><boxGeometry args={[half * 2, fascia, 0.1]} /></mesh>
      <mesh position={[-half, SLAB_BOTTOM + fascia / 2, zc]} material={m.band}><boxGeometry args={[0.1, fascia, gz + half]} /></mesh>
      <mesh position={[half, SLAB_BOTTOM + fascia / 2, zc]} material={m.band}><boxGeometry args={[0.1, fascia, gz + half]} /></mesh>
      <Instanced matrices={soffit} material={m.softPanel} />
      <mesh position={[0, y + h + 0.15, zc]} material={m.ceilingWash}><boxGeometry args={[half * 2, 0.3, gz + half]} /></mesh>
      <Instanced matrices={coffers.beams} material={m.platinum} />
      {/* the south glass, floor to ceiling, with its sliding door open (the camera comes in through it) */}
      <Pane x0={-half} x1={door.x0} y0={y} y1={y + h} z={gz} material={m.roomPanel} />
      <Pane x0={door.x1} x1={half} y0={y} y1={y + h} z={gz} material={m.roomPanel} />
      <Pane x0={door.x0 - (door.x1 - door.x0)} x1={door.x0} y0={y} y1={y + h - 0.05} z={gz - 0.07} material={m.roomPanel} />
      <Instanced matrices={posts} material={m.brushed} />
      {[door.x0, door.x1].map((x) => (
        <mesh key={x} position={[x, y + h / 2, gz]} material={m.brushed}><boxGeometry args={[0.05, h, 0.1]} /></mesh>
      ))}
      <mesh position={[(door.x0 + door.x1) / 2, y + h - 0.03, gz]} material={m.brushed}><boxGeometry args={[door.x1 - door.x0, 0.06, 0.12]} /></mesh>
      <mesh position={[-half, y + h / 2, zc]} material={m.room}><boxGeometry args={[0.2, h, gz + half]} /></mesh>
      <mesh position={[half, y + h / 2, zc]} material={m.room}><boxGeometry args={[0.2, h, gz + half]} /></mesh>
      <Near>
        <Instanced matrices={coffers.lines} material={m.cove} />
        <mesh position={[7.6, y + 0.3, gz - 0.7]} material={m.darkGlass}><boxGeometry args={[3.2, 0.6, 0.6]} /></mesh>
        <mesh position={[0.6, y + 0.8, gz - 0.9]} material={m.brushed}><cylinderGeometry args={[0.015, 0.015, 1.6, 8]} /></mesh>
        <mesh position={[0.6, y + 1.62, gz - 0.9]} material={m.cove}><cylinderGeometry args={[0.16, 0.2, 0.12, 20, 1, true]} /></mesh>
        <mesh position={[0.6, y + 0.01, gz - 0.9]} material={m.brushed}><cylinderGeometry args={[0.16, 0.16, 0.02, 20]} /></mesh>
      </Near>
      {/* outside <Near>: hiding a light changes the light count, and every shader would recompile mid-scroll */}
      <pointLight position={[6.5, y + 3.9, 18]} color={light} intensity={14} distance={12} decay={2} />
      {/* a soft frontal fill from the camera's side: the sun rims him from behind, this shows his suit */}
      <pointLight position={[1.2, y + 2.3, 15.5]} color={fill} intensity={10} distance={9} decay={2} />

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
  // East, west and north: steel blades every 1.5 m. South (the face the rail looks into): fine hairlines every
  // 3 m, so the floors read through the glass instead of behind bars.
  const mullions = useMemo(
    () => VOLUMES.flatMap((v) => bladeMatrices(v.size, v.y0, v.y1, 1.5, 0.12, 0.25, () => true)),
    [],
  )
  const hairlines = useMemo(
    () => VOLUMES.flatMap((v) => {
      const out: THREE.Matrix4[] = []
      const h = v.y1 - v.y0
      for (let x = -v.size / 2 + 1.5; x < v.size / 2; x += 3) {
        out.push(new THREE.Matrix4().compose(new THREE.Vector3(x, v.y0 + h / 2, v.size / 2 + 0.05), new THREE.Quaternion(), new THREE.Vector3(0.03, h, 0.07)))
      }
      return out
    }),
    [],
  )
  // +x, −x, +y, −y, +z (south: built in pieces around the room), −z
  const volumeMats = useMemo(() => [m.glass, m.glass, m.glass, m.hidden, m.hidden, m.glass], [m])
  const topVolumeMats = useMemo(() => [m.glass, m.glass, m.hidden, m.hidden, m.hidden, m.glass], [m])
  return (
    <group>
      <mesh position={[0, LOBBY / 2, 0]} material={m.lobby}><boxGeometry args={[VOLUMES[0]!.size - 0.6, LOBBY, VOLUMES[0]!.size - 0.6]} /></mesh>
      {VOLUMES.map((v) => {
        const y0 = Math.max(v.y0, LOBBY)
        return (
          <group key={v.y0}>
            <mesh position={[0, (y0 + v.y1) / 2, 0]} material={v.y1 === CROWN.y0 ? topVolumeMats : volumeMats}><boxGeometry args={[v.size, v.y1 - y0, v.size]} /></mesh>
            <SouthFacade v={v} m={m} />
            <Room y={v.floor} face={v.size / 2} m={m} />
          </group>
        )
      })}
      <Instanced matrices={mullions} material={m.steel} />
      {/* the dark steel exoskeleton (corner columns, belt trusses, X-bracing; open bands at the trading floors
          on the south face) and the crown's platinum blades */}
      <ModelParts url="/models/vantaris-tower.glb" materials={{ exo: m.exo, platinum: m.platinum }} />
      <Instanced matrices={hairlines} material={m.room} />
      <Crown m={m} />
      <Penthouse m={m} />
      <Near><Elevator m={m} /></Near>
      <CabinLight />
      <FloorKey />
    </group>
  )
}
