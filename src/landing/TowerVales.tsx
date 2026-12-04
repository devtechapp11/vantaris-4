import { Suspense, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import ValeModel, { valeRig } from '../vale/ValeModel'
import { makeValeBody, VALE_TIP } from '../vale/valeShape'
import { OUTFITS, preloadOutfits, valeOutfit, type Desk } from '../vale/outfits/outfitRegistry'
import { FLOOR_Y } from './towerCamera'
import { VOLUMES } from './TowerModel'
import { towerState } from './towerTimeline'

/**
 * The four desks as four builds of Vale. Height is constant (≈ 1.9 m); rank reads in the shoulders
 * (an x scale of the torso only — the visor band and the eyes keep their shape), in the matte cloth
 * against the mirror body, and in how little he moves: the analyst fidgets, the MD only moves his eyes.
 */
type Build = { shoulders: number; lean: number; every: number; amp: number; lerp: number }
const H = 0.25 // head height, metres
export const BUILDS: Record<Desk, Build> = {
  analyst: { shoulders: 2.0 * H, lean: 0.07, every: 2.5, amp: 0.1, lerp: 0.15 },
  associate: { shoulders: 2.3 * H, lean: 0, every: 4, amp: 0.06, lerp: 0.1 },
  vp: { shoulders: 2.6 * H, lean: -0.02, every: 5, amp: 0.035, lerp: 0.06 },
  md: { shoulders: 2.9 * H, lean: 0, every: Infinity, amp: 0, lerp: 0.03 },
}
const MEAN_SHOULDERS = 2.45 * H

const VALE_TOP = 0.9 // top of the pebble in object space (valeShape: y > 0 → y · 0.9)
const SCALE = 1.9 / (VALE_TOP - VALE_TIP)
const LIFT = -VALE_TIP * SCALE // feet on the floor

/** Width factor at height y (object space): full on the torso, none from the visor up. */
const widen = (k: number, y: number) => 1 + (k - 1) * (1 - THREE.MathUtils.smoothstep(y, -0.05, 0.2))

const bodies = new Map<string, THREE.BufferGeometry>()
function bodyFor(desk: Desk, lowPower: boolean) {
  const key = `${desk}-${lowPower}`
  let g = bodies.get(key)
  if (!g) {
    g = makeValeBody(lowPower ? 'low' : 'high')
    const k = BUILDS[desk].shoulders / MEAN_SHOULDERS
    const p = g.attributes.position as THREE.BufferAttribute
    for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) * widen(k, p.getY(i)))
    g.computeVertexNormals()
    bodies.set(key, g)
  }
  return g
}

/**
 * The outfit follows the same torso widening as the body: its meshes load lazily, so each new
 * geometry is warped once, in the outfit root's space (the body's object space), the frame it appears.
 */
function Warp({ k, children }: { k: number; children: ReactNode }) {
  const root = useRef<THREE.Group>(null)
  const inv = useMemo(() => new THREE.Matrix4(), [])
  const rel = useMemo(() => new THREE.Matrix4(), [])
  const v = useMemo(() => new THREE.Vector3(), [])
  useFrame(() => {
    const r = root.current
    if (!r) return
    let fresh = false
    r.traverse((o) => {
      const g = (o as THREE.Mesh).isMesh ? (o as THREE.Mesh).geometry : null
      if (g && !g.userData.warped) fresh = true
    })
    if (!fresh) return
    r.updateMatrixWorld(true)
    inv.copy(r.matrixWorld).invert()
    r.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh || mesh.geometry.userData.warped) return
      const g = mesh.geometry
      rel.multiplyMatrices(inv, mesh.matrixWorld)
      const back = rel.clone().invert()
      const p = g.attributes.position as THREE.BufferAttribute
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(rel)
        v.x *= widen(k, v.y)
        v.applyMatrix4(back)
        p.setXYZ(i, v.x, v.y, v.z)
      }
      p.needsUpdate = true
      g.computeBoundingSphere()
      g.userData.warped = true
    })
  })
  return <group ref={root}>{children}</group>
}

type Props = { desk: Desk; position: [number, number, number]; yaw?: number; reduced: boolean; lowPower: boolean }

function TowerVale({ desk, position, yaw = 0, reduced, lowPower }: Props) {
  const b = BUILDS[desk]
  const k = b.shoulders / MEAN_SHOULDERS
  const Outfit = OUTFITS[desk]
  const body = bodyFor(desk, lowPower)
  const sway = useRef<THREE.Group>(null)
  const next = useRef({ at: 0, target: 0 })
  useFrame((state) => {
    const g = sway.current
    if (!g || reduced) return
    const t = state.clock.elapsedTime
    const n = next.current
    if (t >= n.at) {
      n.target = b.amp * (Math.random() * 2 - 1)
      n.at = t + b.every * (0.8 + Math.random() * 0.4)
    }
    g.rotation.y += (n.target - g.rotation.y) * b.lerp
  })
  return (
    <group position={[position[0], position[1] + LIFT, position[2]]} rotation={[b.lean, yaw, 0]} scale={SCALE}>
      <group ref={sway}>
        <ValeModel reduced={reduced} lowPower={lowPower} bodyGeometry={body}>
          <Warp k={k}>
            <Suspense fallback={null}>
              <Outfit />
            </Suspense>
          </Warp>
        </ValeModel>
      </group>
    </group>
  )
}

/**
 * The rooftop trio stands ±4.5 m apart, not ±6: Vale's pebble is ~1.7 m wide, so at ±6 the outer two left
 * the 100 mm frame (KF4). x = 6 stays the MD's mark for KF5, so he takes it while the camera is down on the rail.
 */
const ROOF_X = 4.5

/** z of the south face of the volume holding a floor. */
const faceAt = (y: number) => (VOLUMES.find((v) => y >= v.y0 && y < v.y1)?.size ?? 46) / 2

/**
 * Rooftop (backs to the camera, facing the river): Analyst, Associate, MD. The VP waits on Floor 03.
 * Each floor's Vale stands by the glass, facing the rail. The MD's eyes light up as t crosses 0.84.
 */
export default function TowerVales({ reduced, lowPower }: { reduced: boolean; lowPower: boolean }) {
  useEffect(() => {
    valeOutfit.set(null) // each Vale here wears its own desk; the shared store stays empty
    preloadOutfits()
    valeRig.tapMode = 'touch' // the landing keeps its cool palette: no warm tap accent
    return () => {
      valeRig.eyes = 1
    }
  }, [])
  const mdMark = useRef<THREE.Group>(null)
  useFrame((_, dt) => {
    const t = towerState.t
    // The camera is down on the rail from 0.33 to 0.81: the MD takes his KF5 mark unseen.
    if (mdMark.current) mdMark.current.position.x = t >= 0.57 ? 6 : ROOF_X
    const target = t >= 0.84 ? 1 : t > 0.79 ? 0 : 1
    const step = reduced ? 1 : dt / 0.6
    valeRig.eyes = target > valeRig.eyes ? Math.min(target, valeRig.eyes + step) : Math.max(target, valeRig.eyes - step * 2)
  })
  const roof = FLOOR_Y.PH
  const floor = (desk: Desk, y: number) => <TowerVale desk={desk} position={[2, y, faceAt(y) - 2]} yaw={-0.12} reduced={reduced} lowPower={lowPower} />
  return (
    <group>
      <TowerVale desk="analyst" position={[-ROOF_X, roof, 19]} reduced={reduced} lowPower={lowPower} />
      <TowerVale desk="associate" position={[0, roof, 19]} reduced={reduced} lowPower={lowPower} />
      <group ref={mdMark}>
        <TowerVale desk="md" position={[0, roof, 19]} reduced={reduced} lowPower={lowPower} />
      </group>
      {floor('analyst', FLOOR_Y['01'])}
      {floor('associate', FLOOR_Y['02'])}
      {floor('vp', FLOOR_Y['03'])}
    </group>
  )
}
