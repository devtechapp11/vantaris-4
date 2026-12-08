import { useEffect, useMemo, useRef } from 'react'
import { useFrame, type ThreeElements } from '@react-three/fiber'
import { useGLTF } from '@react-three/drei'
import * as THREE from 'three'
import { readTokenColor } from './cityMaterials'
import { towerState } from './towerTimeline'
import { towerPointer, valeTargets } from './towerLive'
import { computeBoundsTree } from 'three-mesh-bvh'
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

const OVERRIDES = new Set(typeof __VALE_OVERRIDES__ === 'undefined' ? [] : __VALE_OVERRIDES__)
/** vale-<name>.glb, or public/models/override-<name>.glb when one was there at build time (vite.config). */
const url = (desk: Desk, pose: Pose) => {
  const name = desk === 'md' ? `md-${pose === 'rooftop' ? 'rooftop' : 'penthouse'}` : desk
  return OVERRIDES.has(`override-${name}.glb`) ? `/models/override-${name}.glb` : `/models/vale-${name}.glb`
}
/** The material names our own sculpts carry (scripts/build-3d-assets.py); an override keeps any other material. */
const OWN_MATERIALS = new Set(['chrome', 'steel', 'dark', 'light', 'screen', 'shirt', 'jacket', 'vest', 'trousers', 'tie'])
export const VALE_MODELS = (['analyst', 'associate', 'vp'] as const).map((d) => url(d, 'stand')).concat([url('md', 'rooftop'), url('md', 'penthouse')])
export const preloadVales = () => VALE_MODELS.forEach((u) => useGLTF.preload(u, false, false))

const CLOTH: Record<Desk, { shirt: string; jacket: string; trousers: string }> = {
  analyst: { shirt: '--window-2', jacket: '--fabric-analyst', trousers: '--steel-800' },
  associate: { shirt: '--fabric-oxford', jacket: '--fabric-oxford', trousers: '--fabric-vp' },
  vp: { shirt: '--fabric-oxford', jacket: '--fabric-vp', trousers: '--steel-800' },
  md: { shirt: '--fabric-oxford', jacket: '--fabric-md', trousers: '--fabric-md' },
}

/**
 * Cloth, by weave. Wool and fleece: a real wool normal map (below), plus a fine twill. A fine textile relief in
 * world space (no UVs needed): a twill for wool and fleece, a basket
 * weave for Oxford cotton, a satin rib for the silk tie, faded out by its own screen footprint (fwidth), so it
 * reads up close and averages into the roughness at a distance, as a mipmapped normal map would: never a moiré.
 */
type Weave = 'wool' | 'oxford' | 'silk' | 'fleece'
const WEAVE: Record<Weave, { period: number; depth: number; mottle: number }> = {
  wool: { period: 0.0042, depth: 0.32, mottle: 0.04 },
  fleece: { period: 0.006, depth: 0.45, mottle: 0.07 },
  oxford: { period: 0.0032, depth: 0.22, mottle: 0.02 },
  silk: { period: 0.0026, depth: 0.12, mottle: 0.0 },
}
/** Wool suiting (Poly Haven's « Caban », CC0): its normal map, read in world space on three planes (triplanar,
 *  whiteout blend), so the lofted bodies need no UVs. One tile per 14 cm of cloth; mipmapped, so it averages
 *  into the cloth's roughness at a distance instead of shimmering. */
const WOOL_TILE = 0.14
let woolMap: THREE.Texture | null = null
function wool() {
  woolMap ??= new THREE.TextureLoader().load('/textures/pbr/wool-normal.webp', (t) => {
    t.needsUpdate = true
  })
  woolMap.wrapS = woolMap.wrapT = THREE.RepeatWrapping
  woolMap.anisotropy = 4
  return woolMap
}
const TRIPLANAR_WOOL = /* glsl */ `
{
  vec3 Nw = inverseTransformDirection(normal, viewMatrix);
  vec3 bl = pow(abs(Nw), vec3(4.0));
  bl /= dot(bl, vec3(1.0));
  vec3 p = vWeaveP / ${WOOL_TILE.toFixed(3)};
  vec3 tx = texture2D(uWool, p.zy).xyz * 2.0 - 1.0;
  vec3 ty = texture2D(uWool, p.xz).xyz * 2.0 - 1.0;
  vec3 tz = texture2D(uWool, p.xy).xyz * 2.0 - 1.0;
  tx = vec3(tx.xy + Nw.zy, abs(tx.z) * Nw.x);
  ty = vec3(ty.xy + Nw.xz, abs(ty.z) * Nw.y);
  tz = vec3(tz.xy + Nw.xy, abs(tz.z) * Nw.z);
  vec3 Nt = normalize(tx.zyx * bl.x + ty.xzy * bl.y + tz.xyz * bl.z);
  normal = normalize((viewMatrix * vec4(normalize(mix(Nw, Nt, uWoolK)), 0.0)).xyz);
}`

function weave(mat: THREE.MeshPhysicalMaterial, kind: Weave) {
  const w = WEAVE[kind]
  const woven = kind === 'wool' || kind === 'fleece'
  const pattern = kind === 'oxford'
    ? 'sin(6.2832 * p.x / P) * sin(6.2832 * p.y / P) + 0.6 * sin(6.2832 * p.z / P) * sin(6.2832 * p.y / P)'
    : kind === 'silk' ? 'sin(6.2832 * (p.y * 2.0 + p.x) / P)' : 'sin(6.2832 * (p.x + p.y) / P) + 0.7 * sin(6.2832 * (p.z - p.y) / P)'
  mat.onBeforeCompile = (shader) => {
    if (woven) {
      shader.uniforms.uWool = { value: wool() }
      shader.uniforms.uWoolK = { value: kind === 'fleece' ? 0.9 : 0.65 }
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWeaveP;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWeaveP = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWeaveP;
${woven ? 'uniform sampler2D uWool;\nuniform float uWoolK;' : ''}
float weaveH(vec3 p) { const float P = ${w.period.toFixed(5)}; return ${pattern}; }
// a soft, low-frequency mottle (yarn dyed unevenly over a few centimetres), smooth: no cells, no seams
float weaveN(vec3 p) { return 0.5 + 0.25 * sin(p.x * 41.0 + sin(p.y * 23.0)) + 0.25 * sin(p.z * 37.0 + p.y * 19.0); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb *= 1.0 + ${w.mottle.toFixed(3)} * (weaveN(vWeaveP) - 0.5);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
${woven ? TRIPLANAR_WOOL : ''}
{
  // three's derivative bump (perturbNormalArb), in view space; the relief is gone before a period shrinks to
  // 2.5 px (below Nyquist it would shimmer)
  float fw = length(fwidth(vWeaveP));
  float k = ${w.depth.toFixed(3)} * (1.0 - smoothstep(${(w.period * 0.15).toFixed(5)}, ${(w.period * 0.4).toFixed(5)}, fw));
  if (k > 0.001) {
    vec3 sp = -vViewPosition;
    vec3 sx = dFdx(sp), sy = dFdy(sp);
    float h = weaveH(vWeaveP) * ${(w.period * 0.08).toFixed(6)} * k;
    vec2 dh = vec2(dFdx(h), dFdy(h));
    vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
    float det = dot(sx, r1) * faceDirection;
    normal = normalize(abs(det) * normal - sign(det) * (dh.x * r1 + dh.y * r2));
  }
}`)
  }
  mat.customProgramCacheKey = () => `weave|${kind}`
  return mat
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
    else {
      // cloth: "cloth:<weave>:<token>". Each fabric its own roughness and sheen: matte worsted wool, a crisper
      // Oxford cotton, a low-lustre silk tie, a fuzzy polar fleece (a sheen keeps dark cloth from reading flat black)
      const [, kind, token] = name.split(':') as [string, Weave, string]
      const look = {
        wool: { roughness: 0.86, sheen: 0.75, sheenRoughness: 0.6 },
        fleece: { roughness: 0.95, sheen: 0.95, sheenRoughness: 0.85 },
        oxford: { roughness: 0.68, sheen: 0.35, sheenRoughness: 0.45 },
        silk: { roughness: 0.34, sheen: 1, sheenRoughness: 0.28 },
      }[kind]
      p = weave(new THREE.MeshPhysicalMaterial({ color: c(token), ...look, sheenColor: c('--steel-300') }), kind)
    }
    m = applyMidas(p)
    shared.set(name, m)
  }
  return m
}

/** The pebble head on the neck: the app's own unit pebble (y −1.36 … 0.90, 2 units wide), unchanged, at an
 *  editorial scale: 24.1 cm tall on a 1.81 m figure, 7.5 heads (its chin at 1.565 m, just above the collar, its
 *  crown at 1.806 m). It turns about the top of the neck, where its tip sinks in. */
const HEAD = { y: 1.71, z: 0.012, scale: 0.1065, pivot: 1.62 }
/** Feet apart (half the stance, m), per desk: the soles' centres in the GLB (scripts/build-3d-assets.py). */
const STANCE: Record<Desk, number> = { analyst: 0.105, associate: 0.112, vp: 0.13, md: 0.125 }

/** Ambient occlusion under one shoe: a small, dense oval that welds the sole to the floor. */
let aoMat: THREE.MeshBasicMaterial | null = null
function shoeAo() {
  if (aoMat) return aoMat
  const n = 64
  const cv = document.createElement('canvas')
  cv.width = cv.height = n
  const g = cv.getContext('2d')!
  const grad = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.55, 'rgba(255,255,255,0.7)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, n, n)
  aoMat = new THREE.MeshBasicMaterial({ color: readTokenColor('--void'), alphaMap: new THREE.CanvasTexture(cv), transparent: true, opacity: 0.78, depthWrite: false })
  return aoMat
}
const AO_GEO = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
let headGeometry: THREE.BufferGeometry | null = null
const head = () => (headGeometry ??= makeValeBody('low'))

type Part = { name: string; own: THREE.Material; geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }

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
      if (mesh.isMesh) out.push({ name: (mesh.material as THREE.Material).name || mesh.name, own: mesh.material as THREE.Material, geometry: mesh.geometry, matrix: mesh.matrixWorld.clone() })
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
    if (name === 'shirt') return material(`cloth:oxford:${cloth.shirt}`)
    if (name === 'jacket') return material(`cloth:${desk === 'analyst' ? 'fleece' : desk === 'associate' ? 'oxford' : 'wool'}:${cloth.jacket}`)
    if (name === 'vest') return material(`cloth:wool:${desk === 'md' ? '--fabric-md' : cloth.jacket}`)
    if (name === 'trousers') return material(`cloth:wool:${cloth.trousers}`)
    if (name === 'tie') return material('cloth:silk:--void-2')
    return material(name)
  }
  // the sun's shadow (rooftop and penthouse) comes from the real figure only, never its mirror image
  const shadow = touchable
  const stance = STANCE[desk] + (pose === 'penthouse' ? 0.03 : 0)
  const root = useRef<THREE.Group>(null)
  const body = useRef<THREE.Group>(null)
  const neck = useRef<THREE.Group>(null)
  useEffect(() => {
    const r = root.current
    if (!r || !touchable) return undefined
    valeTargets.add(r)
    // a bounding volume hierarchy per mesh, built when the page is idle: the cursor's ray (TowerScene) then tests
    // a few dozen boxes instead of every triangle of the figure
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 200))
    const cancel = window.cancelIdleCallback ?? window.clearTimeout
    const h = idle(() => r.traverse((o) => {
      const g = (o as THREE.Mesh).geometry as (THREE.BufferGeometry & { boundsTree?: unknown }) | undefined
      if ((o as THREE.Mesh).isMesh && g && !g.boundsTree) computeBoundsTree.call(g)
    }))
    return () => {
      cancel(h)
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
          <mesh key={i} geometry={p.geometry} material={OWN_MATERIALS.has(p.name) ? pick(p.name) : p.own} matrix={p.matrix} matrixAutoUpdate={false} castShadow={shadow} />
        ))}
        <group ref={neck} position={[0, HEAD.pivot, 0]}>
          <mesh geometry={head()} material={headMat} position={[0, HEAD.y - HEAD.pivot, HEAD.z]} scale={HEAD.scale} castShadow={shadow} />
        </group>
      </group>
      {/* occlusion under each shoe (the sole's footprint, a touch larger), welded to the floor */}
      {shadow && [-1, 1].map((sx) => (
        <mesh key={sx} geometry={AO_GEO} material={shoeAo()} position={[sx * stance * 1.02, 0.004, 0.065]} scale={[0.13, 1, 0.34]} renderOrder={2} />
      ))}
    </group>
  )
}
