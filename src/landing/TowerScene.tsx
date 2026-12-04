import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Environment, Lightformer } from '@react-three/drei'
import { Bloom, EffectComposer, ToneMapping } from '@react-three/postprocessing'
import { ToneMappingMode } from 'postprocessing'
import * as THREE from 'three'
import {
  createBuildingGeometry, createBuildingMaterial, createSkyGeometry, createSkyMaterial, createWaterMaterial,
  readCityPalette, readSkyPalette, readSunColor, readTokenColor, skyAt, type SkyNow,
} from './cityMaterials'
import { BANK, buildCity, buildFarBank, FAMILIES } from './cityLayout'
import { cabinY, PENT_CUT_AT, rooftopShake, ROOF_CUT_AT, sampleCamera, type CameraSample } from './towerCamera'
import { CRASH_AT, towerState } from './towerTimeline'
import { preloadVales } from './ValeFigure'
import { preloadTower } from './TowerModel'
import { cutBus, towerLive } from './towerLive'
import TowerModel, { Near } from './TowerModel'
import TowerVales from './TowerVales'

export type SceneMode = 'live' | 'dev' | 'capture'

const FOG_DENSITY = 0.00045

/** Haze colour per sky state: sunset twilight → blue hour → the night's deep blue halo (FogExp2 and the city's
 *  shaders share it; at night it stays --sky-1, so far towers fade into blue, never into grey). */
function useFogColors() {
  return useMemo(() => [readTokenColor('--sky-sunset'), readTokenColor('--sky-1'), readTokenColor('--sky-1')], [])
}
function mix3(out: THREE.Color, c: THREE.Color[], s: number) {
  return s < 1 ? out.copy(c[0]!).lerp(c[1]!, s) : out.copy(c[1]!).lerp(c[2]!, Math.min(1, s - 1))
}

/** Camera inertia (1/s): on top of the scroll scrub, it rounds off wheel steps without visible lag. */
const CAM_DAMP = 9

function CameraDriver({ reduced }: { reduced: boolean }) {
  const { camera, size } = useThree()
  const sample = useMemo<CameraSample>(() => ({ pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 50, onRail: false }), [])
  const eased = useMemo(() => ({ pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 50 }), [])
  const last = useRef({ t: -1, crashed: false, cabin: 0 })
  useFrame((state, dt) => {
    const cam = camera as THREE.PerspectiveCamera
    const t = towerState.t
    const aspect = size.width / Math.max(1, size.height)
    sampleCamera(t, towerState.crash, aspect, sample)
    const l = last.current
    const crossed = (at: number) => (l.t < at) !== (t < at)
    const cut = l.t >= 0 && (crossed(ROOF_CUT_AT) || crossed(PENT_CUT_AT))
    // snap on a hard cut (easing across it would fly through the tower), on the first frame and in captures
    if (reduced || l.t < 0 || cut) {
      eased.pos.copy(sample.pos)
      eased.target.copy(sample.target)
      eased.fov = sample.fov
    } else {
      const d = Math.min(dt, 0.1)
      const e = (a: number, b: number) => THREE.MathUtils.damp(a, b, CAM_DAMP, d)
      eased.pos.set(e(eased.pos.x, sample.pos.x), e(eased.pos.y, sample.pos.y), e(eased.pos.z, sample.pos.z))
      eased.target.set(e(eased.target.x, sample.target.x), e(eased.target.y, sample.target.y), e(eased.target.z, sample.target.z))
      eased.fov = e(eased.fov, sample.fov)
    }
    sample.pos.copy(eased.pos)
    sample.target.copy(eased.target)
    sample.fov = eased.fov
    cam.position.copy(sample.pos)
    cam.lookAt(sample.target)
    const shake = rooftopShake(t, state.clock.elapsedTime, reduced)
    if (shake.pitch || shake.yaw) {
      cam.rotateX(shake.pitch)
      cam.rotateY(shake.yaw)
    }
    // Lens shifts (positions unchanged): act 7 puts the MD on the left of a wide screen; on narrower screens
    // the floors and the penthouse ride high in the frame, above the bottom sheet.
    const k = THREE.MathUtils.smoothstep(t, 0.81, 0.84)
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
    const y = cabinY(sample)
    towerLive.cabinSpeed = dt > 0 ? Math.abs(y - towerLive.cabinY) / dt : 0
    towerLive.cabinY = y
    towerLive.camY = cam.position.y
    if (cut) cutBus.emit()
    l.t = t
  })
  return null
}

/** The sky dome rides with the camera: at KF1 (1.6 km out) its far side would otherwise pass the 6 km far plane. */
function Sky() {
  const geo = useMemo(createSkyGeometry, [])
  const mat = useMemo(() => createSkyMaterial(readSkyPalette()), [])
  const dome = useRef<THREE.Mesh>(null)
  useEffect(() => () => {
    geo.dispose()
    mat.dispose()
  }, [geo, mat])
  useFrame(({ camera }) => {
    mat.uniforms.uSky!.value = towerState.sky
    dome.current?.position.copy(camera.position)
  })
  return <mesh ref={dome} name="sky" geometry={geo} material={mat} renderOrder={-1} frustumCulled={false} />
}

/** The sky's reflection colours right now, shared by the city and the river (one computation per frame). */
const skyNow: SkyNow = { zenith: new THREE.Color(), horizon: new THREE.Color(), sunAmt: 1 }
function SkyNowDriver() {
  const palette = useMemo(readSkyPalette, [])
  useFrame(() => {
    skyAt(palette, towerState.sky, skyNow)
  }, -3)
  return null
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
    }
  }
  return new Float32Array(out)
}

function City() {
  const palette = useMemo(readCityPalette, [])
  const mat = useMemo(() => createBuildingMaterial(palette, readSunColor()), [palette])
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
  const fog = useFogColors()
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
    const u = mat.uniforms
    u.uLit!.value = towerState.litWindows
    u.uTime!.value = state.clock.elapsedTime
    mix3(u.uFogColor!.value as THREE.Color, fog, towerState.sky)
    ;(u.uSkyZenith!.value as THREE.Color).copy(skyNow.zenith)
    ;(u.uSkyHorizon!.value as THREE.Color).copy(skyNow.horizon)
    u.uSunAmt!.value = skyNow.sunAmt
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
  const ground = useMemo(() => readTokenColor('--void-2'), [])
  const water = useMemo(
    () => createWaterMaterial(readTokenColor('--void'), readTokenColor('--glass-tower'), readTokenColor('--window-1'), readSunColor()),
    [],
  )
  const fog = useFogColors()
  useEffect(() => () => water.dispose(), [water])
  useFrame((state) => {
    const u = water.uniforms
    u.uTime!.value = state.clock.elapsedTime
    u.uLit!.value = towerState.litWindows
    mix3(u.uFogColor!.value as THREE.Color, fog, towerState.sky)
    ;(u.uSkyZenith!.value as THREE.Color).copy(skyNow.zenith)
    ;(u.uSkyHorizon!.value as THREE.Color).copy(skyNow.horizon)
    u.uSunAmt!.value = skyNow.sunAmt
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

function Lights() {
  const { scene } = useThree()
  const fog = useFogColors()
  const horizon = useMemo(() => [readSunColor(), readTokenColor('--sky-2'), readTokenColor('--void-2')], [])
  const ground = useMemo(() => readTokenColor('--void'), [])
  const sunColor = useMemo(readSunColor, [])
  const ice = useMemo(() => readTokenColor('--prism-ice'), [])
  const hemi = useRef<THREE.HemisphereLight>(null)
  const sun = useRef<THREE.DirectionalLight>(null)
  const rim = useRef<THREE.DirectionalLight>(null)
  useEffect(() => {
    scene.fog = new THREE.FogExp2(fog[0]!.clone(), FOG_DENSITY)
    return () => {
      scene.fog = null
    }
  }, [scene, fog])
  useFrame(() => {
    const s = towerState.sky
    if (scene.fog) mix3(scene.fog.color, fog, s)
    if (hemi.current) mix3(hemi.current.color, horizon, s)
    const t = towerState.t
    if (sun.current) sun.current.intensity = 0.6 * (1 - THREE.MathUtils.clamp((t - CRASH_AT) / 0.1, 0, 1))
    if (rim.current) rim.current.intensity = t >= 0.84 ? 0.6 : 0.3
  })
  return (
    <>
      <hemisphereLight ref={hemi} args={[horizon[0], ground, 0.35]} />
      {/* the setting sun, west and grazing: a copper edge on the tower's west face */}
      <directionalLight ref={sun} color={sunColor} intensity={0.6} position={[-1000, 40, -350]} />
      <directionalLight ref={rim} color={ice} intensity={0.3} position={[-120, 1000, -160]} />
    </>
  )
}

/** Vale's studio: three vertical strips that carve the V silhouette (chrome needs something to reflect). */
/**
 * What the Vales' chrome reflects: a real dusk HDRI (Poly Haven, CC0) with studio strips over it, two cool
 * verticals and an ice rim behind. Its intensity follows the hour: full at sunset, lower at blue hour,
 * lowest at night, so the chrome dims with the sky instead of glowing in the dark.
 */
function ValeLight() {
  const ice = useMemo(() => readTokenColor('--prism-ice'), [])
  const { scene } = useThree()
  useFrame(() => {
    const s = towerState.sky
    scene.environmentIntensity = s < 1 ? THREE.MathUtils.lerp(1, 0.62, s) : THREE.MathUtils.lerp(0.62, 0.42, s - 1)
  })
  return (
    <Environment files="/hdri/nyc-sunset.hdr" resolution={256} frames={1}>
      <Lightformer form="rect" intensity={1.3} position={[-4, 1, 2]} rotation-y={Math.PI / 2.5} scale={[1, 6, 1]} />
      <Lightformer form="rect" intensity={1.7} position={[4, 1, 2]} rotation-y={-Math.PI / 2.5} scale={[1, 6, 1]} />
      <Lightformer form="rect" intensity={2.2} color={ice} position={[0, 2, -5]} scale={[1.2, 6, 1]} />
    </Environment>
  )
}

/**
 * The tower's reflections: a 128 px cube of the sky dome alone (one mesh, not the city), re-rendered only when
 * the sky has moved on by a step. Cheap enough to never show in a frame, unlike a cube of the whole scene.
 */
function TowerWithSky({ reduced, lowPower }: { reduced: boolean; lowPower: boolean }) {
  const { gl } = useThree()
  const rt = useMemo(() => new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType }), [])
  const env = useMemo(() => {
    const scene = new THREE.Scene()
    const mat = createSkyMaterial(readSkyPalette())
    scene.add(new THREE.Mesh(createSkyGeometry(), mat))
    return { scene, mat, cube: new THREE.CubeCamera(1, 6000, rt) }
  }, [rt])
  const last = useRef(-1)
  useEffect(() => () => {
    env.mat.dispose()
    try {
      rt.dispose()
    } catch {
      /* the Canvas may have torn the renderer down first */
    }
  }, [env, rt])
  useFrame(() => {
    const s = Math.round(towerState.sky * 4) / 4
    if (s === last.current) return
    last.current = s
    env.mat.uniforms.uSky!.value = s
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
  // Compile every program during the preloader, so the first scroll never waits on a shader.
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
  // The composer renders several passes per frame and each resets gl.info: count the whole frame
  // (scene, reflector, cube, post) by resetting by hand, here, before the next frame renders.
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
    if (span > 1.5 || s.warm > 0) { // a stall (tab switch, GC) or the warm-up: not a measure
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
        <SkyNowDriver />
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
              <Bloom luminanceThreshold={1.1} intensity={0.85} mipmapBlur radius={0.6} />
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
