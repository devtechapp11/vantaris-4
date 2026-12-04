import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Environment, Lightformer, MeshReflectorMaterial, PerformanceMonitor } from '@react-three/drei'
import { Bloom, EffectComposer, Noise, ToneMapping, Vignette } from '@react-three/postprocessing'
import { ToneMappingMode } from 'postprocessing'
import * as THREE from 'three'
import { preloadOutfits } from '../vale/outfits/outfitRegistry'
import {
  createBuildingGeometry, createBuildingMaterial, createSkyGeometry, createSkyMaterial,
  readCityPalette, readSkyPalette, readSunColor, readTokenColor,
} from './cityMaterials'
import { buildCity, FAMILIES } from './cityLayout'
import { cabinY, rooftopShake, ROOF_CUT_AT, sampleCamera, type CameraSample } from './towerCamera'
import { CRASH_AT, towerState } from './towerTimeline'
import { cutBus, towerLive } from './towerLive'
import TowerModel, { Near } from './TowerModel'
import TowerVales from './TowerVales'

export type SceneMode = 'live' | 'dev' | 'capture'

const FOG_DENSITY = 0.00045

/** Fog colour per sky state: sunset → blue hour → blue night (FogExp2 and the city's shader share it). */
function useFogColors() {
  return useMemo(() => [readTokenColor('--sky-sunset'), readTokenColor('--sky-1'), readTokenColor('--void-2')], [])
}
function mix3(out: THREE.Color, c: THREE.Color[], s: number) {
  return s < 1 ? out.copy(c[0]!).lerp(c[1]!, s) : out.copy(c[1]!).lerp(c[2]!, Math.min(1, s - 1))
}

function CameraDriver({ reduced }: { reduced: boolean }) {
  const { camera, size } = useThree()
  const sample = useMemo<CameraSample>(() => ({ pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 50, onRail: false }), [])
  const last = useRef({ t: -1, crashed: false, cabin: 0 })
  useFrame((state, dt) => {
    const cam = camera as THREE.PerspectiveCamera
    const t = towerState.t
    const aspect = size.width / Math.max(1, size.height)
    sampleCamera(t, towerState.crash, aspect, sample)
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
    const l = last.current
    if (l.t >= 0 && (l.t < ROOF_CUT_AT) !== (t < ROOF_CUT_AT)) cutBus.emit()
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

function City() {
  const palette = useMemo(readCityPalette, [])
  const mat = useMemo(() => createBuildingMaterial(palette), [palette])
  const geo = useMemo(createBuildingGeometry, [])
  const layout = useMemo(buildCity, [])
  const fog = useFogColors()
  const refs = useRef<(THREE.InstancedMesh | null)[]>([])
  useLayoutEffect(() => {
    FAMILIES.forEach((f, i) => {
      const m = refs.current[i]
      if (!m) return
      m.instanceMatrix.array.set(layout[f.id])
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
  })
  return (
    <group>
      {FAMILIES.map((f, i) => (
        <instancedMesh key={f.id} ref={(m) => { refs.current[i] = m }} args={[geo, mat, f.count]} />
      ))}
    </group>
  )
}

function Ground({ reflector, env }: { reflector: boolean; env: THREE.Texture }) {
  const c = useMemo(() => ({ ground: readTokenColor('--void-2'), river: readTokenColor('--void-2') }), [])
  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position={[0, -0.05, -550]}>
        <planeGeometry args={[3400, 2300]} />
        <meshStandardMaterial color={c.ground} roughness={0.95} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position={[0, -0.05, 1700]}>
        <planeGeometry args={[3400, 600]} />
        <meshStandardMaterial color={c.ground} roughness={0.95} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position={[0, 0, 1000]} name="river">
        <planeGeometry args={[3000, 800]} />
        {reflector ? (
          <MeshReflectorMaterial
            resolution={512} mixBlur={1} mixStrength={1.2} blur={[300, 80]}
            roughness={0.85} metalness={0.4} mirror={0.6} color={c.river}
          />
        ) : (
          <meshStandardMaterial color={c.river} roughness={0.35} metalness={0.6} envMap={env} />
        )}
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
function ValeLight() {
  const bg = useMemo(() => readTokenColor('--steel-700'), [])
  return (
    <Environment resolution={256} frames={1}>
      <mesh scale={30}>
        <sphereGeometry args={[1, 16, 16]} />
        <meshBasicMaterial color={bg} side={THREE.BackSide} />
      </mesh>
      <Lightformer form="rect" intensity={2} position={[-4, 1, 2]} rotation-y={Math.PI / 2.5} scale={[1, 6, 1]} />
      <Lightformer form="rect" intensity={3} position={[4, 1, 2]} rotation-y={-Math.PI / 2.5} scale={[1, 6, 1]} />
      <Lightformer form="rect" intensity={4} position={[0, 2, -5]} scale={[1, 6, 1]} />
    </Environment>
  )
}

/**
 * The tower's reflections: a 256 px cube camera, frozen. Rendered three times at most — sunset on load,
 * blue hour from t ≥ 0.20, night from t ≥ 0.36 (and again only if the visitor scrolls back across).
 */
function ReflectedTower({ lowPower, reduced, rt }: { lowPower: boolean; reduced: boolean; rt: THREE.WebGLCubeRenderTarget }) {
  const { gl, scene } = useThree()
  const cube = useMemo(() => {
    const c = new THREE.CubeCamera(1, 6000, rt)
    c.position.set(0, 300, 0)
    return c
  }, [rt])
  const stage = useRef(-1)
  const hide = useRef<THREE.Group>(null)
  useFrame(() => {
    const t = towerState.t
    const s = t >= 0.36 ? 2 : t >= 0.2 ? 1 : 0
    if (s === stage.current) return
    stage.current = s
    const river = scene.getObjectByName('river')
    const sky = scene.getObjectByName('sky')
    const skyAt = sky?.position.clone()
    if (hide.current) hide.current.visible = false
    if (river) river.visible = false
    sky?.position.copy(cube.position) // the dome must surround the cube camera too
    cube.update(gl, scene)
    if (sky && skyAt) sky.position.copy(skyAt)
    if (hide.current) hide.current.visible = true
    if (river) river.visible = true
  })
  return (
    <group ref={hide}>
      <TowerModel envMap={rt.texture} lowPower={lowPower} />
      <Near><TowerVales reduced={reduced} lowPower={lowPower} /></Near>
    </group>
  )
}

/** Precompile every shader, then let three frames render before the preloader goes. */
function Ready({ onReady, capture }: { onReady: () => void; capture: boolean }) {
  const { gl, scene, camera } = useThree()
  const frames = useRef(-1)
  // A still must show the desk outfits, which load lazily: capture waits for them, then a few more frames.
  const settle = capture ? 12 : 3
  useEffect(() => {
    let gone = false
    void (capture ? preloadOutfits() : Promise.resolve()).then(() => {
      if (gone) return
      try {
        gl.compile(scene, camera)
      } catch {
        /* best effort: the first frames compile what is left */
      }
      frames.current = 0
    })
    return () => {
      gone = true
    }
  }, [gl, scene, camera, capture])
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
 * The landing's one canvas: sky, procedural city, river, the Vantaris Tower, the four Vales, the
 * frozen cube reflections and the post-processing. Degrades in order: bloom → reflector → DPR 1 → posters.
 */
export default function TowerScene({ mode, monitor = true, lowPower, reduced, onReady, onPoster, onStats }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const active = useActive(wrap)
  const capture = mode === 'capture'
  const [level, setLevel] = useState(0)
  const floorHits = useRef(0)
  const dprMax = lowPower ? 1.25 : Math.min(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, 1.75)
  const dpr = level >= 3 ? 1 : dprMax
  const bloom = level < 1
  const reflector = !lowPower && level < 2
  const rt = useMemo(() => new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType }), [])
  // The Canvas may already have disposed the renderer (and with it this target's GL state) when this runs:
  // three then throws from its dispose listener. The context is gone either way, so nothing leaks.
  useEffect(() => () => {
    try {
      rt.dispose()
    } catch {
      /* renderer already torn down */
    }
  }, [rt])
  const levelRef = useRef(0)
  // onPoster switches the whole page: it must run from the monitor's callback, never inside a state updater.
  const decline = () => {
    if (levelRef.current >= 3) {
      floorHits.current += 1
      if (floorHits.current >= 2) onPoster?.()
      return
    }
    levelRef.current += 1
    setLevel(levelRef.current)
  }
  return (
    <div ref={wrap} className="tw-canvas" aria-hidden="true">
      <Canvas
        dpr={dpr}
        frameloop={active || capture ? 'always' : 'never'}
        gl={{ antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance', preserveDrawingBuffer: capture }}
        camera={{ fov: 54, near: 0.5, far: 6000, position: [0, 180, 1600] }}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping
          gl.outputColorSpace = THREE.SRGBColorSpace
        }}
      >
        {mode === 'live' && monitor && <PerformanceMonitor onDecline={decline} flipflops={6} />}
        <CameraDriver reduced={reduced || capture} />
        <Sky />
        <City />
        <Ground reflector={reflector} env={rt.texture} />
        <Lights />
        <Suspense fallback={null}>
          <ValeLight />
          <ReflectedTower lowPower={lowPower} reduced={reduced || capture} rt={rt} />
          {bloom && (
            <EffectComposer multisampling={lowPower ? 0 : 4}>
              <Bloom luminanceThreshold={1} intensity={0.9} mipmapBlur radius={0.6} />
              <Noise opacity={0.035} />
              <Vignette darkness={0.25} />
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
