import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Environment, Lightformer } from '@react-three/drei'
import { Bloom, EffectComposer, ToneMapping } from '@react-three/postprocessing'
import { ToneMappingMode } from 'postprocessing'
import * as THREE from 'three'
import {
  createBuildingGeometry, createBuildingMaterial, createSkyGeometry, createSkyMaterial, createWaterMaterial,
  hazeColor, LIGHT, readCityPalette, readGoldenPalette, readTokenColor, SUN_DIR,
} from './cityMaterials'
import { BANK, buildCity, buildFarBank, FAMILIES } from './cityLayout'
import { parallaxReach, rooftopShake, sampleCamera, type CameraSample } from './towerCamera'
import { towerState } from './towerTimeline'
import { preloadVales } from './ValeFigure'
import { preloadTower } from './TowerModel'
import { towerLive, towerPointer, valeTargets } from './towerLive'
import TowerModel, { Near } from './TowerModel'
import TowerVales, { touchVale } from './TowerVales'

export type SceneMode = 'live' | 'dev' | 'capture'

const FOG_DENSITY = 0.00045

/** Camera inertia (1/s): on top of the scroll scrub it rounds off a wheel's steps, without a visible lag. */
const CAM_DAMP = 14
/** Pointer smoothing (1/s): the parallax and the Vales' gaze settle in about a third of a second. */
const POINTER_DAMP = 4.5

const _right = new THREE.Vector3()
const _up = new THREE.Vector3()
const _dir = new THREE.Vector3()
const UP = new THREE.Vector3(0, 1, 0)

function CameraDriver({ reduced }: { reduced: boolean }) {
  const { camera, size } = useThree()
  const sample = useMemo<CameraSample>(() => ({ pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 50, onRail: false, cabinY: 0 }), [])
  const eased = useMemo(() => ({ pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 50, cabinY: 0 }), [])
  const first = useRef(true)
  useFrame((state, dt) => {
    const cam = camera as THREE.PerspectiveCamera
    const t = towerState.t
    const aspect = size.width / Math.max(1, size.height)
    sampleCamera(t, towerState.crash, aspect, sample)
    const d = Math.min(dt, 0.1)
    if (reduced || first.current) {
      eased.pos.copy(sample.pos)
      eased.target.copy(sample.target)
      eased.fov = sample.fov
      eased.cabinY = sample.cabinY
      first.current = false
    } else {
      const e = (a: number, b: number) => THREE.MathUtils.damp(a, b, CAM_DAMP, d)
      eased.pos.set(e(eased.pos.x, sample.pos.x), e(eased.pos.y, sample.pos.y), e(eased.pos.z, sample.pos.z))
      eased.target.set(e(eased.target.x, sample.target.x), e(eased.target.y, sample.target.y), e(eased.target.z, sample.target.z))
      eased.fov = e(eased.fov, sample.fov)
      eased.cabinY = e(eased.cabinY, sample.cabinY)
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
      const reach = parallaxReach(dist)
      cam.position.addScaledVector(_right, p.sx * reach).addScaledVector(_up, p.sy * reach * 0.45)
    }
    cam.lookAt(eased.target)
    const shake = rooftopShake(t, state.clock.elapsedTime, reduced)
    if (shake.pitch || shake.yaw) {
      cam.rotateX(shake.pitch)
      cam.rotateY(shake.yaw)
    }
    // Lens shifts (positions unchanged): the penthouse puts the MD on the left of a wide screen; on narrower
    // screens the floors ride high in the frame, above the bottom sheet.
    const k = THREE.MathUtils.smoothstep(t, 0.83, 0.86)
    const wide = aspect >= 1.5
    const offX = wide ? size.width * 0.27 * k : 0
    const offY = wide ? 0 : size.height * (sample.onRail ? 0.24 : 0)
    const shifted = offX !== 0 || offY !== 0
    if (shifted) {
      cam.setViewOffset(size.width, size.height, offX, offY, size.width, size.height)
    } else if (cam.view?.enabled) {
      cam.clearViewOffset()
    }
    if (Math.abs(cam.fov - eased.fov) > 0.01 || shifted) {
      cam.fov = eased.fov
      cam.updateProjectionMatrix()
    }
    towerLive.cabinSpeed = dt > 0 ? Math.abs(eased.cabinY - towerLive.cabinY) / dt : 0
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
function PointerInput() {
  const { camera, gl } = useThree()
  useEffect(() => {
    const ray = new THREE.Raycaster()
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
    }
    const leave = () => {
      towerPointer.has = false
    }
    const click = (e: MouseEvent) => {
      const el = e.target as Element | null
      if (el?.closest('button, a, input, select, textarea, label, [role="button"], .glass, .tw-floor, .tw-ph, .tw-nav')) return
      ray.setFromCamera(toNdc(e), camera)
      const hit = ray.intersectObjects([...valeTargets].filter((o) => o.visible), true)[0]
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

/** Stepped crowns: on most towers over 140 m, a narrower tier on the roof, so the skyline is not all boxes. */
function tiersOf(families: Float32Array[]) {
  const out: number[] = []
  const m = new THREE.Matrix4()
  const p = new THREE.Vector3()
  const q = new THREE.Quaternion()
  const sc = new THREE.Vector3()
  let seed = 41
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  for (const arr of families) {
    for (let i = 0; i < arr.length; i += 16) {
      m.fromArray(arr, i).decompose(p, q, sc)
      if (sc.y < 140 || rnd() > 0.65) continue
      const k = 0.55 + rnd() * 0.25
      const h = sc.y * (0.08 + rnd() * 0.14)
      m.compose(p.setY(sc.y), q, sc.set(sc.x * k, h, sc.z * k)).toArray(out, out.length)
      // a third, slimmer tier on a third of them: the setback crowns of the older towers
      if (rnd() < 0.33) {
        const y2 = sc.y + h
        m.compose(p.setY(y2), q, sc.set(sc.x * 0.6, h * 0.7, sc.z * 0.6)).toArray(out, out.length)
      }
    }
  }
  return new Float32Array(out)
}

function City() {
  const mat = useMemo(() => createBuildingMaterial(readGoldenPalette(), readCityPalette()), [])
  const geo = useMemo(createBuildingGeometry, [])
  const layout = useMemo(() => {
    const city = buildCity()
    const bank = buildFarBank()
    const tiers = tiersOf([...FAMILIES.map((f) => city[f.id]), ...bank])
    return [
      ...FAMILIES.map((f) => ({ key: f.id, matrices: city[f.id], count: f.count })),
      ...bank.map((m, k) => ({ key: BANK[k]!.id, matrices: m, count: BANK[k]!.count })),
      { key: 'tiers', matrices: tiers, count: tiers.length / 16 },
    ]
  }, [])
  const refs = useRef<(THREE.InstancedMesh | null)[]>([])
  useLayoutEffect(() => {
    layout.forEach((f, i) => {
      const m = refs.current[i]
      if (!m) return
      m.instanceMatrix.array.set(f.matrices)
      m.instanceMatrix.needsUpdate = true
      m.computeBoundingSphere()
    })
  }, [layout])
  useEffect(() => () => {
    geo.dispose()
    mat.dispose()
  }, [geo, mat])
  useFrame((state) => {
    mat.uniforms.uTime!.value = state.clock.elapsedTime
  })
  return (
    <group>
      {layout.map((f, i) => (
        <instancedMesh key={f.key} ref={(m) => { refs.current[i] = m }} args={[geo, mat, f.count]} />
      ))}
    </group>
  )
}

/** Ground both sides of the river, and the river itself: an analytic water shader (no reflection pass). */
function Ground() {
  const ground = useMemo(() => readTokenColor('--steel-800'), [])
  const water = useMemo(() => createWaterMaterial(readGoldenPalette(), readTokenColor('--glass-tower'), readTokenColor('--window-1')), [])
  useEffect(() => () => water.dispose(), [water])
  useFrame((state) => {
    water.uniforms.uTime!.value = state.clock.elapsedTime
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
  // the sun stays a direction: its light always comes from SUN_DIR, wherever the camera is
  useFrame(({ camera }) => {
    const s = sun.current
    if (!s) return
    s.position.copy(camera.position).addScaledVector(SUN_DIR, 1000)
    s.target.position.copy(camera.position)
    s.target.updateMatrixWorld()
  })
  return (
    <>
      <hemisphereLight args={[palette.hemiSky, palette.ground, LIGHT.hemi]} />
      <directionalLight ref={sun} color={palette.sun} intensity={LIGHT.sun} />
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
 * The tower's reflections: a 128 px cube of the sky dome alone (one mesh, not the city). The sky never changes,
 * so it renders once.
 */
function TowerWithSky({ reduced, lowPower }: { reduced: boolean; lowPower: boolean }) {
  const { gl } = useThree()
  const rt = useMemo(() => new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType }), [])
  const env = useMemo(() => {
    const scene = new THREE.Scene()
    const mat = createSkyMaterial(readGoldenPalette())
    scene.add(new THREE.Mesh(createSkyGeometry(), mat))
    return { scene, mat, cube: new THREE.CubeCamera(1, 6000, rt) }
  }, [rt])
  const done = useRef(false)
  useEffect(() => () => {
    env.mat.dispose()
    try {
      rt.dispose()
    } catch {
      /* the Canvas may have torn the renderer down first */
    }
  }, [env, rt])
  useFrame(() => {
    if (done.current) return
    done.current = true
    env.cube.update(gl, env.scene)
    rt.texture.needsPMREMUpdate = true
  })
  return (
    <group>
      <TowerModel envMap={rt.texture} lowPower={lowPower} />
      <Near><TowerVales reduced={reduced} /></Near>
    </group>
  )
}

/** Precompile every shader, then let three frames render before the preloader goes. */
function Ready({ onReady, capture }: { onReady: () => void; capture: boolean }) {
  const { gl, scene, camera } = useThree()
  const frames = useRef(-1)
  const settle = capture ? 8 : 3
  useEffect(() => {
    try {
      gl.compile(scene, camera)
    } catch {
      /* best effort: the first frames compile what is left */
    }
    frames.current = 0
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
 * Frame-rate guard (live mode only): a second at < 40 fps three times running steps down (bloom off, then DPR 1);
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
 * Vales and one light bloom. Degrades in order: bloom → DPR 1 → posters (only under 20 fps, sustained).
 */
export default function TowerScene({ mode, monitor = true, lowPower, reduced, onReady, onPoster, onStats }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const active = useActive(wrap)
  const capture = mode === 'capture'
  const [level, setLevel] = useState(0)
  const dprMax = lowPower ? 1.25 : Math.min(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, 1.5)
  const dpr = level >= 2 ? 1 : dprMax
  const bloom = level < 1
  return (
    <div ref={wrap} className="tw-canvas" aria-hidden="true">
      <Canvas
        dpr={dpr}
        frameloop={active || capture ? 'always' : 'never'}
        gl={{ antialias: !bloom, logarithmicDepthBuffer: true, powerPreference: 'high-performance', preserveDrawingBuffer: capture }}
        camera={{ fov: 54, near: 0.5, far: 6000, position: [0, 180, 1600] }}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping
          gl.outputColorSpace = THREE.SRGBColorSpace
        }}
      >
        {mode === 'live' && monitor && <FpsGuard onLevel={setLevel} onPoster={onPoster} />}
        {mode !== 'capture' && <PointerInput />}
        <CameraDriver reduced={reduced || capture} />
        <Sky />
        <City />
        <Ground />
        <Lights />
        <Suspense fallback={null}>
          <ValeLight />
          <TowerWithSky reduced={reduced || capture} lowPower={lowPower} />
          {bloom && (
            // one light bloom; the tone mapping merges into the same pass (without it the composer's output is linear)
            <EffectComposer multisampling={lowPower ? 0 : 4}>
              <Bloom luminanceThreshold={1.15} intensity={0.7} mipmapBlur radius={0.65} />
              <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
            </EffectComposer>
          )}
          <Ready onReady={() => onReady?.()} capture={capture} />
        </Suspense>
        {onStats && <Stats onStats={onStats} />}
        {(import.meta.env.DEV || import.meta.env.VITE_DEV_ROUTES === '1') && <FrameCount />}
      </Canvas>
    </div>
  )
}
