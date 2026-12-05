import { memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { advance, Canvas, useFrame, useThree } from '@react-three/fiber'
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

function CameraDriver({ reduced }: { reduced: boolean }) {
  const { camera, size } = useThree()
  const sample = useMemo<CameraSample>(() => ({ pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 50, onRail: false, cabinY: 0 }), [])
  // the camera's pose IS the sample: 1:1 with the scroll (Lenis already smooths it), nothing trails behind
  const eased = sample
  useFrame((state, dt) => {
    const cam = camera as THREE.PerspectiveCamera
    const t = towerState.t
    const aspect = size.width / Math.max(1, size.height)
    sampleCamera(t, towerState.crash, aspect, sample)
    const d = Math.min(dt, 0.1)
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
    const shake = rooftopShake(t, state.clock.elapsedTime, reduced, _shake)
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
    // the cabin stays locked to the camera (it rides level with it on the rail): damping one and not the other
    // would slide the cabin through the frame on the fast runs between floors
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
 * after Lenis and ScrollTrigger have moved towerState.t (towerFrame, in towerLive.ts): the image and the scroll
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
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping
          gl.outputColorSpace = THREE.SRGBColorSpace
          // nothing casts a shadow (the Vales stand on baked contact shadows): never re-render a shadow map
          gl.shadowMap.enabled = false
          gl.shadowMap.autoUpdate = false
        }}
      >
        {shared && <SharedClock active={active} />}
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
          {/* one light bloom; the tone mapping merges into the same pass (without it the composer's output is linear) */}
          <EffectComposer multisampling={lowPower ? 0 : 4}>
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
