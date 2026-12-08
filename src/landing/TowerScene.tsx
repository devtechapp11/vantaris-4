import { memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { advance, Canvas, useFrame, useThree } from '@react-three/fiber'
import { Environment, Lightformer } from '@react-three/drei'
import { Bloom, EffectComposer, ToneMapping } from '@react-three/postprocessing'
import { ToneMappingMode } from 'postprocessing'
import * as THREE from 'three'
import { acceleratedRaycast } from 'three-mesh-bvh'
import {
  createBuildingGeometry, createBuildingMaterial, createSkyGeometry, createSkyMaterial, createWaterMaterial,
  hazeColor, LIGHT, readCityPalette, readGoldenPalette, readTokenColor, SUN_DIR,
  createBeaconMaterial,
  createRoofKitMaterial,
  createTrafficMaterial,
} from './cityMaterials'
import { BANK, buildCity, buildFarBank, FAMILIES } from './cityLayout'
import { CABIN_AT, followCamera, parallaxReach, rooftopShake, sampleCamera, type CameraSample } from './towerCamera'
import { CAM_DAMP, CAM_LEASH, damp } from './towerFeel'
import { towerState } from './towerTimeline'
import { preloadVales } from './ValeFigure'
import { preloadTower } from './TowerModel'
import { towerFrame, towerLive, towerPointer, valeTargets } from './towerLive'
import TowerModel, { Near } from './TowerModel'
import TowerVales, { touchVale } from './TowerVales'

export type SceneMode = 'live' | 'dev' | 'capture'

const FOG_DENSITY = 0.00045

/**
 * The camera has NO inertia of its own. One smoothing layer only, Lenis (lerp 0.18): the scroll timeline follows
 * it exactly (scrub: true) and the camera follows the timeline exactly. Stacking a scrub and a camera damp on top
 * of Lenis (and of the trackpad's own momentum) made a trackpad feel elastic.
 * Pointer smoothing (1/s): the only damp in the loop, on a secondary motion, the cursor parallax.
 */
const POINTER_DAMP = 14
const _shake = { pitch: 0, yaw: 0 }

const _right = new THREE.Vector3()
const _up = new THREE.Vector3()
const _dir = new THREE.Vector3()
const UP = new THREE.Vector3(0, 1, 0)

function CameraDriver({ reduced, snap }: { reduced: boolean; snap: boolean }) {
  const { camera, size } = useThree()
  const sample = useMemo<CameraSample>(() => ({ pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 50, onRail: false, cabinY: 0, leash: CAM_LEASH }), [])
  // what the frame shows: the sample, damped (CAM_DAMP) and leashed to it (towerFeel.ts). A capture snaps.
  const eased = useMemo(() => ({ pos: new THREE.Vector3(), target: new THREE.Vector3(), cabinY: 0, primed: false }), [])
  useFrame((state, dt) => {
    const cam = camera as THREE.PerspectiveCamera
    const t = towerState.t
    const aspect = size.width / Math.max(1, size.height)
    sampleCamera(t, towerState.crash, aspect, sample)
    const d = Math.min(dt, 0.1)
    if (snap || !eased.primed) {
      eased.pos.copy(sample.pos)
      eased.target.copy(sample.target)
      eased.cabinY = sample.cabinY
      eased.primed = true
    } else {
      followCamera(eased.pos, sample.pos, d, sample.leash)
      followCamera(eased.target, sample.target, d, sample.leash * 3)
      // the panoramic cabin: on the rail the camera rides inside it, so the cabin follows the camera exactly
      // (never the reverse: a lagging cabin would put its glass through the lens); parked, it eases to its stop
      eased.cabinY = sample.onRail
        ? eased.pos.y - (sample.pos.y - sample.cabinY)
        : THREE.MathUtils.clamp(damp(eased.cabinY, sample.cabinY, CAM_DAMP, d), sample.cabinY - CAM_LEASH, sample.cabinY + CAM_LEASH)
    }
    // the cursor: damped here, once per frame, for the parallax and the Vales' heads
    const p = towerPointer
    p.sx = reduced ? 0 : THREE.MathUtils.damp(p.sx, p.has ? p.x : 0, POINTER_DAMP, d)
    p.sy = reduced ? 0 : THREE.MathUtils.damp(p.sy, p.has ? p.y : 0, POINTER_DAMP, d)
    cam.position.copy(eased.pos)
    // parallax: the camera orbits its target a little, toward the cursor (≤ 1.6 m, ≤ 3 % of the distance)
    const dist = _dir.subVectors(eased.target, eased.pos).length()
    if (dist > 1e-3 && (p.sx !== 0 || p.sy !== 0)) {
      _dir.divideScalar(dist)
      _right.crossVectors(_dir, UP).normalize()
      _up.crossVectors(_right, _dir)
      // in the cabin (and through its door) the camera has a metre of room at most
      const reach = parallaxReach(dist) * (sample.onRail || Math.abs(eased.pos.x - CABIN_AT.x) < 2.2 && eased.pos.z > 24 && eased.pos.z < CABIN_AT.z + 1.6 ? 0.12 : 1)
      cam.position.addScaledVector(_right, p.sx * reach).addScaledVector(_up, p.sy * reach * 0.45)
    }
    cam.lookAt(eased.target)
    const shake = rooftopShake(t, state.clock.elapsedTime, reduced, _shake)
    if (shake.pitch || shake.yaw) {
      cam.rotateX(shake.pitch)
      cam.rotateY(shake.yaw)
    }
    // Lens shifts (positions unchanged): the penthouse puts the MD on the left of a wide screen; on narrower
    // screens the floors ride high in the frame, above the bottom sheet.
    const k = THREE.MathUtils.smoothstep(t, 0.825, 0.855)
    const wide = aspect >= 1.5
    const offX = wide ? size.width * 0.27 * k : 0
    const offY = wide ? 0 : size.height * (sample.onRail ? 0.24 : 0)
    const shifted = offX !== 0 || offY !== 0
    if (shifted) {
      cam.setViewOffset(size.width, size.height, offX, offY, size.width, size.height)
    } else if (cam.view?.enabled) {
      cam.clearViewOffset()
    }
    if (Math.abs(cam.fov - sample.fov) > 0.01 || shifted) {
      cam.fov = sample.fov
      cam.updateProjectionMatrix()
    }
    towerLive.cabinSpeed = d > 0 ? Math.abs(eased.cabinY - towerLive.cabinY) / d : 0
    towerLive.cabinY = eased.cabinY
    towerLive.camY = cam.position.y
  })
  return null
}

/**
 * The cursor (mouse only: on touch screens a drag is a scroll) and a click or tap on a Vale: a ray from the
 * camera; on a hit, the Midas touch spreads from that point and a crystal note plays (when the sound is on).
 * Never steals an event from the interface: clicks on buttons, links, fields and glass cards are left alone.
 */
// meshes with a bounds tree (the Vales, ValeFigure) are tested through it; the others as before
THREE.Mesh.prototype.raycast = acceleratedRaycast

function PointerInput() {
  const { camera, gl } = useThree()
  useEffect(() => {
    const ray = new THREE.Raycaster() as THREE.Raycaster & { firstHitOnly?: boolean }
    ray.firstHitOnly = true
    const hits: THREE.Intersection[] = []
    const valeAt = () => {
      ray.setFromCamera(ndc, camera)
      hits.length = 0
      for (const o of valeTargets) if (o.visible) ray.intersectObject(o, true, hits)
      hits.sort((a, b) => a.distance - b.distance)
      return hits[0]
    }
    const ndc = new THREE.Vector2()
    const toNdc = (e: PointerEvent | MouseEvent) => {
      const r = gl.domElement.getBoundingClientRect()
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
      return ndc
    }
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return
      toNdc(e)
      towerPointer.x = THREE.MathUtils.clamp(ndc.x, -1, 1)
      towerPointer.y = THREE.MathUtils.clamp(ndc.y, -1, 1)
      towerPointer.has = true
      // a Vale under the cursor answers a click (the Midas touch): the cursor says so. One ray per 40 ms at most.
      const now = performance.now()
      if (now - lastHover > 40) {
        lastHover = now
        const over = !(e.target as Element | null)?.closest?.('button, a, .glass, .tw-floor, .tw-ph, .tw-nav') && Boolean(valeAt())
        if (over !== hovering) {
          hovering = over
          document.documentElement.classList.toggle('tw-over-vale', over)
        }
      }
    }
    let lastHover = 0
    let hovering = false
    const leave = () => {
      towerPointer.has = false
    }
    const click = (e: MouseEvent) => {
      const el = e.target as Element | null
      if (el?.closest('button, a, input, select, textarea, label, [role="button"], .glass, .tw-floor, .tw-ph, .tw-nav')) return
      toNdc(e)
      const hit = valeAt()
      if (hit) touchVale(hit.point)
    }
    addEventListener('pointermove', move, { passive: true })
    document.documentElement.addEventListener('pointerleave', leave)
    addEventListener('click', click)
    return () => {
      removeEventListener('pointermove', move)
      document.documentElement.removeEventListener('pointerleave', leave)
      removeEventListener('click', click)
      towerPointer.has = false
      document.documentElement.classList.remove('tw-over-vale')
    }
  }, [camera, gl])
  return null
}

/** The sky dome rides with the camera: at KF1 (1.6 km out) its far side would otherwise pass the 6 km far plane. */
function Sky() {
  const geo = useMemo(createSkyGeometry, [])
  const mat = useMemo(() => createSkyMaterial(readGoldenPalette()), [])
  const dome = useRef<THREE.Mesh>(null)
  useEffect(() => () => {
    geo.dispose()
    mat.dispose()
  }, [geo, mat])
  useFrame(({ camera }) => {
    dome.current?.position.copy(camera.position)
  })
  return <mesh ref={dome} name="sky" geometry={geo} material={mat} renderOrder={-1} frustumCulled={false} />
}

// the scene's chunk loads during the preloader: start fetching the models at once
preloadVales()
preloadTower()

type Roof = { x: number; z: number; y: number; w: number; d: number; q: THREE.Quaternion; tall: boolean }

/**
 * Stepped crowns: on most towers over 140 m, a narrower tier on the roof, so the skyline is not all boxes. Also
 * returns every building's top roof (after its tiers), for the roof kit.
 */
function tiersOf(families: Float32Array[]) {
  const out: number[] = []
  const roofs: Roof[] = []
  const m = new THREE.Matrix4()
  const p = new THREE.Vector3()
  const q = new THREE.Quaternion()
  const sc = new THREE.Vector3()
  let seed = 41
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  for (const arr of families) {
    for (let i = 0; i < arr.length; i += 16) {
      m.fromArray(arr, i).decompose(p, q, sc)
      const roof: Roof = { x: p.x, z: p.z, y: sc.y, w: sc.x, d: sc.z, q: q.clone(), tall: sc.y > 200 }
      roofs.push(roof)
      if (sc.y < 140 || rnd() > 0.65) continue
      const k = 0.55 + rnd() * 0.25
      const h = sc.y * (0.08 + rnd() * 0.14)
      m.compose(p.setY(sc.y), q, sc.set(sc.x * k, h, sc.z * k)).toArray(out, out.length)
      roof.y += h
      roof.w = sc.x
      roof.d = sc.z
      // a third, slimmer tier on a third of them: the setback crowns of the older towers
      if (rnd() < 0.33) {
        const y2 = roof.y // the first tier's top (sc now holds the tier's own size)
        m.compose(p.setY(y2), q, sc.set(sc.x * 0.6, h * 0.7, sc.z * 0.6)).toArray(out, out.length)
        roof.y += h * 0.7
        roof.w = sc.x
        roof.d = sc.z
      }
    }
  }
  return { tiers: new Float32Array(out), roofs }
}

/**
 * The roof kit, on every building over 40 m: a parapet (four low walls), one or two plant rooms or cooling
 * blocks, and on a third of the towers over 200 m a thin mast with its aviation light (returned apart, as
 * points). Deterministic; no monument, nothing recognisable.
 */
function roofKitOf(roofs: Roof[]) {
  const out: number[] = []
  const lights: number[] = []
  const phases: number[] = []
  const m = new THREE.Matrix4()
  const p = new THREE.Vector3()
  const o = new THREE.Vector3()
  const sc = new THREE.Vector3()
  let seed = 977
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const box = (r: Roof, ox: number, oz: number, y: number, sx: number, sy: number, sz: number) => {
    o.set(ox, 0, oz).applyQuaternion(r.q)
    m.compose(p.set(r.x + o.x, y, r.z + o.z), r.q, sc.set(sx, sy, sz)).toArray(out, out.length)
  }
  for (const r of roofs) {
    if (r.y < 40) continue
    const ph = 1.1
    box(r, 0, r.d / 2 - 0.2, r.y, r.w, ph, 0.4)
    box(r, 0, -r.d / 2 + 0.2, r.y, r.w, ph, 0.4)
    box(r, r.w / 2 - 0.2, 0, r.y, 0.4, ph, r.d)
    box(r, -r.w / 2 + 0.2, 0, r.y, 0.4, ph, r.d)
    const n = 1 + (rnd() < 0.5 ? 1 : 0)
    for (let k = 0; k < n; k++) {
      const w = r.w * (0.2 + rnd() * 0.25)
      const d = r.d * (0.2 + rnd() * 0.25)
      box(r, (rnd() - 0.5) * (r.w - w - 2), (rnd() - 0.5) * (r.d - d - 2), r.y, w, 2.5 + rnd() * 4, d)
    }
    if (r.tall && rnd() < 0.35) {
      const mh = 14 + rnd() * 26
      const ox = (rnd() - 0.5) * r.w * 0.4
      const oz = (rnd() - 0.5) * r.d * 0.4
      box(r, ox, oz, r.y, 0.7, mh, 0.7)
      o.set(ox, 0, oz).applyQuaternion(r.q)
      lights.push(r.x + o.x, r.y + mh + 0.4, r.z + o.z)
      phases.push(rnd())
    }
  }
  return { kit: new Float32Array(out), lights: new Float32Array(lights), phases: new Float32Array(phases) }
}

function City() {
  const mat = useMemo(() => createBuildingMaterial(readGoldenPalette(), readCityPalette()), [])
  const geo = useMemo(createBuildingGeometry, [])
  const layout = useMemo(() => {
    const city = buildCity()
    const bank = buildFarBank()
    const { tiers, roofs } = tiersOf([...FAMILIES.map((f) => city[f.id]), ...bank])
    const { kit, lights, phases } = roofKitOf(roofs)
    return {
      boxes: [
        ...FAMILIES.map((f) => ({ key: f.id, matrices: city[f.id], count: f.count })),
        ...bank.map((m, k) => ({ key: BANK[k]!.id, matrices: m, count: BANK[k]!.count })),
        { key: 'tiers', matrices: tiers, count: tiers.length / 16 },
      ],
      kit,
      lights,
      phases,
    }
  }, [])
  const kitMat = useMemo(() => createRoofKitMaterial(readGoldenPalette(), readCityPalette()), [])
  const gl = useThree((s) => s.gl)
  const beaconMat = useMemo(() => createBeaconMaterial(readTokenColor('--beacon'), gl.getPixelRatio()), [gl])
  const beaconGeo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(layout.lights, 3))
    g.setAttribute('aPhase', new THREE.BufferAttribute(layout.phases, 1))
    return g
  }, [layout])
  const kitRef = useRef<THREE.InstancedMesh>(null)
  const refs = useRef<(THREE.InstancedMesh | null)[]>([])
  useLayoutEffect(() => {
    layout.boxes.forEach((f, i) => {
      const m = refs.current[i]
      if (!m) return
      m.instanceMatrix.array.set(f.matrices)
      m.instanceMatrix.needsUpdate = true
      m.computeBoundingSphere()
    })
    const k = kitRef.current
    if (k) {
      k.instanceMatrix.array.set(layout.kit)
      k.instanceMatrix.needsUpdate = true
      k.computeBoundingSphere()
    }
  }, [layout])
  useEffect(() => () => {
    geo.dispose()
    mat.dispose()
    kitMat.dispose()
    beaconMat.dispose()
    beaconGeo.dispose()
  }, [geo, mat, kitMat, beaconMat, beaconGeo])
  useFrame((state) => {
    mat.uniforms.uTime!.value = state.clock.elapsedTime
    beaconMat.uniforms.uTime!.value = state.clock.elapsedTime
  })
  return (
    <group>
      {layout.boxes.map((f, i) => (
        <instancedMesh key={f.key} ref={(m) => { refs.current[i] = m }} args={[geo, mat, f.count]} />
      ))}
      <instancedMesh ref={kitRef} args={[geo, kitMat, layout.kit.length / 16]} />
      <points geometry={beaconGeo} material={beaconMat} frustumCulled={false} />
    </group>
  )
}

/** Ground both sides of the river, and the river itself: an analytic water shader (no reflection pass). */
function Ground() {
  const ground = useMemo(() => readTokenColor('--steel-800'), [])
  const water = useMemo(() => createWaterMaterial(readGoldenPalette(), readTokenColor('--glass-tower'), readTokenColor('--window-1')), [])
  const traffic = useMemo(() => createTrafficMaterial(readGoldenPalette(), readTokenColor('--window-1'), readTokenColor('--beacon')), [])
  useEffect(() => () => {
    water.dispose()
    traffic.dispose()
  }, [water, traffic])
  useFrame((state) => {
    water.uniforms.uTime!.value = state.clock.elapsedTime
    traffic.uniforms.uTime!.value = state.clock.elapsedTime
  })
  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position={[0, -0.05, -550]}>
        <planeGeometry args={[3400, 2300]} />
        <meshStandardMaterial color={ground} roughness={0.95} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position={[0, -0.05, 2600]}>
        <planeGeometry args={[7000, 2400]} />
        <meshStandardMaterial color={ground} roughness={0.95} />
      </mesh>
      {/* the avenues' traffic, 2 cm over the street, under the buildings (depth-tested, additive) */}
      <mesh rotation-x={-Math.PI / 2} position={[0, 0.02, -550]} material={traffic} renderOrder={1}>
        <planeGeometry args={[3000, 2000]} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position={[0, 0, 1000]} material={water}>
        <planeGeometry args={[7000, 800]} />
      </mesh>
    </group>
  )
}

/**
 * Golden hour, from the first frame to the last: a warm grazing sun from the south-west (--sun-key, 2.4), a
 * hemisphere fill (sky --window-2 over --hemi-ground, 1.1), and the haze three's own materials fog into.
 * The light never changes with the scroll, so no shot ever drops into night.
 */
/** Between the rooftop trio (x −9 … −5, y 570) and the penthouse MD (3, 580): the sun's shadow map covers both. */
const SHADOW_AT = new THREE.Vector3(-3, 575, 20.7)
/** One shadow map, never re-rendered on its own (the warm-up draws it once). Stable: R3F re-applies it on change. */
const SHADOWS = { enabled: true, type: THREE.PCFShadowMap, autoUpdate: false } as const

function Lights() {
  const { scene } = useThree()
  const palette = useMemo(readGoldenPalette, [])
  const sun = useRef<THREE.DirectionalLight>(null)
  useEffect(() => {
    scene.fog = new THREE.FogExp2(hazeColor(palette), FOG_DENSITY)
    return () => {
      scene.fog = null
    }
  }, [scene, palette])
  // The sun is a direction (SUN_DIR, 7° above the south-west horizon): a directional light lights everything the
  // same wherever it stands, so it stands still, aimed at the crown. There it casts the Vales' real shadows on
  // the terrace and the penthouse floor: a 2048² map, 2.4 cm a texel over the crown, rendered ONCE (in the
  // warm-up, every figure shown), since neither the sun nor the figures' stance move (autoUpdate off).
  useLayoutEffect(() => {
    const s = sun.current
    if (!s) return
    s.target.position.copy(SHADOW_AT)
    s.position.copy(SHADOW_AT).addScaledVector(SUN_DIR, 60)
    s.target.updateMatrixWorld()
    s.updateMatrixWorld()
    const cam = s.shadow.camera as THREE.OrthographicCamera
    cam.left = -12
    cam.right = 12
    cam.top = 10
    cam.bottom = -10
    cam.near = 20
    cam.far = 100
    cam.updateProjectionMatrix()
    s.shadow.mapSize.set(2048, 2048)
    s.shadow.bias = -0.0005
    s.shadow.normalBias = 0.02
    s.shadow.radius = 3 // soft PCF edges (PCFSoftShadowMap was removed from three in r186: PCF with a radius)
    s.shadow.autoUpdate = false
    s.shadow.needsUpdate = true
  }, [])
  return (
    <>
      <hemisphereLight args={[palette.hemiSky, palette.ground, LIGHT.hemi]} />
      <directionalLight ref={sun} color={palette.sun} intensity={LIGHT.sun} castShadow />
    </>
  )
}

/**
 * What the Vales' chrome reflects: a real sunset HDRI (Poly Haven, CC0) with studio strips over it (two cool
 * verticals carving the silhouette, a warm one on the sun's side), at the golden hour's 1.35.
 */
function ValeLight() {
  const ice = useMemo(() => readTokenColor('--prism-ice'), [])
  const sun = useMemo(() => readTokenColor('--sun-key'), [])
  const { scene } = useThree()
  useEffect(() => {
    scene.environmentIntensity = LIGHT.env
    return () => {
      scene.environmentIntensity = 1
    }
  }, [scene])
  return (
    <Environment files="/hdri/nyc-sunset.hdr" resolution={256} frames={1}>
      <Lightformer form="rect" intensity={1.2} position={[-4, 1, 2]} rotation-y={Math.PI / 2.5} scale={[1, 6, 1]} />
      <Lightformer form="rect" intensity={1.6} position={[4, 1, 2]} rotation-y={-Math.PI / 2.5} scale={[1, 6, 1]} />
      <Lightformer form="rect" intensity={2.4} color={sun} position={[-3, 0.6, 4]} rotation-y={-Math.PI / 5} scale={[2.5, 2, 1]} />
      <Lightformer form="rect" intensity={1.8} color={ice} position={[0, 2, -5]} scale={[1.2, 6, 1]} />
    </Environment>
  )
}

/**
 * The tower's reflections: a 256 px cube of the golden-hour world (sky, the whole city, the river), rendered once
 * from just south of the crown with the tower itself hidden. The glass facades, the polished terrace and the
 * railing's chrome mirror the real skyline (as Hudson Yards' glass does), not only the sky. Nothing in it moves,
 * so it renders once, in the warm-up frames.
 */
function TowerWithSky({ reduced, lowPower }: { reduced: boolean; lowPower: boolean }) {
  const { gl, scene } = useThree()
  const rt = useMemo(() => new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType }), [])
  const cube = useMemo(() => {
    const c = new THREE.CubeCamera(1, 6000, rt)
    c.position.set(0, 560, 80)
    return c
  }, [rt])
  const tower = useRef<THREE.Group>(null)
  useEffect(() => () => {
    try {
      rt.dispose()
    } catch {
      /* the Canvas may have torn the renderer down first */
    }
  }, [rt])
  const done = useRef(false)
  useFrame(() => {
    const g = tower.current
    if (done.current || !g) return
    done.current = true
    g.visible = false
    cube.update(gl, scene)
    g.visible = true
    rt.texture.needsPMREMUpdate = true
  })
  return (
    <group ref={tower}>
      <TowerModel envMap={rt.texture} lowPower={lowPower} />
      <Near><TowerVales reduced={reduced} /></Near>
    </group>
  )
}

/**
 * Warm-up, under the preloader, so that the first stroke of a trackpad never waits on the GPU:
 *  - every shader of the whole climb compiled in the variant the frame really uses. The composer draws the scene
 *    into its own buffer (linear output, no tone mapping): compiling for the screen built variants never drawn,
 *    and the real ones compiled the first time each Vale or room came into view, mid-scroll;
 *  - every geometry uploaded and every texture sent to the GPU: one draw of everything (nothing hidden, nothing
 *    culled) into a 64 × 64 target. three.js uploads a mesh's buffers on its first draw only;
 *  - then three frames rendered before the preloader goes.
 * At t = 0, <Near> and the Vales' scroll ranges hide most of the tower: all of it is shown for the warm-up (the
 * frame loop puts each object's own visibility back before the next draw).
 */
function Ready({ onReady, capture }: { onReady: () => void; capture: boolean }) {
  const { gl, scene, camera } = useThree()
  const frames = useRef(-1)
  const settle = capture ? 8 : 3
  useEffect(() => {
    let alive = true
    const hidden: THREE.Object3D[] = []
    const culled: THREE.Object3D[] = []
    const textures = new Set<THREE.Texture>()
    scene.traverse((o) => {
      if (!o.visible) {
        hidden.push(o)
        o.visible = true
      }
      if (o.frustumCulled) {
        culled.push(o)
        o.frustumCulled = false
      }
      const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
      for (const m of Array.isArray(mat) ? mat : mat ? [mat] : []) {
        for (const v of Object.values(m)) {
          const tex = v as THREE.Texture | null
          if (tex?.isTexture && tex.image && !(tex as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture) textures.add(tex)
        }
      }
    })
    for (const tex of textures) gl.initTexture(tex)
    const target = new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType })
    const previous = gl.getRenderTarget()
    let compiled: Promise<unknown> = Promise.resolve()
    try {
      gl.setRenderTarget(target)
      compiled = gl.compileAsync(scene, camera)
      // the sun's one shadow map, drawn now that every figure is shown (Lights). Both flags: a frame drawn before
      // the figures had loaded already spent the light's own
      gl.shadowMap.needsUpdate = true
      scene.traverse((o) => {
        const l = o as THREE.DirectionalLight
        if (l.isDirectionalLight && l.castShadow) l.shadow.needsUpdate = true
      })
      gl.render(scene, camera)
    } catch {
      /* best effort: the first frames compile what is left */
    } finally {
      gl.setRenderTarget(previous)
      for (const o of hidden) o.visible = false
      for (const o of culled) o.frustumCulled = true
      target.dispose()
    }
    compiled.catch(() => undefined).then(() => {
      if (alive) frames.current = 0
    })
    return () => {
      alive = false
    }
  }, [gl, scene, camera])
  useFrame(() => {
    if (frames.current < 0 || frames.current > settle) return
    frames.current += 1
    if (frames.current === settle) {
      onReady()
      if (capture) window.__towerReady = true
    }
  })
  return null
}

/**
 * Live mode: the canvas has no requestAnimationFrame loop of its own. The page's GSAP ticker renders it right
 * after Lenis, ScrollTrigger and t's damp have moved towerState.t (towerFrame, in towerLive.ts): the image and the scroll
 * always belong to the same frame.
 */
function SharedClock({ active }: { active: boolean }) {
  const get = useThree((st) => st.get)
  useEffect(() => {
    if (!active) return undefined
    // this canvas's root only (true: with its global before/after effects)
    const render = (seconds: number) => advance(seconds, true, get())
    towerFrame.render = render
    return () => {
      if (towerFrame.render === render) towerFrame.render = null
    }
  }, [active, get])
  return null
}

/** Renders only while the tab is visible and the canvas is on screen. */
function useActive(el: React.RefObject<HTMLElement | null>) {
  const [visible, setVisible] = useState(true)
  const [onScreen, setOnScreen] = useState(true)
  useEffect(() => {
    const v = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', v)
    const io = el.current ? new IntersectionObserver(([e]) => setOnScreen(Boolean(e?.isIntersecting))) : null
    if (el.current) io?.observe(el.current)
    return () => {
      document.removeEventListener('visibilitychange', v)
      io?.disconnect()
    }
  }, [el])
  return visible && onScreen
}

type Props = {
  mode: SceneMode
  /** Watch the frame rate and degrade (off for QA jumps: a software renderer would always decline). */
  monitor?: boolean
  lowPower: boolean
  reduced: boolean
  onReady?: () => void
  /** The performance floor was hit twice: the page switches to its posters. */
  onPoster?: () => void
  onStats?: (s: { calls: number; triangles: number }) => void
}

/** QA builds only: counts rendered frames, so the scroll tests can tell a frozen canvas from a live one. */
function FrameCount() {
  useFrame(() => {
    window.__towerFrames = (window.__towerFrames ?? 0) + 1
  })
  return null
}

function Stats({ onStats }: { onStats: NonNullable<Props['onStats']> }) {
  const { gl } = useThree()
  const n = useRef(0)
  // The composer renders several passes per frame and each resets gl.info: count the whole frame by hand.
  useEffect(() => {
    gl.info.autoReset = false
    return () => {
      gl.info.autoReset = true
    }
  }, [gl])
  useFrame(() => {
    if (++n.current % 20 === 0) onStats({ calls: gl.info.render.calls, triangles: gl.info.render.triangles })
    gl.info.reset()
  }, -1)
  return null
}

/**
 * Frame-rate guard (live mode only): a second at < 40 fps three times running steps down (DPR 1, then bloom off);
 * at the floor, five seconds running under 20 fps hand over to the posters. Ignores the first seconds and hidden tabs.
 */
function FpsGuard({ onLevel, onPoster }: { onLevel: (l: number) => void; onPoster?: () => void }) {
  const st = useRef({ frames: 0, since: 0, slow: 0, crawl: 0, level: 0, warm: 3 })
  useFrame((state) => {
    const s = st.current
    const now = state.clock.elapsedTime
    if (s.since === 0) s.since = now
    s.frames += 1
    const span = now - s.since
    if (span < 1) return
    const fps = s.frames / span
    s.frames = 0
    s.since = now
    if (span > 1.5 || s.warm > 0) {
      s.warm = Math.max(0, s.warm - 1)
      return
    }
    s.slow = fps < 40 ? s.slow + 1 : 0
    s.crawl = fps < 20 ? s.crawl + 1 : 0
    if (s.level < 2 && s.slow >= 3) {
      s.level += 1
      s.slow = 0
      s.warm = 2
      onLevel(s.level)
    } else if (s.level >= 2 && s.crawl >= 5) {
      s.crawl = 0
      onPoster?.()
    }
  })
  return null
}

/**
 * The landing's one canvas: sky, procedural city and far bank, the analytic river, the Vantaris Tower, the
 * Vales and one light bloom. Degrades in order: DPR 1 → bloom → posters (only under 20 fps, sustained).
 */
function TowerScene({ mode, monitor = true, lowPower, reduced, onReady, onPoster, onStats }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const active = useActive(wrap)
  const capture = mode === 'capture'
  // live: driven by the page's ticker (SharedClock); dev and capture keep R3F's own loop
  const shared = mode === 'live'
  const [level, setLevel] = useState(0)
  const dprMax = lowPower ? 1.25 : Math.min(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, 1.5)
  // degrade steps that don't hitch: DPR first (the biggest fill-rate saving, one resize), then the bloom only
  // (the composer and its tone mapping stay: removing them moved tone mapping into every material, and the whole
  // scene recompiled mid-scroll)
  const dpr = level >= 1 ? 1 : dprMax
  const bloom = level < 2
  return (
    <div ref={wrap} className="tw-canvas" aria-hidden="true">
      <Canvas
        dpr={dpr}
        frameloop={shared || !(active || capture) ? 'never' : 'always'}
        // No logarithmic depth buffer: it writes gl_FragDepth in every shader, which turns off the GPU's early depth
        // test, so every city fragment hidden behind the tower still ran its full interior-mapping shader (46 ms a
        // frame on an M3 at the trading floors, 16.7 ms without). A standard 24-bit buffer holds 0.5 m → 6 km here:
        // the city is separate boxes, nothing coplanar at a distance (checked at every act).
        // The composer does the antialiasing (MSAA), the default framebuffer none.
        gl={{ antialias: false, logarithmicDepthBuffer: false, powerPreference: 'high-performance', preserveDrawingBuffer: capture }}
        camera={{ fov: 54, near: 0.5, far: 6000, position: [0, 180, 1600] }}
        shadows={SHADOWS}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping
          gl.outputColorSpace = THREE.SRGBColorSpace
        }}
      >
        {shared && <SharedClock active={active} />}
        {mode === 'live' && monitor && <FpsGuard onLevel={setLevel} onPoster={onPoster} />}
        {mode !== 'capture' && <PointerInput />}
        <CameraDriver reduced={reduced || capture} snap={capture} />
        <Sky />
        <City />
        <Ground />
        <Lights />
        <Suspense fallback={null}>
          <ValeLight />
          <TowerWithSky reduced={reduced || capture} lowPower={lowPower} />
          {/* one light bloom; the tone mapping merges into the same pass (without it the composer's output is linear) */}
          <EffectComposer multisampling={lowPower ? 0 : 4}>
            {/* no screen-space AO: n8ao (half resolution, "performance") cost a frame in five on a Retina MacBook
                (scripts/check-trackpad.mjs: 304 frames over 32 ms). Contact shadows and the soft shadow map ground
                the figures instead */}
            {bloom && <Bloom luminanceThreshold={1.15} intensity={0.7} mipmapBlur radius={0.65} />}
            <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
          </EffectComposer>
          <Ready onReady={() => onReady?.()} capture={capture} />
        </Suspense>
        {onStats && <Stats onStats={onStats} />}
        {(import.meta.env.DEV || import.meta.env.VITE_DEV_ROUTES === '1') && <FrameCount />}
      </Canvas>
    </div>
  )
}

/** Memoised: the page re-renders when an act changes; the canvas (and its whole R3F tree) must not. */
export default memo(TowerScene)
